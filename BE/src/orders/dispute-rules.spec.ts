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
  customerReceivesExtra,
  disputeReceivesCalculator,
  earlyReturnVerdictBasis,
  negotiationDueAt,
} from './dispute-rules';
import { computeDisputeSettlement } from '../payments/settlement';
import {
  type EarlyReturnOrder,
  type OrderLaborTerms,
  computeEarlyReturnRefund,
  legacyMissedDaysFacts,
  orderLaborInputFor,
  orderLaborTerms,
} from './early-return';

// Đơn mẫu: 2 cây × 200.000; cây A khai 3.000.000, cây B không khai → mức đền 400.000.
const BASE_PRICE = 200_000n;
const CAP_A = 3_000_000n;
const CAP_B = 400_000n;

// Hàm gốc ngày-cây cho test: `plantCount` cây A, B, C…, gói 30 ngày; `days` = khách lấy về sau đúng `days` × 24 giờ
// (null = chăm đủ gói). Không có khoản trừ riêng của cây.
const PLANT_IDS = ['A', 'B', 'C', 'D', 'E'];
const CARE_START = new Date('2026-12-01T01:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
function laborOf(
  finalTotal: bigint,
  plantCount: number,
  days: number | null = null,
): OrderLaborTerms {
  return orderLaborTerms({
    finalTotal,
    durationDays: 30,
    careStartedAt: CARE_START,
    serviceEndAt:
      days === null ? null : new Date(CARE_START.getTime() + days * DAY_MS),
    plantIds: PLANT_IDS.slice(0, plantCount),
    orderGaps: [],
    plantGaps: [],
    faultExit: false,
  });
}
// Như trên nhưng lấy số từ một đơn (dùng cho earlyReturnVerdictBasis). N ngày bỏ lỡ kiểu cũ → khoảng gạch 1..N.
const laborForOrder = (order: EarlyReturnOrder, plantCount: number) =>
  orderLaborTerms(
    orderLaborInputFor(order, {
      plantIds: PLANT_IDS.slice(0, plantCount),
      plantGaps: [],
      ...legacyMissedDaysFacts(order.faultMissedDays ?? null),
    }),
  );
// Đơn mẫu chăm đủ gói: 2 cây, công chốt 400.000 → mỗi cây 200.000.
const FULL = laborOf(400_000n, 2);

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
            [
              {
                plantId: 'A',
                verdict,
                protectionCap: CAP_A,
                declaredDeposit: 300_000n,
              },
            ],
            FULL,
          ).declaredForfeit,
        ).toBe(declaredForfeit);
      },
    );

    it('tính theo từng cây: A không lỗi, B vườn lỗi → vẫn mất 300.000 của cây A, không tính là thua', () => {
      expect(
        computeVerdictAmounts(
          [
            {
              plantId: 'A',
              verdict: 'NOT_AT_FAULT',
              protectionCap: CAP_A,
              declaredDeposit: 300_000n,
            },
            {
              plantId: 'B',
              verdict: 'SERVICE_FAULT',
              protectionCap: CAP_B,
              declaredDeposit: 0n,
            },
          ],
          FULL,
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
              plantId: 'A',
              verdict: 'NOT_AT_FAULT',
              protectionCap: CAP_A,
              declaredDeposit: -1n,
            },
          ],
          FULL,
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
            [{ plantId: 'A', verdict, protectionCap: CAP_A }],
            FULL,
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
          [{ plantId: 'B', verdict: 'VALUE_LOST', protectionCap: CAP_B }],
          FULL,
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
            { plantId: 'A', verdict: 'VALUE_LOST', protectionCap: CAP_A },
            { plantId: 'B', verdict: 'VALUE_LOST', protectionCap: CAP_B },
          ],
          FULL,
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
            { plantId: 'A', verdict: 'NOT_AT_FAULT', protectionCap: CAP_A },
            { plantId: 'B', verdict: 'SERVICE_FAULT', protectionCap: CAP_B },
          ],
          FULL,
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
            { plantId: 'A', verdict: 'NOT_AT_FAULT', protectionCap: CAP_A },
            { plantId: 'B', verdict: 'NOT_AT_FAULT', protectionCap: CAP_B },
          ],
          FULL,
        ),
      ).toEqual({
        refund: 0n,
        compensation: 0n,
        allNotAtFault: true,
        declaredForfeit: 0n,
      });
    });

    it('không có cây nào → 0 / 0 và không tính là thua; số âm → RangeError', () => {
      expect(computeVerdictAmounts([], FULL)).toEqual({
        refund: 0n,
        compensation: 0n,
        allNotAtFault: false,
        declaredForfeit: 0n,
      });
      expect(() =>
        computeVerdictAmounts([], { used: -1n, plants: [] }),
      ).toThrow(RangeError);
      expect(() =>
        computeVerdictAmounts(
          [{ plantId: 'A', verdict: 'VALUE_LOST', protectionCap: -1n }],
          FULL,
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
          autoRefund: unused,
        }),
      ).toEqual({ refundCap: 133_333n, compensationCap: 3_000_000n });
      expect(
        computeDisputeCaps({
          finalTotal: FINAL_TOTAL,
          paidAddonAmounts: [100_000n],
          disputedProtectionCaps: [CAP_A],
          securityBalance: 3_400_000n,
          autoRefund: unused,
        }).refundCap,
      ).toBe(233_333n);
    });

    it('đề nghị 133.333 OK, 133.334 → OFFER_EXCEEDS_CAP; đúng trần thì chia tiền không vỡ sổ', () => {
      const caps = computeDisputeCaps({
        finalTotal: FINAL_TOTAL,
        paidAddonAmounts: [],
        disputedProtectionCaps: [CAP_A],
        securityBalance: 3_400_000n,
        autoRefund: unused,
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
          autoRefund: 0n,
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
      expect(() => computeDisputeCaps({ ...input, autoRefund: -1n })).toThrow(
        RangeError,
      );
      expect(() =>
        computeDisputeCaps({ ...input, autoRefund: 400_001n }),
      ).toThrow(RangeError);
    });

    it('công đã dùng của MỖI cây (thay verdictRefundPerPlant): chăm đủ gói = công chốt ÷ số cây; đơn lấy sớm = đã dùng / số cây đang chăm', () => {
      expect(FULL.plants[0].used).toBe(200_000n);
      expect(FULL.plants[1].used).toBe(200_000n);
      expect(laborOf(FINAL_TOTAL, 2, 10).plants[0].used).toBe(66_666n);
      // Lấy sớm trong 24 giờ cuối: đã dùng trọn 400.000 → mỗi cây 200.000 như đơn thường.
      expect(laborOf(FINAL_TOTAL, 2, 30).plants[0].used).toBe(200_000n);
      expect(() => laborOf(-1n, 2)).toThrow(RangeError);
      expect(() => laborOf(FINAL_TOTAL, 0, 10)).toThrow(RangeError);
    });

    it('admin xử cây A mất giá trị → khách 353.333 + 3.000.000, vườn 118.667 + 400.000, nền tảng 12.000', () => {
      const amounts = computeVerdictAmounts(
        [{ plantId: 'A', verdict: 'VALUE_LOST', protectionCap: CAP_A }],
        laborOf(FINAL_TOTAL, 2, 10),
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
      const labor = laborOf(FINAL_TOTAL, 2, 10);
      const amounts = computeVerdictAmounts(
        [
          { plantId: 'A', verdict: 'VALUE_LOST', protectionCap: CAP_A },
          { plantId: 'B', verdict: 'VALUE_LOST', protectionCap: CAP_B },
        ],
        labor,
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
            { plantId: 'A', verdict: 'SERVICE_FAULT', protectionCap: CAP_A },
            { plantId: 'B', verdict: 'SERVICE_FAULT', protectionCap: CAP_B },
          ],
          labor,
        ).refund,
      ).toBe(133_333n);
    });

    it('chỉ một phần cây đang chăm lỗi → mỗi cây floor(đã dùng / số cây), phần lẻ chưa hoàn', () => {
      // 1/2 cây: 66.666 (A lỗi, B không lỗi) — giữ nguyên nghiệp vụ đã chốt.
      expect(
        computeVerdictAmounts(
          [
            { plantId: 'A', verdict: 'SERVICE_FAULT', protectionCap: CAP_A },
            { plantId: 'B', verdict: 'NOT_AT_FAULT', protectionCap: CAP_B },
          ],
          laborOf(FINAL_TOTAL, 2, 10),
        ).refund,
      ).toBe(66_666n);
      // 3 cây đang chăm, đã dùng 133.333 → mỗi cây 44.444: 2 cây lỗi 88.888; cả 3 cây lỗi 133.333 (không phải 133.332).
      const three = laborOf(FINAL_TOTAL, 3, 10);
      expect(three.used).toBe(used);
      expect(three.plants[0].used).toBe(44_444n);
      const faulty = (plantId: string) => ({
        plantId,
        verdict: 'SERVICE_FAULT' as const,
        protectionCap: 0n,
      });
      expect(
        computeVerdictAmounts([faulty('A'), faulty('B')], three).refund,
      ).toBe(88_888n);
      expect(
        computeVerdictAmounts([faulty('A'), faulty('B'), faulty('C')], three)
          .refund,
      ).toBe(133_333n);
    });

    it('lấy sớm trong 24 giờ cuối (đã dùng trọn 400.000): cả hai cây lỗi → 400.000 như đơn thường', () => {
      const labor = laborOf(FINAL_TOTAL, 2, 30);
      expect(labor.used).toBe(FINAL_TOTAL);
      const faulty = (plantId: string) => ({
        plantId,
        verdict: 'SERVICE_FAULT' as const,
        protectionCap: 0n,
      });
      expect(
        computeVerdictAmounts([faulty('A'), faulty('B')], labor).refund,
      ).toBe(400_000n);
    });

    it('đơn thường (chăm đủ gói) → số cây lỗi × công một cây như cũ', () => {
      const faulty = (plantId: string) => ({
        plantId,
        verdict: 'SERVICE_FAULT' as const,
        protectionCap: 0n,
      });
      expect(
        computeVerdictAmounts([faulty('A'), faulty('B')], FULL).refund,
      ).toBe(400_000n);
      expect(computeVerdictAmounts([faulty('A')], FULL).refund).toBe(200_000n);
    });

    it('cây lỗi không nằm trong danh sách cây đang chăm, hoặc số liệu không hợp lệ → RangeError', () => {
      const faulty = (plantId: string) => ({
        plantId,
        verdict: 'SERVICE_FAULT' as const,
        protectionCap: 0n,
      });
      expect(() =>
        computeVerdictAmounts(
          [faulty('A'), faulty('B')],
          laborOf(FINAL_TOTAL, 1, 10),
        ),
      ).toThrow(RangeError);
      expect(() =>
        computeVerdictAmounts([faulty('A')], laborOf(FINAL_TOTAL, 0, 10)),
      ).toThrow(RangeError);
      expect(() =>
        computeVerdictAmounts([faulty('A')], { used: -1n, plants: [] }),
      ).toThrow(RangeError);
    });

    it('earlyReturnVerdictBasis: chấm dứt do vườn vi phạm (trừ 6 ngày, bấm 09:00 08/12) → hoàn công mỗi cây trên phần ĐÃ TRẢ vườn', () => {
      const faultOrder = {
        serviceEndAt: new Date('2026-12-08T09:00:00+07:00'),
        careStartedAt: new Date('2026-12-01T08:00:00+07:00'),
        durationDaysSnapshot: 30,
        finalTotal: '400000',
        provisionalTotal: '400000',
        faultMissedDays: 6,
      };
      const basis = earlyReturnVerdictBasis(
        faultOrder,
        laborForOrder(faultOrder, 2),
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
      expect(
        earlyReturnVerdictBasis(order, laborForOrder(order, 2)),
      ).toBeNull();
      // Bấm sau 9 ngày 6 giờ → khối 24 giờ thứ 10.
      const serviceEndAt = new Date('2026-12-10T07:00:00.000Z');
      const early = { ...order, serviceEndAt };
      const basis = earlyReturnVerdictBasis(early, laborForOrder(early, 2));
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
      const provisional = { ...order, serviceEndAt, finalTotal: null };
      expect(
        earlyReturnVerdictBasis(provisional, laborForOrder(provisional, 2))
          ?.used,
      ).toBe(133_333n);
      const broken = { ...order, serviceEndAt, careStartedAt: null };
      expect(() =>
        earlyReturnVerdictBasis(broken, laborForOrder(broken, 2)),
      ).toThrow(RangeError);
      expect(() =>
        earlyReturnVerdictBasis(early, laborForOrder(early, 0)),
      ).toThrow(RangeError);
    });

    describe('customerReceivesExtra — khớp bút toán REFUND thật', () => {
      const settlement = {
        packagePaid: FINAL_TOTAL,
        packageFeeCollected: 24_000n,
        finalTotal: FINAL_TOTAL,
        addons: [],
        pickupFee: 60_000n,
      };
      const receives = (refund: bigint, compensation = 0n) =>
        customerReceivesExtra({
          settlement,
          autoRefund: unused,
          refund,
          compensation,
          pickupFeeToCustomerBefore: false,
          pickupFeeToCustomerAfter: false,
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
        const shown = customerReceivesExtra({
          settlement: input,
          autoRefund: early,
          refund: 100_008n,
          compensation: 1_000_000n,
          pickupFeeToCustomerBefore: false,
          pickupFeeToCustomerAfter: false,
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
        [{ plantId: 'A', verdict: 'NOT_AT_FAULT', protectionCap: CAP_A }],
        laborOf(FINAL_TOTAL, 2, 10),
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

describe('dispute-rules — hoàn theo công của chính cây (hàm gốc ngày-cây)', () => {
  const faulty = (plantId: string) => ({
    plantId,
    verdict: 'SERVICE_FAULT' as const,
    protectionCap: 0n,
  });
  const settleWith = (packagePaid: bigint, refund: bigint) =>
    computeDisputeSettlement({
      packagePaid,
      packageFeeCollected: (packagePaid * 6n) / 100n,
      finalTotal: packagePaid,
      addons: [],
      pickupFee: 60_000n,
      refund,
    });

  it('BR-173: đơn cũ ký 300.000 cho 2 cây (giá gói 200.000) — Admin phán lỗi không còn vượt tiền công', () => {
    const labor = laborOf(300_000n, 2);
    expect(computeVerdictAmounts([faulty('A')], labor).refund).toBe(150_000n);
    const both = computeVerdictAmounts([faulty('A'), faulty('B')], labor);
    expect(both.refund).toBe(300_000n);
    // Chia tiền không lỗi máy chủ: khách nhận lại trọn 300.000 + 18.000.
    expect(settleWith(300_000n, both.refund).customerRefund).toBe(318_000n);
    // Cách cũ (giá gói × số cây lỗi = 400.000) vượt tiền công 300.000 → RangeError (lỗi 500).
    expect(() => settleWith(300_000n, 2n * BASE_PRICE)).toThrow(RangeError);
    // Ký 500.000 cho 2 cây, cả hai lỗi → 500.000 (cách cũ hoàn thiếu 100.000).
    expect(
      computeVerdictAmounts([faulty('A'), faulty('B')], laborOf(500_000n, 2))
        .refund,
    ).toBe(500_000n);
  });

  it('chăm đủ gói, cây A trừ ngày 4–6: A lỗi → 180.000, B lỗi → 200.000, cả hai → 380.000; trần 380.000', () => {
    const labor = orderLaborTerms({
      finalTotal: 400_000n,
      durationDays: 30,
      careStartedAt: CARE_START,
      serviceEndAt: null,
      plantIds: ['A', 'B'],
      orderGaps: [],
      plantGaps: [{ plantId: 'A', fromDay: 4, toDay: 6 }],
      faultExit: false,
    });
    expect(labor.refund).toBe(20_000n);
    expect(computeVerdictAmounts([faulty('A')], labor).refund).toBe(180_000n);
    expect(computeVerdictAmounts([faulty('B')], labor).refund).toBe(200_000n);
    const both = computeVerdictAmounts([faulty('A'), faulty('B')], labor);
    expect(both.refund).toBe(380_000n);
    // Tự hoàn + hoàn thêm = trọn công chốt → chia tiền không vỡ sổ.
    expect(labor.refund + both.refund).toBe(400_000n);
    const caps = computeDisputeCaps({
      finalTotal: 400_000n,
      paidAddonAmounts: [],
      disputedProtectionCaps: [CAP_A],
      securityBalance: 3_400_000n,
      autoRefund: labor.refund,
    });
    expect(caps.refundCap).toBe(380_000n);
    expect(checkOffer(380_000n, 0n, caps)).toBe('OK');
    expect(checkOffer(380_001n, 0n, caps)).toBe('OFFER_EXCEEDS_CAP');
  });

  it('lấy về ngày 8, cây A mất công từ ngày 4: A lỗi → 20.000 (không lấy từ công cây B 53.333)', () => {
    const labor = orderLaborTerms({
      finalTotal: 400_000n,
      durationDays: 30,
      careStartedAt: CARE_START,
      serviceEndAt: new Date(CARE_START.getTime() + 8 * DAY_MS),
      plantIds: ['A', 'B'],
      orderGaps: [],
      plantGaps: [{ plantId: 'A', fromDay: 4, toDay: null }],
      faultExit: false,
    });
    expect(computeVerdictAmounts([faulty('A')], labor).refund).toBe(20_000n);
    expect(
      computeVerdictAmounts([faulty('A'), faulty('B')], labor).refund,
    ).toBe(labor.used);
  });

  it('mọi cây CÒN ngày trả công đều lỗi → hoàn trọn labor.used (cây đã mất trọn công không cần phán lỗi)', () => {
    // 3 cây, công chốt 100.001, cây A mất công từ ngày 1: B + C mỗi cây 33.333, cả đơn 66.667.
    const labor = orderLaborTerms({
      finalTotal: 100_001n,
      durationDays: 30,
      careStartedAt: CARE_START,
      serviceEndAt: null,
      plantIds: ['A', 'B', 'C'],
      orderGaps: [],
      plantGaps: [{ plantId: 'A', fromDay: 1, toDay: null }],
      faultExit: false,
    });
    expect(
      computeVerdictAmounts([faulty('B'), faulty('C')], labor).refund,
    ).toBe(66_667n);
    expect(computeVerdictAmounts([faulty('B')], labor).refund).toBe(33_333n);
  });

  it('một cây bị kết luận hai lần → RangeError', () => {
    expect(() =>
      computeVerdictAmounts([faulty('A'), faulty('A')], FULL),
    ).toThrow(RangeError);
  });

  describe('customerReceivesExtra — hai cờ phí lấy cây riêng cho trước / sau tranh chấp', () => {
    const settlement = {
      packagePaid: 400_000n,
      packageFeeCollected: 24_000n,
      finalTotal: 400_000n,
      addons: [],
      pickupFee: 60_000n,
    };
    const extra = (before: boolean, after: boolean) =>
      customerReceivesExtra({
        settlement,
        autoRefund: 293_334n,
        refund: 53_333n,
        compensation: 0n,
        pickupFeeToCustomerBefore: before,
        pickupFeeToCustomerAfter: after,
      });

    it('cùng cờ hai lần → phí lấy cây triệt tiêu, ra đúng phần hoàn thêm + 6%', () => {
      expect(extra(false, false)).toBe(56_533n);
      expect(extra(true, true)).toBe(56_533n);
    });

    it('phí lấy cây chỉ về khách SAU tranh chấp → dòng này cộng đúng 60.000', () => {
      expect(extra(false, true)).toBe(116_533n);
    });
  });
});

describe('disputeReceivesCalculator — dòng "khách nhận tổng cộng" = chênh của bút toán REFUND thật', () => {
  // Vườn chốt giá lẻ 300.001 cho 2 cây (BR-173), cây B bị từ chối lúc nhận → công chốt cây A 150.000, phần chênh
  // 150.001; phí 6% đã thu 18.000; phí lấy cây 60.000; chăm đủ gói, không ô gạch (labor.refund = 0).
  const settlement = {
    packagePaid: 300_001n,
    packageFeeCollected: 18_000n,
    finalTotal: 150_000n,
    addons: [],
    pickupFee: 60_000n,
  };
  const fullTerm = {
    endedEarly: false,
    refund: 0n,
    pickupFeeToCustomer: false,
  };

  it('có cây bị từ chối, thoả thuận hoàn 100.008 → 106.009 (6% làm tròn một lần trên 250.009), không phải 106.008', () => {
    const receives = disputeReceivesCalculator(settlement, fullTerm);
    const settle = (refund: bigint) =>
      computeDisputeSettlement({ ...settlement, refund }).customerRefund;
    // Bút toán thật: 265.010 có tranh chấp − 159.001 không tranh chấp.
    expect(settle(100_008n) - settle(0n)).toBe(106_009n);
    expect(receives(100_008n, 0n)).toBe(106_009n);
    expect(receives(100_008n, 1_000_000n)).toBe(1_106_009n);
  });

  it('đơn thường (không từ chối cây, không tự hoàn) → giữ đúng số cũ R + 6% + C: 100.000 + 1.000.000 → 1.106.000', () => {
    const receives = disputeReceivesCalculator(
      {
        packagePaid: 400_000n,
        packageFeeCollected: 24_000n,
        finalTotal: 400_000n,
        addons: [],
        pickupFee: 60_000n,
      },
      fullTerm,
    );
    for (const refund of [
      0n,
      1n,
      100_000n,
      100_008n,
      200_000n,
      399_999n,
      400_000n,
    ]) {
      expect(receives(refund, 3_000_000n)).toBe(
        customerReceives(refund, 3_000_000n),
      );
    }
    // R vượt tiền công đang giữ (hàm chia tiền ném RangeError) → công thức thường, màn không hỏng.
    expect(receives(400_001n, 0n)).toBe(customerReceives(400_001n, 0n));
  });
});
