import { ConflictException } from '@nestjs/common';
import {
  handoverConfirmDueAt,
  decideCancel,
  distanceToPickupMeters,
  freeCancelUntil,
  haversineMeters,
  isDeclineOpen,
  isOrderOverdue,
  isPastDue,
  isPickupTooSoon,
  noShowAutoCancelAt,
  noShowFrom,
  waitDueAt,
  waitTimeoutOf,
  type OverdueFacts,
} from './cancel-rules';
import { ORDER_STATUSES, type OrderStatus } from './order-status';

// Giờ mẫu xuyên suốt: khách gửi đơn 07:00, hẹn lấy cây 18:00 cùng ngày (giờ Việt Nam, UTC+7).
const at = (hhmm: string, day = '17') =>
  new Date(`2026-11-${day}T${hhmm}:00+07:00`);
const PICKUP = at('18:00');

describe('cancel-rules', () => {
  describe('waitDueAt — hạn của một trạng thái chờ', () => {
    it('giờ hẹn gần: hạn dừng ở giờ hẹn − 3 giờ (gửi 07:00, hẹn 18:00 → 15:00)', () => {
      expect(waitDueAt(at('07:00'), PICKUP)).toEqual(at('15:00'));
    });

    it('ba hạn dùng CHUNG một mốc: vườn nhận lúc 14:50 thì hạn ký vẫn là 15:00', () => {
      expect(waitDueAt(at('14:50'), PICKUP)).toEqual(at('15:00'));
    });

    it('giờ hẹn xa: hạn là đúng 24 giờ sau lúc vào trạng thái', () => {
      expect(waitDueAt(at('07:00'), at('18:00', '20'))).toEqual(
        at('07:00', '18'),
      );
    });
  });

  it('các mốc quanh giờ hẹn: hết miễn phí 15:00, hết ân hạn 18:30, tự huỷ 18:00 hôm sau', () => {
    expect(freeCancelUntil(PICKUP)).toEqual(at('15:00'));
    expect(noShowFrom(PICKUP)).toEqual(at('18:30'));
    expect(noShowAutoCancelAt(PICKUP)).toEqual(at('18:00', '18'));
  });

  describe('isPickupTooSoon — gửi đơn', () => {
    it('còn đúng 3 giờ hoặc ít hơn → quá gần', () => {
      expect(isPickupTooSoon(PICKUP, at('15:00'))).toBe(true);
      expect(isPickupTooSoon(PICKUP, at('16:30'))).toBe(true);
      expect(isPickupTooSoon(PICKUP, at('19:00'))).toBe(true);
    });

    it('còn hơn 3 giờ → gửi được', () => {
      expect(isPickupTooSoon(PICKUP, at('14:59'))).toBe(false);
    });
  });

  it('isPastDue: hạn rỗng (đơn cũ) không bao giờ quá hạn; đúng mốc là đã quá', () => {
    expect(isPastDue(null, at('15:00'))).toBe(false);
    expect(isPastDue(undefined, at('15:00'))).toBe(false);
    expect(isPastDue(at('15:00'), at('14:59'))).toBe(false);
    expect(isPastDue(at('15:00'), at('15:00'))).toBe(true);
    expect(isPastDue(at('15:00'), at('15:01'))).toBe(true);
  });

  describe('isDeclineOpen — khách còn bấm được "Không giao cây"', () => {
    // Vườn chốt biên bản 18:20 → khách có tới 20:20.
    const open = {
      orderStatus: 'HANDOVER_AWAITING_CONFIRM' as const,
      handoverStatus: 'AWAITING_CUSTOMER' as const,
      customerConfirmDueAt: at('20:20'),
    };

    it('đơn chờ khách trả lời biên bản, còn hạn → được', () => {
      expect(isDeclineOpen({ ...open, now: at('20:19') })).toBe(true);
    });

    it('đúng hoặc quá hạn 2 giờ (bộ quét chưa kịp huỷ) → không', () => {
      expect(isDeclineOpen({ ...open, now: at('20:20') })).toBe(false);
      expect(isDeclineOpen({ ...open, now: at('21:00') })).toBe(false);
    });

    it('khách đã đồng ý biên bản (chờ vườn nộp tiền bảo đảm) → không', () => {
      expect(
        isDeclineOpen({
          ...open,
          handoverStatus: 'AWAITING_DEPOSIT',
          now: at('19:00'),
        }),
      ).toBe(false);
    });

    it('đơn không ở bước chờ khách xác nhận / chưa có phiên → không', () => {
      expect(
        isDeclineOpen({ ...open, orderStatus: 'PAID', now: at('19:00') }),
      ).toBe(false);
      expect(
        isDeclineOpen({ ...open, handoverStatus: null, now: at('19:00') }),
      ).toBe(false);
    });
  });

  describe('decideCancel — khách', () => {
    const customer = (status: OrderStatus, now: Date) =>
      decideCancel({ role: 'CUSTOMER', status, now, pickupAt: PICKUP });

    it.each([
      'PENDING_PROVIDER',
      'AGREEMENT_PENDING',
      'AWAITING_PAYMENT',
    ] as const)(
      'đơn %s (chưa thanh toán) → rút đơn, không có tiền, bất kể giờ',
      (status) => {
        for (const now of [at('08:00'), at('17:00'), at('20:00')]) {
          expect(customer(status, now)).toEqual({
            code: 'CUSTOMER_WITHDREW',
            refund: 'NONE',
            countsAgainstProvider: false,
          });
        }
      },
    );

    it('đã thanh toán, sớm hơn 3 giờ trước giờ hẹn → hoàn 100%', () => {
      expect(customer('PAID', at('14:59'))).toEqual({
        code: 'CUSTOMER_CANCELLED_FREE',
        refund: 'FULL',
        countsAgainstProvider: false,
      });
    });

    it('đã thanh toán, từ đúng mốc −3 giờ tới trước khi hết ân hạn → vườn giữ phí lấy cây', () => {
      for (const now of [at('15:00'), at('17:00'), at('18:00'), at('18:29')]) {
        expect(customer('PAID', now)).toEqual({
          code: 'CUSTOMER_CANCELLED_LATE',
          refund: 'KEEP_PICKUP_FEE',
          countsAgainstProvider: false,
        });
      }
    });

    it('đã thanh toán, từ đúng mốc hết ân hạn (vườn không tới) → hoàn 100%, tính một lần huỷ cho vườn', () => {
      for (const now of [at('18:30'), at('23:00')]) {
        expect(customer('PAID', now)).toEqual({
          code: 'PROVIDER_NO_SHOW',
          refund: 'FULL',
          countsAgainstProvider: true,
        });
      }
    });
  });

  describe('decideCancel — vườn', () => {
    const provider = (status: OrderStatus) =>
      decideCancel({
        role: 'PROVIDER',
        status,
        now: at('10:00'),
        pickupAt: PICKUP,
      });

    it.each(['AGREEMENT_PENDING', 'AWAITING_PAYMENT'] as const)(
      'đơn %s (đã nhận, chưa có tiền) → huỷ, tính một lần huỷ',
      (status) => {
        expect(provider(status)).toEqual({
          code: 'PROVIDER_CANCELLED',
          refund: 'NONE',
          countsAgainstProvider: true,
        });
      },
    );

    it('đơn đã thanh toán → khách nhận lại 100%, tính một lần huỷ', () => {
      expect(provider('PAID')).toEqual({
        code: 'PROVIDER_CANCELLED',
        refund: 'FULL',
        countsAgainstProvider: true,
      });
    });
  });

  describe('decideCancel — mọi tổ hợp còn lại đều bị cấm (409)', () => {
    const allowed: Record<'CUSTOMER' | 'PROVIDER', OrderStatus[]> = {
      CUSTOMER: [
        'PENDING_PROVIDER',
        'AGREEMENT_PENDING',
        'AWAITING_PAYMENT',
        'PAID',
      ],
      PROVIDER: ['AGREEMENT_PENDING', 'AWAITING_PAYMENT', 'PAID'],
    };
    for (const role of ['CUSTOMER', 'PROVIDER'] as const) {
      const forbidden = ORDER_STATUSES.filter(
        (status) => !allowed[role].includes(status),
      );
      it.each(forbidden)(
        `${role} huỷ đơn %s → INVALID_STATE_TRANSITION`,
        (status) => {
          const run = () =>
            decideCancel({ role, status, now: at('10:00'), pickupAt: PICKUP });
          expect(run).toThrow(ConflictException);
          expect(run).toThrow('INVALID_STATE_TRANSITION');
        },
      );
    }

    it('đủ 15 trạng thái × 2 vai: 7 tổ hợp cho phép, 23 tổ hợp cấm', () => {
      expect(ORDER_STATUSES).toHaveLength(15);
      expect(allowed.CUSTOMER.length + allowed.PROVIDER.length).toBe(7);
    });
  });

  describe('khoảng cách tới điểm lấy cây', () => {
    it('haversine: 1 độ vĩ ≈ 111,19 km; cùng điểm = 0', () => {
      expect(haversineMeters(10, 106, 11, 106)).toBeCloseTo(111_194.9, 0);
      expect(haversineMeters(10.77, 106.7, 10.77, 106.7)).toBe(0);
    });

    it('ảnh có toạ độ → số mét làm tròn (lệch 0,001 độ vĩ ≈ 111 m)', () => {
      expect(
        distanceToPickupMeters(
          { gpsLat: 10.771, gpsLng: 106.7 },
          { gpsLat: '10.770000', gpsLng: '106.700000' },
        ),
      ).toBe(111);
    });

    it('thiếu toạ độ (vườn tắt định vị) hoặc toạ độ đơn hỏng → null', () => {
      const pickup = { gpsLat: '10.77', gpsLng: '106.70' };
      expect(distanceToPickupMeters({}, pickup)).toBeNull();
      expect(distanceToPickupMeters({ gpsLat: 10.77 }, pickup)).toBeNull();
      expect(
        distanceToPickupMeters({ gpsLat: null, gpsLng: 106.7 }, pickup),
      ).toBeNull();
      expect(
        distanceToPickupMeters(
          { gpsLat: 10.77, gpsLng: 106.7 },
          { gpsLat: 'abc', gpsLng: '106.70' },
        ),
      ).toBeNull();
    });

    it('toạ độ 0 (xích đạo / kinh tuyến gốc) vẫn là toạ độ hợp lệ, không bị coi là thiếu', () => {
      expect(
        distanceToPickupMeters(
          { gpsLat: 0, gpsLng: 0 },
          { gpsLat: '0', gpsLng: '0' },
        ),
      ).toBe(0);
    });
  });
});

describe('handoverConfirmDueAt — hạn khách trả lời biên bản nhận cây', () => {
  const pickup = new Date('2026-12-28T14:00:00+07:00');
  it.each([
    ['gửi 11:05, hẹn 14:00 → 16:00 (tính từ giờ hẹn)', '11:05', '16:00'],
    ['gửi đúng giờ hẹn → 16:00', '14:00', '16:00'],
    ['gửi 14:30 → 16:30 (tính từ lúc gửi)', '14:30', '16:30'],
  ])('%s', (_label, sent, due) => {
    expect(
      handoverConfirmDueAt(new Date(`2026-12-28T${sent}:00+07:00`), pickup),
    ).toEqual(new Date(`2026-12-28T${due}:00+07:00`));
  });
});

describe('waitTimeoutOf — bấm vào đơn đã quá hạn chờ', () => {
  const DUE = at('15:00');
  const order = (status: OrderStatus, due: Date | null) => ({
    status,
    providerRespondDueAt: status === 'PENDING_PROVIDER' ? due : null,
    agreementDueAt: status === 'AGREEMENT_PENDING' ? due : null,
    paymentDueAt: status === 'AWAITING_PAYMENT' ? due : null,
  });

  it.each([
    ['PENDING_PROVIDER', 'EXPIRED'],
    ['AGREEMENT_PENDING', 'SIGN_TIMEOUT'],
    ['AWAITING_PAYMENT', 'PAYMENT_TIMEOUT'],
  ] as const)(
    '%s: trước hạn 1 ms → null, đúng mốc → %s, hạn rỗng → null',
    (status, code) => {
      expect(
        waitTimeoutOf(order(status, DUE), new Date(DUE.getTime() - 1)),
      ).toBeNull();
      expect(waitTimeoutOf(order(status, DUE), DUE)).toBe(code);
      expect(waitTimeoutOf(order(status, null), at('23:00'))).toBeNull();
    },
  );

  it('trạng thái khác (kể cả còn sót cột hạn cũ) → null', () => {
    for (const status of ORDER_STATUSES.filter(
      (s) =>
        !['PENDING_PROVIDER', 'AGREEMENT_PENDING', 'AWAITING_PAYMENT'].includes(
          s,
        ),
    )) {
      expect(
        waitTimeoutOf(
          {
            status,
            providerRespondDueAt: DUE,
            agreementDueAt: DUE,
            paymentDueAt: DUE,
          },
          at('23:00'),
        ),
      ).toBeNull();
    }
  });
});

describe('isOrderOverdue — cờ "đã hết hạn, đang chờ hệ thống xử lý"', () => {
  const DUE = at('15:00');
  const BEFORE = new Date(DUE.getTime() - 1);
  const base = (
    status: OrderStatus,
    extra: Partial<OverdueFacts> = {},
  ): OverdueFacts => ({
    status,
    scheduledPickupAt: PICKUP,
    providerRespondDueAt: null,
    agreementDueAt: null,
    paymentDueAt: null,
    ...extra,
  });

  it('ba hạn chờ: trước mốc false, đúng mốc true', () => {
    for (const [status, column] of [
      ['PENDING_PROVIDER', 'providerRespondDueAt'],
      ['AGREEMENT_PENDING', 'agreementDueAt'],
      ['AWAITING_PAYMENT', 'paymentDueAt'],
    ] as const) {
      const facts = base(status, { [column]: DUE });
      expect(isOrderOverdue(facts, BEFORE)).toBe(false);
      expect(isOrderOverdue(facts, DUE)).toBe(true);
    }
  });

  it('PAID / HANDOVER_IN_PROGRESS: tới giờ hẹn + 24 giờ mới true, không cần payment_due_at', () => {
    const cutoff = noShowAutoCancelAt(PICKUP);
    for (const status of ['PAID', 'HANDOVER_IN_PROGRESS'] as const) {
      expect(isOrderOverdue(base(status), new Date(cutoff.getTime() - 1))).toBe(
        false,
      );
      expect(isOrderOverdue(base(status), cutoff)).toBe(true);
    }
  });

  it('biên bản nhận cây: phiên AWAITING_CUSTOMER quá hạn 2 giờ → true; thiếu phiên → false', () => {
    const facts = base('HANDOVER_AWAITING_CONFIRM', {
      inHandover: { status: 'AWAITING_CUSTOMER', customerConfirmDueAt: DUE },
    });
    expect(isOrderOverdue(facts, BEFORE)).toBe(false);
    expect(isOrderOverdue(facts, DUE)).toBe(true);
    expect(isOrderOverdue(base('HANDOVER_AWAITING_CONFIRM'), at('23:00'))).toBe(
      false,
    );
  });

  it('khách đã đồng ý biên bản (AWAITING_DEPOSIT): hạn 2 giờ cũ trôi qua không tính; tiền bảo đảm quá hạn mới true', () => {
    const inHandover = {
      status: 'AWAITING_DEPOSIT' as const,
      customerConfirmDueAt: at('10:00'),
    };
    const pending = base('HANDOVER_AWAITING_CONFIRM', {
      inHandover,
      securityDeposit: { status: 'PENDING', dueAt: DUE },
    });
    expect(isOrderOverdue(pending, BEFORE)).toBe(false);
    expect(isOrderOverdue(pending, DUE)).toBe(true);
    const paid = base('HANDOVER_AWAITING_CONFIRM', {
      inHandover,
      securityDeposit: { status: 'PAID', dueAt: DUE },
    });
    expect(isOrderOverdue(paid, at('23:00'))).toBe(false);
  });

  it('chờ khách nhận lại cây: chỉ xét phiên OUT AWAITING_CUSTOMER', () => {
    const facts = base('RETURN_AWAITING_CONFIRM', {
      inHandover: { status: 'CONFIRMED', customerConfirmDueAt: at('10:00') },
      outHandover: { status: 'AWAITING_CUSTOMER', customerConfirmDueAt: DUE },
    });
    expect(isOrderOverdue(facts, BEFORE)).toBe(false);
    expect(isOrderOverdue(facts, DUE)).toBe(true);
    expect(isOrderOverdue(base('RETURN_AWAITING_CONFIRM'), at('23:00'))).toBe(
      false,
    );
  });

  it('tranh chấp: chỉ NEGOTIATING quá hạn mới true; ADMIN_REVIEW quá hạn → false', () => {
    const negotiating = base('DISPUTED', {
      dispute: { status: 'NEGOTIATING', negotiationDueAt: DUE },
    });
    expect(isOrderOverdue(negotiating, BEFORE)).toBe(false);
    expect(isOrderOverdue(negotiating, DUE)).toBe(true);
    const review = base('DISPUTED', {
      dispute: { status: 'ADMIN_REVIEW', negotiationDueAt: DUE },
    });
    expect(isOrderOverdue(review, at('23:00'))).toBe(false);
  });

  it('trạng thái không có hạn tự chạy → luôn false', () => {
    for (const status of [
      'DRAFT',
      'IN_CARE',
      'COMPLETED',
      'CANCELLED',
      'EXPIRED',
    ] as const) {
      expect(
        isOrderOverdue(
          base(status, {
            providerRespondDueAt: DUE,
            agreementDueAt: DUE,
            paymentDueAt: DUE,
          }),
          at('23:00', '20'),
        ),
      ).toBe(false);
    }
  });
});
