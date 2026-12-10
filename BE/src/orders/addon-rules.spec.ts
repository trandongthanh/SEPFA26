import { ConflictException } from '@nestjs/common';
import {
  ADDON_EXPIRED_REASONS,
  ADDON_PROPOSABLE_ORDER_STATUSES,
  ADDON_STATUSES,
  ADDON_TRANSITIONS,
  AddonStatus,
  assertAddonTransition,
  extractAddonCode,
  generateAddonCode,
  isAddonBlockedByReturn,
  isAddonProposable,
  overdueReason,
  paymentDueAt,
  respondDueAt,
} from './addon-rules';
import { extractOrderCode, generateOrderCode } from './order-code';
import { ORDER_STATUSES } from './order-status';

describe('addon-rules', () => {
  describe('bảng chuyển trạng thái', () => {
    const ALLOWED: [AddonStatus, AddonStatus][] = [
      ['PENDING', 'ACCEPTED'],
      ['PENDING', 'REJECTED'],
      ['PENDING', 'EXPIRED'],
      ['ACCEPTED', 'PAID'],
      ['ACCEPTED', 'EXPIRED'],
      ['PAID', 'DONE'],
      // Vườn không làm được → trả lại khách đủ tiền.
      ['PAID', 'REFUNDED'],
    ];

    it.each(ALLOWED)('cho phép %s → %s', (from, to) => {
      expect(() => assertAddonTransition(from, to)).not.toThrow();
    });

    it('mọi cặp ngoài bảng đều bị cấm (409 ADDON_INVALID_STATE)', () => {
      const allowed = new Set(ALLOWED.map(([from, to]) => `${from}>${to}`));
      for (const from of ADDON_STATUSES) {
        for (const to of ADDON_STATUSES) {
          if (allowed.has(`${from}>${to}`)) continue;
          expect(() => assertAddonTransition(from, to)).toThrow(
            ConflictException,
          );
        }
      }
    });

    it('khai đủ 7 trạng thái; DONE / REJECTED / EXPIRED / REFUNDED là trạng thái cuối', () => {
      expect(Object.keys(ADDON_TRANSITIONS).sort()).toEqual(
        [...ADDON_STATUSES].sort(),
      );
      expect(ADDON_TRANSITIONS.DONE).toHaveLength(0);
      expect(ADDON_TRANSITIONS.REJECTED).toHaveLength(0);
      expect(ADDON_TRANSITIONS.EXPIRED).toHaveLength(0);
      expect(ADDON_TRANSITIONS.REFUNDED).toHaveLength(0);
    });
  });

  describe('hạn', () => {
    const created = new Date('2026-11-13T08:00:00.000Z');

    it('hạn trả lời = lúc tạo + 48 giờ; hạn trả tiền = lúc đồng ý + 24 giờ', () => {
      expect(respondDueAt(created).toISOString()).toBe(
        '2026-11-15T08:00:00.000Z',
      );
      expect(paymentDueAt(created).toISOString()).toBe(
        '2026-11-14T08:00:00.000Z',
      );
    });

    it('PENDING: đúng mốc hạn vẫn còn hạn, quá 1 mili giây thì NO_RESPONSE', () => {
      const due = respondDueAt(created);
      const proposal = {
        status: 'PENDING' as const,
        respondDueAt: due,
        paymentDueAt: null,
      };
      expect(overdueReason(proposal, due)).toBeNull();
      expect(overdueReason(proposal, new Date(due.getTime() + 1))).toBe(
        'NO_RESPONSE',
      );
    });

    it('ACCEPTED: quá hạn trả tiền thì NOT_PAID, không xét lại hạn trả lời', () => {
      const payDue = paymentDueAt(created);
      const proposal = {
        status: 'ACCEPTED' as const,
        // Hạn trả lời đã qua từ lâu nhưng khách đã đồng ý kịp → không còn ý nghĩa.
        respondDueAt: new Date('2026-11-01T00:00:00.000Z'),
        paymentDueAt: payDue,
      };
      expect(overdueReason(proposal, payDue)).toBeNull();
      expect(overdueReason(proposal, new Date(payDue.getTime() + 1))).toBe(
        'NOT_PAID',
      );
    });

    it.each(['PAID', 'DONE', 'REJECTED', 'EXPIRED'] as const)(
      '%s không bao giờ hết hạn',
      (status) => {
        const longAgo = new Date('2020-01-01T00:00:00.000Z');
        expect(
          overdueReason(
            { status, respondDueAt: longAgo, paymentDueAt: longAgo },
            new Date('2026-11-13T00:00:00.000Z'),
          ),
        ).toBeNull();
      },
    );
  });

  describe('add-on từ lúc khám cây (chốt 01/12/2026)', () => {
    it('đề xuất được khi đơn đang khám cây hoặc đang chăm; mọi trạng thái khác (kể cả sau khi chốt biên bản) thì không', () => {
      expect([...ADDON_PROPOSABLE_ORDER_STATUSES]).toEqual([
        'HANDOVER_IN_PROGRESS',
        'IN_CARE',
      ]);
      for (const status of ORDER_STATUSES) {
        expect(isAddonProposable(status)).toBe(
          status === 'HANDOVER_IN_PROGRESS' || status === 'IN_CARE',
        );
      }
      expect(isAddonProposable('HANDOVER_AWAITING_CONFIRM')).toBe(false);
    });

    it('lý do đóng có ORDER_CANCELLED, PLANT_REJECTED, EARLY_RETURN (vừa cột varchar(20))', () => {
      expect([...ADDON_EXPIRED_REASONS]).toEqual([
        'NO_RESPONSE',
        'NOT_PAID',
        'ORDER_RETURNING',
        'ORDER_CANCELLED',
        'PLANT_REJECTED',
        'EARLY_RETURN',
      ]);
      for (const reason of ADDON_EXPIRED_REASONS) {
        expect(reason.length).toBeLessThanOrEqual(20);
      }
    });

    // Đề xuất tạo 08:00 ngày 13 lúc khám cây → hạn ghi 08:00 ngày 15, nhưng đơn chưa IN_CARE thì chưa tính.
    const created = new Date('2026-11-13T08:00:00.000Z');
    const pending = {
      status: 'PENDING' as const,
      respondDueAt: respondDueAt(created),
      paymentDueAt: null,
    };
    const longAfter = new Date('2026-11-20T08:00:00.000Z');

    it.each(['HANDOVER_IN_PROGRESS', 'HANDOVER_AWAITING_CONFIRM'] as const)(
      'PENDING quá 48 giờ nhưng đơn %s (chưa IN_CARE) → chưa hết hạn',
      (orderStatus) => {
        expect(overdueReason(pending, longAfter, orderStatus)).toBeNull();
      },
    );

    it('PENDING quá hạn khi đơn IN_CARE → NO_RESPONSE; không truyền trạng thái đơn → xét như cũ', () => {
      expect(overdueReason(pending, longAfter, 'IN_CARE')).toBe('NO_RESPONSE');
      expect(overdueReason(pending, longAfter)).toBe('NO_RESPONSE');
    });

    it('ACCEPTED quá hạn trả tiền vẫn NOT_PAID dù truyền trạng thái đơn nào (luật trả tiền không đổi)', () => {
      const payDue = paymentDueAt(created);
      const accepted = {
        status: 'ACCEPTED' as const,
        respondDueAt: created,
        paymentDueAt: payDue,
      };
      const late = new Date(payDue.getTime() + 1);
      expect(overdueReason(accepted, late, 'IN_CARE')).toBe('NOT_PAID');
      expect(overdueReason(accepted, late, 'RETURN_IN_PROGRESS')).toBe(
        'NOT_PAID',
      );
    });
  });

  describe('mã add-on', () => {
    it('sinh mã ADDON + 8 hex hoa', () => {
      expect(generateAddonCode()).toMatch(/^ADDON[0-9A-F]{8}$/);
    });

    it('tìm được mã giữa nội dung chuyển khoản thật, kể cả chữ thường', () => {
      expect(extractAddonCode('MBVCB.123 addon1a2b3c4d CT tu 0123')).toBe(
        'ADDON1A2B3C4D',
      );
      expect(extractAddonCode('chuyen tien')).toBeNull();
    });

    it('mã add-on và mã đơn không bao giờ bị nhận nhầm sang nhau', () => {
      for (let i = 0; i < 200; i += 1) {
        const addonCode = generateAddonCode();
        const orderCode = generateOrderCode();
        expect(extractOrderCode(addonCode)).toBeNull();
        expect(extractAddonCode(orderCode)).toBeNull();
        // Nội dung có cả hai mã: mỗi hàm chỉ lấy đúng loại của mình.
        const both = `${orderCode} ${addonCode}`;
        expect(extractOrderCode(both)).toBe(orderCode);
        expect(extractAddonCode(both)).toBe(addonCode);
      }
    });
  });

  describe('isAddonBlockedByReturn', () => {
    it('đơn thường, chưa báo vắng → không chặn', () => {
      expect(
        isAddonBlockedByReturn({ serviceEndAt: null, customerAbsentCount: 0 }),
      ).toBe(false);
    });
    it('khách đã bấm lấy sớm → chặn', () => {
      expect(
        isAddonBlockedByReturn({
          serviceEndAt: new Date('2026-12-10T07:00:00Z'),
          customerAbsentCount: 0,
        }),
      ).toBe(true);
    });
    it('đã báo khách vắng 1 lần (đơn thường) → chặn', () => {
      expect(
        isAddonBlockedByReturn({ serviceEndAt: null, customerAbsentCount: 1 }),
      ).toBe(true);
    });
  });
});
