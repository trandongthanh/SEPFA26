import {
  ADMIN_REVIEW_SOFT_DAYS,
  DISPUTE_STATUSES,
  DisputeStatus,
  NEGOTIATION_DAYS,
  adminDueAt,
  canTransitionDispute,
  capCompensation,
  checkOffer,
  computeDisputeCaps,
  computeVerdictAmounts,
  customerReceives,
  customerReceivesOnEarlyReturn,
  earlyReturnVerdictBasis,
  negotiationDueAt,
  verdictRefundPerPlant,
} from './dispute-rules';
import { computeDisputeSettlement } from '../payments/settlement';
import { computeEarlyReturnRefund } from './early-return';

// Đơn mẫu: 2 cây × 200.000; cây A khai 3.000.000, cây B không khai → mức đền 400.000.
const BASE_PRICE = 200_000n;
const CAP_A = 3_000_000n;
const CAP_B = 400_000n;

describe('dispute-rules', () => {
  describe('hạn', () => {
    it('thương lượng 3 ngày, hạn mềm admin 5 ngày', () => {
      expect(NEGOTIATION_DAYS).toBe(3);
      expect(ADMIN_REVIEW_SOFT_DAYS).toBe(5);
      const opened = new Date('2026-11-15T09:00:00.000Z');
      expect(negotiationDueAt(opened).toISOString()).toBe(
        '2026-11-18T09:00:00.000Z',
      );
      expect(adminDueAt(opened).toISOString()).toBe('2026-11-20T09:00:00.000Z');
    });
  });

  describe('bảng chuyển trạng thái', () => {
    const ALLOWED: [DisputeStatus, DisputeStatus][] = [
      ['NEGOTIATING', 'RESOLVED'],
      ['NEGOTIATING', 'ADMIN_REVIEW'],
      ['ADMIN_REVIEW', 'RESOLVED'],
    ];

    it.each(ALLOWED)('cho phép %s → %s', (from, to) => {
      expect(canTransitionDispute(from, to)).toBe(true);
    });

    it('mọi cặp ngoài bảng đều bị cấm (RESOLVED là trạng thái cuối, admin không trả về thương lượng)', () => {
      const allowed = new Set(ALLOWED.map(([from, to]) => `${from}>${to}`));
      for (const from of DISPUTE_STATUSES) {
        for (const to of DISPUTE_STATUSES) {
          if (allowed.has(`${from}>${to}`)) continue;
          expect(canTransitionDispute(from, to)).toBe(false);
        }
      }
    });
  });

  describe('computeDisputeCaps', () => {
    it('chỉ khiếu nại cây A, không add-on → công ≤ 400.000, đền ≤ 3.000.000', () => {
      expect(
        computeDisputeCaps({
          finalTotal: 400_000n,
          paidAddonAmounts: [],
          disputedProtectionCaps: [CAP_A],
          securityBalance: 3_400_000n,
        }),
      ).toEqual({ refundCap: 400_000n, compensationCap: 3_000_000n });
    });

    it('khiếu nại cả hai, có add-on 100.000 đã trả → công ≤ 500.000, đền ≤ 3.400.000', () => {
      expect(
        computeDisputeCaps({
          finalTotal: 400_000n,
          paidAddonAmounts: [100_000n],
          disputedProtectionCaps: [CAP_A, CAP_B],
          securityBalance: 3_400_000n,
        }),
      ).toEqual({ refundCap: 500_000n, compensationCap: 3_400_000n });
    });

    it('1 cây bị từ chối lúc nhận (final_total 200.000), khiếu nại cây B → 200.000 / 400.000', () => {
      expect(
        computeDisputeCaps({
          finalTotal: 200_000n,
          paidAddonAmounts: [],
          disputedProtectionCaps: [CAP_B],
          securityBalance: 3_400_000n,
        }),
      ).toEqual({ refundCap: 200_000n, compensationCap: 400_000n });
    });

    it('số âm → RangeError', () => {
      expect(() =>
        computeDisputeCaps({
          finalTotal: -1n,
          paidAddonAmounts: [],
          disputedProtectionCaps: [],
          securityBalance: 3_400_000n,
        }),
      ).toThrow(RangeError);
      expect(() =>
        computeDisputeCaps({
          finalTotal: 0n,
          paidAddonAmounts: [-1n],
          disputedProtectionCaps: [],
          securityBalance: 3_400_000n,
        }),
      ).toThrow(RangeError);
    });
  });

  describe('trần đền không vượt số dư sổ bảo đảm', () => {
    it('đơn cũ không có tiền bảo đảm (sổ 0) → đền ≤ 0, trần công giữ nguyên', () => {
      const caps = computeDisputeCaps({
        finalTotal: 400_000n,
        paidAddonAmounts: [],
        disputedProtectionCaps: [CAP_A],
        securityBalance: 0n,
      });
      expect(caps).toEqual({ refundCap: 400_000n, compensationCap: 0n });
      // Đề nghị có tiền đền bị chặn ngay từ lúc gửi; đề nghị chỉ hoàn công vẫn gửi được.
      expect(checkOffer(0n, 1n, caps)).toBe('OFFER_EXCEEDS_CAP');
      expect(checkOffer(100_000n, 0n, caps)).toBe('OK');
    });

    it('sổ bảo đảm ít hơn Σ mức đền (dữ liệu lệch) → lấy số dư sổ', () => {
      expect(
        computeDisputeCaps({
          finalTotal: 400_000n,
          paidAddonAmounts: [],
          disputedProtectionCaps: [CAP_A, CAP_B],
          securityBalance: 1_000_000n,
        }).compensationCap,
      ).toBe(1_000_000n);
    });

    it('capCompensation: đủ bảo đảm thì không đổi, thiếu thì lấy số dư, số âm → RangeError', () => {
      expect(capCompensation(3_000_000n, 3_400_000n)).toBe(3_000_000n);
      expect(capCompensation(3_400_000n, 3_400_000n)).toBe(3_400_000n);
      expect(capCompensation(3_000_000n, 0n)).toBe(0n);
      expect(capCompensation(0n, 0n)).toBe(0n);
      expect(() => capCompensation(-1n, 0n)).toThrow(RangeError);
      expect(() => capCompensation(0n, -1n)).toThrow(RangeError);
    });

    it('số dư sổ bảo đảm âm → RangeError', () => {
      expect(() =>
        computeDisputeCaps({
          finalTotal: 0n,
          paidAddonAmounts: [],
          disputedProtectionCaps: [],
          securityBalance: -1n,
        }),
      ).toThrow(RangeError);
    });
  });

  describe('checkOffer', () => {
    const caps = { refundCap: 400_000n, compensationCap: 3_000_000n };

    it.each([
      [100_000n, 1_000_000n, 'OK'],
      // Đúng bằng trần vẫn hợp lệ.
      [400_000n, 3_000_000n, 'OK'],
      // Chỉ một trong hai số cũng được.
      [0n, 1n, 'OK'],
      [1n, 0n, 'OK'],
      [0n, 0n, 'OFFER_EMPTY'],
      [400_001n, 0n, 'OFFER_EXCEEDS_CAP'],
      [0n, 3_000_001n, 'OFFER_EXCEEDS_CAP'],
      [-1n, 5n, 'OFFER_INVALID'],
      [5n, -1n, 'OFFER_INVALID'],
    ] as const)('hoàn công %s, đền %s → %s', (refund, compensation, result) => {
      expect(checkOffer(refund, compensation, caps)).toBe(result);
    });
  });

  describe('computeVerdictAmounts', () => {
    // Khách đã nộp 300.000 tiền bảo đảm khai giá cho cây A (10% của 3.000.000); cây B không có.
    it.each([
      ['NOT_AT_FAULT', 300_000n],
      ['SERVICE_FAULT', 0n],
      ['VALUE_LOST', 0n],
    ] as const)(
      'tiền bảo đảm khai giá cây A, kết luận %s → sang vườn %s',
      (verdict, declaredForfeit) => {
        expect(
          computeVerdictAmounts(
            [{ verdict, protectionCap: CAP_A, declaredDeposit: 300_000n }],
            BASE_PRICE,
          ).declaredForfeit,
        ).toBe(declaredForfeit);
      },
    );

    it('tính theo từng cây: A không lỗi, B vườn lỗi → vẫn mất 300.000 của cây A, không tính là thua', () => {
      expect(
        computeVerdictAmounts(
          [
            {
              verdict: 'NOT_AT_FAULT',
              protectionCap: CAP_A,
              declaredDeposit: 300_000n,
            },
            {
              verdict: 'SERVICE_FAULT',
              protectionCap: CAP_B,
              declaredDeposit: 0n,
            },
          ],
          BASE_PRICE,
        ),
      ).toEqual({
        refund: 200_000n,
        compensation: 0n,
        allNotAtFault: false,
        declaredForfeit: 300_000n,
      });
    });

    it('tiền bảo đảm khai giá âm → RangeError', () => {
      expect(() =>
        computeVerdictAmounts(
          [
            {
              verdict: 'NOT_AT_FAULT',
              protectionCap: CAP_A,
              declaredDeposit: -1n,
            },
          ],
          BASE_PRICE,
        ),
      ).toThrow(RangeError);
    });

    it.each([
      ['NOT_AT_FAULT', 0n, 0n, true],
      ['SERVICE_FAULT', 200_000n, 0n, false],
      ['VALUE_LOST', 200_000n, 3_000_000n, false],
    ] as const)(
      'cây A %s → R %s, C %s',
      (verdict, refund, compensation, allNotAtFault) => {
        expect(
          computeVerdictAmounts(
            [{ verdict, protectionCap: CAP_A }],
            BASE_PRICE,
          ),
        ).toEqual({
          refund,
          compensation,
          allNotAtFault,
          declaredForfeit: 0n,
        });
      },
    );

    it('cây B không khai giá, mất giá trị → R 200.000, C 400.000', () => {
      expect(
        computeVerdictAmounts(
          [{ verdict: 'VALUE_LOST', protectionCap: CAP_B }],
          BASE_PRICE,
        ),
      ).toEqual({
        refund: 200_000n,
        compensation: 400_000n,
        allNotAtFault: false,
        declaredForfeit: 0n,
      });
    });

    it('cả hai cây mất giá trị → R 400.000, C 3.400.000', () => {
      expect(
        computeVerdictAmounts(
          [
            { verdict: 'VALUE_LOST', protectionCap: CAP_A },
            { verdict: 'VALUE_LOST', protectionCap: CAP_B },
          ],
          BASE_PRICE,
        ),
      ).toEqual({
        refund: 400_000n,
        compensation: 3_400_000n,
        allNotAtFault: false,
        declaredForfeit: 0n,
      });
    });

    it('A không lỗi, B lỗi dịch vụ → R 200.000, C 0, KHÔNG tính khách thua', () => {
      expect(
        computeVerdictAmounts(
          [
            { verdict: 'NOT_AT_FAULT', protectionCap: CAP_A },
            { verdict: 'SERVICE_FAULT', protectionCap: CAP_B },
          ],
          BASE_PRICE,
        ),
      ).toEqual({
        refund: 200_000n,
        compensation: 0n,
        allNotAtFault: false,
        declaredForfeit: 0n,
      });
    });

    it('cả hai cây không lỗi → 0 / 0, khách thua', () => {
      expect(
        computeVerdictAmounts(
          [
            { verdict: 'NOT_AT_FAULT', protectionCap: CAP_A },
            { verdict: 'NOT_AT_FAULT', protectionCap: CAP_B },
          ],
          BASE_PRICE,
        ),
      ).toEqual({
        refund: 0n,
        compensation: 0n,
        allNotAtFault: true,
        declaredForfeit: 0n,
      });
    });

    it('không có cây nào → 0 / 0 và không tính là thua; số âm → RangeError', () => {
      expect(computeVerdictAmounts([], BASE_PRICE)).toEqual({
        refund: 0n,
        compensation: 0n,
        allNotAtFault: false,
        declaredForfeit: 0n,
      });
      expect(() => computeVerdictAmounts([], -1n)).toThrow(RangeError);
      expect(() =>
        computeVerdictAmounts(
          [{ verdict: 'VALUE_LOST', protectionCap: -1n }],
          BASE_PRICE,
        ),
      ).toThrow(RangeError);
    });
  });

  // Đơn mẫu khách lấy cây về sớm ngày 10/30: đã dùng 133.333, chưa dùng 266.667 (settleOrder tự hoàn).
  describe('đơn khách lấy cây về sớm', () => {
    const FINAL_TOTAL = 400_000n;
    const { used, refund: unused } = computeEarlyReturnRefund({
      finalTotal: FINAL_TOTAL,
      durationDays: 30,
      usedDays: 10,
    });
    // Chia tiền thật: settleOrder cộng phần chưa dùng + phần hoàn thêm của tranh chấp.
    const settle = (extraRefund: bigint, compensation = 0n) =>
      computeDisputeSettlement({
        packagePaid: FINAL_TOTAL,
        packageFeeCollected: 24_000n,
        finalTotal: FINAL_TOTAL,
        addons: [],
        pickupFee: 60_000n,
        refund: unused + extraRefund,
        compensation,
        securityBalance: 3_400_000n,
      });

    it('trần thương lượng = phần công đã dùng (133.333), có add-on 100.000 thì 233.333', () => {
      expect(used).toBe(133_333n);
      expect(unused).toBe(266_667n);
      expect(
        computeDisputeCaps({
          finalTotal: FINAL_TOTAL,
          paidAddonAmounts: [],
          disputedProtectionCaps: [CAP_A],
          securityBalance: 3_400_000n,
          earlyReturnRefund: unused,
        }),
      ).toEqual({ refundCap: 133_333n, compensationCap: 3_000_000n });
      expect(
        computeDisputeCaps({
          finalTotal: FINAL_TOTAL,
          paidAddonAmounts: [100_000n],
          disputedProtectionCaps: [CAP_A],
          securityBalance: 3_400_000n,
          earlyReturnRefund: unused,
        }).refundCap,
      ).toBe(233_333n);
    });

    it('đề nghị 133.333 OK, 133.334 → OFFER_EXCEEDS_CAP; đúng trần thì chia tiền không vỡ sổ', () => {
      const caps = computeDisputeCaps({
        finalTotal: FINAL_TOTAL,
        paidAddonAmounts: [],
        disputedProtectionCaps: [CAP_A],
        securityBalance: 3_400_000n,
        earlyReturnRefund: unused,
      });
      expect(checkOffer(133_333n, 0n, caps)).toBe('OK');
      expect(checkOffer(133_334n, 0n, caps)).toBe('OFFER_EXCEEDS_CAP');
      // Hoàn hết phần đã dùng: khách nhận lại trọn 400.000 + 24.000, vườn chỉ còn phí lấy cây.
      const all = settle(133_333n);
      expect(all.customerRefund).toBe(424_000n);
      expect(all.providerReceives).toBe(60_000n);
      expect(all.platformFee).toBe(0n);
      // Vượt trần 1 đồng thì hàm chia tiền ném lỗi — trần phải chặn từ lúc gửi đề nghị.
      expect(() => settle(133_334n)).toThrow(RangeError);
    });

    it('lấy sớm trong 24 giờ cuối (chưa dùng 0) → trần như đơn thường', () => {
      expect(
        computeDisputeCaps({
          finalTotal: FINAL_TOTAL,
          paidAddonAmounts: [],
          disputedProtectionCaps: [CAP_A],
          securityBalance: 3_400_000n,
          earlyReturnRefund: 0n,
        }).refundCap,
      ).toBe(400_000n);
    });

    it('phần chưa dùng âm hoặc lớn hơn giá công chốt → RangeError', () => {
      const input = {
        finalTotal: FINAL_TOTAL,
        paidAddonAmounts: [100_000n],
        disputedProtectionCaps: [],
        securityBalance: 0n,
      };
      expect(() =>
        computeDisputeCaps({ ...input, earlyReturnRefund: -1n }),
      ).toThrow(RangeError);
      expect(() =>
        computeDisputeCaps({ ...input, earlyReturnRefund: 400_001n }),
      ).toThrow(RangeError);
    });

    it('verdictRefundPerPlant: đơn thường = giá gói; đơn lấy sớm = đã dùng / số cây đang chăm', () => {
      expect(verdictRefundPerPlant({ basePrice: BASE_PRICE })).toBe(200_000n);
      expect(
        verdictRefundPerPlant({ basePrice: BASE_PRICE, earlyReturn: null }),
      ).toBe(200_000n);
      expect(
        verdictRefundPerPlant({
          basePrice: BASE_PRICE,
          earlyReturn: { used, caredPlantCount: 2 },
        }),
      ).toBe(66_666n);
      // Lấy sớm trong 24 giờ cuối: đã dùng trọn 400.000 → mỗi cây 200.000 như đơn thường.
      expect(
        verdictRefundPerPlant({
          basePrice: BASE_PRICE,
          earlyReturn: { used: 400_000n, caredPlantCount: 2 },
        }),
      ).toBe(200_000n);
      expect(() => verdictRefundPerPlant({ basePrice: -1n })).toThrow(
        RangeError,
      );
      expect(() =>
        verdictRefundPerPlant({
          basePrice: BASE_PRICE,
          earlyReturn: { used, caredPlantCount: 0 },
        }),
      ).toThrow(RangeError);
    });

    it('admin xử cây A mất giá trị → khách 353.333 + 3.000.000, vườn 118.667 + 400.000, nền tảng 12.000', () => {
      const earlyReturn = { used, caredPlantCount: 2 };
      const amounts = computeVerdictAmounts(
        [{ verdict: 'VALUE_LOST', protectionCap: CAP_A }],
        verdictRefundPerPlant({ basePrice: BASE_PRICE, earlyReturn }),
        earlyReturn,
      );
      expect(amounts.refund).toBe(66_666n);
      expect(amounts.compensation).toBe(3_000_000n);
      const result = settle(amounts.refund, amounts.compensation);
      expect(result.customerRefund).toBe(353_333n);
      expect(result.compensation).toBe(3_000_000n);
      expect(result.providerReceives).toBe(118_667n);
      expect(result.securityReturn).toBe(400_000n);
      expect(result.platformFee).toBe(12_000n);
      // Sổ đơn 484.000 và sổ bảo đảm 3.400.000 đều về 0.
      expect(
        result.customerRefund + result.providerReceives + result.platformFee,
      ).toBe(484_000n);
      expect(result.compensation + result.securityReturn).toBe(3_400_000n);
    });

    it('MỌI cây đang chăm đều lỗi → hoàn trọn phần đã dùng 133.333 (không phải 2 × 66.666): khách nhận lại đủ 400.000, vườn không giữ đồng công nào', () => {
      const earlyReturn = { used, caredPlantCount: 2 };
      const amounts = computeVerdictAmounts(
        [
          { verdict: 'VALUE_LOST', protectionCap: CAP_A },
          { verdict: 'VALUE_LOST', protectionCap: CAP_B },
        ],
        verdictRefundPerPlant({ basePrice: BASE_PRICE, earlyReturn }),
        earlyReturn,
      );
      expect(amounts.refund).toBe(133_333n);
      expect(amounts.compensation).toBe(3_400_000n);
      // Tổng tiền công hoàn = phần chưa dùng + phần đã dùng = trọn giá công chốt.
      expect(unused + amounts.refund).toBe(FINAL_TOTAL);
      const result = settle(amounts.refund, amounts.compensation);
      expect(result.customerRefund).toBe(424_000n);
      expect(result.providerReceives).toBe(60_000n);
      expect(result.platformFee).toBe(0n);
      expect(result.compensation).toBe(3_400_000n);
      expect(result.securityReturn).toBe(0n);
      // Lỗi dịch vụ (không đền) cũng hoàn trọn phần đã dùng.
      expect(
        computeVerdictAmounts(
          [
            { verdict: 'SERVICE_FAULT', protectionCap: CAP_A },
            { verdict: 'SERVICE_FAULT', protectionCap: CAP_B },
          ],
          verdictRefundPerPlant({ basePrice: BASE_PRICE, earlyReturn }),
          earlyReturn,
        ).refund,
      ).toBe(133_333n);
    });

    it('chỉ một phần cây đang chăm lỗi → mỗi cây floor(đã dùng / số cây), phần lẻ chưa hoàn', () => {
      // 1/2 cây: 66.666 (A lỗi, B không lỗi) — giữ nguyên nghiệp vụ đã chốt.
      const two = { used, caredPlantCount: 2 };
      expect(
        computeVerdictAmounts(
          [
            { verdict: 'SERVICE_FAULT', protectionCap: CAP_A },
            { verdict: 'NOT_AT_FAULT', protectionCap: CAP_B },
          ],
          verdictRefundPerPlant({ basePrice: BASE_PRICE, earlyReturn: two }),
          two,
        ).refund,
      ).toBe(66_666n);
      // 3 cây đang chăm, đã dùng 133.333 → mỗi cây 44.444: 2 cây lỗi 88.888; cả 3 cây lỗi 133.333 (không phải 133.332).
      const three = { used, caredPlantCount: 3 };
      const perPlant = verdictRefundPerPlant({
        basePrice: BASE_PRICE,
        earlyReturn: three,
      });
      expect(perPlant).toBe(44_444n);
      const faulty = { verdict: 'SERVICE_FAULT' as const, protectionCap: 0n };
      expect(
        computeVerdictAmounts([faulty, faulty], perPlant, three).refund,
      ).toBe(88_888n);
      expect(
        computeVerdictAmounts([faulty, faulty, faulty], perPlant, three).refund,
      ).toBe(133_333n);
    });

    it('lấy sớm trong 24 giờ cuối (đã dùng trọn 400.000): cả hai cây lỗi → 400.000 như đơn thường', () => {
      const earlyReturn = { used: FINAL_TOTAL, caredPlantCount: 2 };
      const faulty = { verdict: 'SERVICE_FAULT' as const, protectionCap: 0n };
      expect(
        computeVerdictAmounts(
          [faulty, faulty],
          verdictRefundPerPlant({ basePrice: BASE_PRICE, earlyReturn }),
          earlyReturn,
        ).refund,
      ).toBe(400_000n);
    });

    it('đơn thường (không truyền earlyReturn / null) → số cây lỗi × giá gói như cũ', () => {
      const faulty = { verdict: 'SERVICE_FAULT' as const, protectionCap: 0n };
      expect(computeVerdictAmounts([faulty, faulty], BASE_PRICE).refund).toBe(
        400_000n,
      );
      expect(
        computeVerdictAmounts([faulty, faulty], BASE_PRICE, null).refund,
      ).toBe(400_000n);
    });

    it('số cây lỗi nhiều hơn số cây đang chăm, hoặc đơn lấy sớm không hợp lệ → RangeError', () => {
      const faulty = { verdict: 'SERVICE_FAULT' as const, protectionCap: 0n };
      expect(() =>
        computeVerdictAmounts([faulty, faulty], 66_666n, {
          used,
          caredPlantCount: 1,
        }),
      ).toThrow(RangeError);
      expect(() =>
        computeVerdictAmounts([faulty], 66_666n, {
          used,
          caredPlantCount: 0,
        }),
      ).toThrow(RangeError);
      expect(() =>
        computeVerdictAmounts([faulty], 66_666n, {
          used: -1n,
          caredPlantCount: 2,
        }),
      ).toThrow(RangeError);
    });

    it('earlyReturnVerdictBasis: chấm dứt do vườn vi phạm (trừ 6 ngày, bấm 09:00 08/12) → hoàn công mỗi cây trên phần ĐÃ TRẢ vườn', () => {
      const basis = earlyReturnVerdictBasis(
        {
          serviceEndAt: new Date('2026-12-08T09:00:00+07:00'),
          careStartedAt: new Date('2026-12-01T08:00:00+07:00'),
          durationDaysSnapshot: 30,
          finalTotal: '400000',
          provisionalTotal: '400000',
          faultMissedDays: 6,
        },
        2,
      );
      expect(basis).toMatchObject({
        usedDays: 8,
        missedDays: 6,
        paidDays: 2,
        used: 26_666n,
        refundPerPlant: 13_333n,
      });
      // Admin xử cả 2 cây lỗi: R tổng = 373.334 + 26.666 = 400.000 ≤ giá công → chia tiền không vỡ sổ.
      expect(373_334n + 2n * basis!.refundPerPlant).toBeLessThanOrEqual(
        400_000n,
      );
    });

    it('earlyReturnVerdictBasis: đơn thường → null; đơn mẫu ngày 10/30 → 10/30 · 133.333 · mỗi cây 66.666', () => {
      const careStartedAt = new Date('2026-12-01T01:00:00.000Z');
      const order = {
        serviceEndAt: null as Date | null,
        careStartedAt,
        durationDaysSnapshot: 30,
        finalTotal: '400000',
        provisionalTotal: '400000',
      };
      expect(earlyReturnVerdictBasis(order, 2)).toBeNull();
      // Bấm sau 9 ngày 6 giờ → khối 24 giờ thứ 10.
      const serviceEndAt = new Date('2026-12-10T07:00:00.000Z');
      const basis = earlyReturnVerdictBasis({ ...order, serviceEndAt }, 2);
      expect(basis).toEqual({
        serviceEndAt,
        usedDays: 10,
        missedDays: 0,
        paidDays: 10,
        durationDays: 30,
        used: 133_333n,
        caredPlantCount: 2,
        refundPerPlant: 66_666n,
      });
      // Cùng một số với phần `settleOrder` tự hoàn: đã dùng + chưa dùng = giá công chốt.
      expect(basis!.used + unused).toBe(FINAL_TOTAL);
      // Đơn chưa chốt giá công (finalTotal null) → dùng giá tạm.
      expect(
        earlyReturnVerdictBasis({ ...order, serviceEndAt, finalTotal: null }, 2)
          ?.used,
      ).toBe(133_333n);
      expect(() =>
        earlyReturnVerdictBasis(
          { ...order, serviceEndAt, careStartedAt: null },
          2,
        ),
      ).toThrow(RangeError);
      expect(() =>
        earlyReturnVerdictBasis({ ...order, serviceEndAt }, 0),
      ).toThrow(RangeError);
    });

    describe('customerReceivesOnEarlyReturn — khớp bút toán REFUND thật', () => {
      const settlement = {
        packagePaid: FINAL_TOTAL,
        packageFeeCollected: 24_000n,
        finalTotal: FINAL_TOTAL,
        addons: [],
        pickupFee: 60_000n,
      };
      const receives = (refund: bigint, compensation = 0n) =>
        customerReceivesOnEarlyReturn({
          settlement,
          earlyReturnRefund: unused,
          refund,
          compensation,
        });
      // Khách đằng nào cũng nhận nhờ lấy sớm (không tranh chấp).
      const baseline = settle(0n).customerRefund;

      it('R 100.008: bút toán thật 388.676 → dòng tranh chấp 106.009 (công thức thường 106.008 lệch 1 đồng)', () => {
        expect(baseline).toBe(282_667n);
        expect(settle(100_008n).customerRefund).toBe(388_676n);
        expect(receives(100_008n)).toBe(106_009n);
        expect(baseline + receives(100_008n)).toBe(388_676n);
        // Công thức của đơn thường tính riêng 6% của R → 388.675, lệch bút toán thật.
        expect(customerReceives(100_008n, 0n)).toBe(106_008n);
      });

      it('R 66.666 + đền 3.000.000 → 70.666 + 3.000.000; không có gì → 0; chỉ đền → đúng tiền đền', () => {
        expect(receives(66_666n, 3_000_000n)).toBe(3_070_666n);
        expect(baseline + receives(66_666n)).toBe(353_333n);
        expect(receives(0n)).toBe(0n);
        expect(receives(0n, 400_000n)).toBe(400_000n);
      });

      it.each([1n, 8n, 9n, 50_000n, 100_008n, 133_332n, 133_333n])(
        'R %s → khoản lấy sớm + dòng tranh chấp luôn bằng đúng bút toán REFUND',
        (refund) => {
          expect(baseline + receives(refund)).toBe(
            settle(refund).customerRefund,
          );
        },
      );

      it('đơn có add-on 100.000 đã trả (phí 6.000) và 1 cây bị từ chối lúc nhận vẫn khớp bút toán', () => {
        // 2 cây ký 400.000, vườn nhận 1 cây → giá công chốt 200.000; lấy sớm ngày 10/30 → chưa dùng 133.334.
        const input = {
          packagePaid: 400_000n,
          packageFeeCollected: 24_000n,
          finalTotal: 200_000n,
          addons: [{ amount: 100_000n, customerFee: 6_000n }],
          pickupFee: 60_000n,
        };
        const early = computeEarlyReturnRefund({
          finalTotal: 200_000n,
          durationDays: 30,
          usedDays: 10,
        }).refund;
        const real = (refund: bigint) =>
          computeDisputeSettlement({ ...input, refund: early + refund })
            .customerRefund;
        const shown = customerReceivesOnEarlyReturn({
          settlement: input,
          earlyReturnRefund: early,
          refund: 100_008n,
          compensation: 1_000_000n,
        });
        expect(real(0n) + shown).toBe(real(100_008n) + 1_000_000n);
      });

      it('số âm hoặc R vượt tiền công đang giữ → RangeError', () => {
        expect(() => receives(-1n)).toThrow(RangeError);
        expect(() => receives(0n, -1n)).toThrow(RangeError);
        expect(() => receives(133_334n)).toThrow(RangeError);
      });
    });

    it('mọi cây không lỗi → R 0: chia đúng như đơn lấy sớm không tranh chấp (282.667 / 177.333 / 24.000)', () => {
      const amounts = computeVerdictAmounts(
        [{ verdict: 'NOT_AT_FAULT', protectionCap: CAP_A }],
        verdictRefundPerPlant({
          basePrice: BASE_PRICE,
          earlyReturn: { used, caredPlantCount: 2 },
        }),
      );
      expect(amounts.refund).toBe(0n);
      const result = settle(amounts.refund);
      expect(result.customerRefund).toBe(282_667n);
      expect(result.providerReceives).toBe(177_333n);
      expect(result.platformFee).toBe(24_000n);
    });
  });

  describe('customerReceives', () => {
    it.each([
      // Thoả thuận hoàn công 100.000 + đền 1.000.000.
      [100_000n, 1_000_000n, 1_106_000n],
      // Ba mức kết luận cây A.
      [0n, 0n, 0n],
      [200_000n, 0n, 212_000n],
      [200_000n, 3_000_000n, 3_212_000n],
      // Chỉ đền, không hoàn công → không có 6%.
      [0n, 400_000n, 400_000n],
      // Làm tròn HALF_UP: 6% của 8 = 0,48 → 0; 6% của 9 = 0,54 → 1.
      [8n, 0n, 8n],
      [9n, 0n, 10n],
    ])('R %s, C %s → %s', (refund, compensation, total) => {
      expect(customerReceives(refund, compensation)).toBe(total);
    });
  });
});
