import { computeDisputeSettlement } from '../payments/settlement';
import {
  type OrderLaborInput,
  type PlantLaborDeduction,
  computeEarlyReturnRefund,
  countUsedDays,
  earlyReturnTerms,
  orderLaborTerms,
  previewEarlyReturn,
} from './early-return';

// Hàm gốc ngày-cây. Đơn mẫu: 2 cây, công chốt 400.000, gói 30 ngày, phí 6% đã thu 24.000, phí lấy cây 60.000,
// sàn lấy 12% của vườn, nhận cây 08:00 01/12 (+07:00).
const CARE_STARTED_AT = new Date('2026-12-01T08:00:00+07:00');
const at = (iso: string) => new Date(`${iso}+07:00`);
const DAY_MS = 24 * 60 * 60 * 1000;
const PLANT_IDS = ['A', 'B', 'C', 'D', 'E'];

const input = (patch: Partial<OrderLaborInput> = {}): OrderLaborInput => ({
  finalTotal: 400_000n,
  durationDays: 30,
  careStartedAt: CARE_STARTED_AT,
  serviceEndAt: null,
  faultMissedDays: null,
  plantIds: ['A', 'B'],
  deductions: [],
  exitWithinRight: false,
  ...patch,
});

const cut = (
  plantId: string,
  fromDay: number,
  toDay: number | null,
): PlantLaborDeduction => ({ plantId, fromDay, toDay });

// Chia tiền thật của đơn mẫu với phần tự hoàn R của hàm gốc.
const settle = (refund: bigint, pickupFeeToCustomer = false) =>
  computeDisputeSettlement({
    packagePaid: 400_000n,
    packageFeeCollected: 24_000n,
    finalTotal: 400_000n,
    addons: [],
    pickupFee: 60_000n,
    refund,
    pickupFeeToCustomer,
  });

describe('orderLaborTerms — hàm gốc ngày-cây', () => {
  describe('không có khoản trừ → bằng từng đồng với công thức theo ngày của cả đơn', () => {
    // Công thức cũ (độc lập với hàm gốc): đã dùng = floor(công chốt × ngày trả công / ngày gói).
    const oldFormula = (
      finalTotal: bigint,
      serviceEndAt: Date | null,
      fault: number | null,
    ) => {
      if (!serviceEndAt) {
        return { used: finalTotal, refund: 0n, pickupFeeToCustomer: false };
      }
      const usedDays = countUsedDays(CARE_STARTED_AT, serviceEndAt, 30);
      const { used, refund } = computeEarlyReturnRefund({
        finalTotal,
        durationDays: 30,
        usedDays: Math.max(0, usedDays - (fault ?? 0)),
      });
      return { used, refund, pickupFeeToCustomer: fault !== null };
    };

    it.each([400_000n, 300_000n, 999_999n, 1n, 0n])(
      'công chốt %s: mọi ngày 0…30 (đúng mốc và lệch 1 giờ), 1…5 cây, có / không ngày bỏ lỡ',
      (finalTotal) => {
        for (let plantCount = 1; plantCount <= 5; plantCount += 1) {
          const plantIds = PLANT_IDS.slice(0, plantCount);
          const ends: Array<Date | null> = [null];
          for (let day = 0; day <= 30; day += 1) {
            ends.push(new Date(CARE_STARTED_AT.getTime() + day * DAY_MS));
            ends.push(
              new Date(CARE_STARTED_AT.getTime() + day * DAY_MS + 3_600_000),
            );
          }
          for (const serviceEndAt of ends) {
            for (const fault of [null, 0, 6, 40]) {
              const labor = orderLaborTerms(
                input({
                  finalTotal,
                  serviceEndAt,
                  faultMissedDays: fault,
                  plantIds,
                }),
              );
              const expected = oldFormula(finalTotal, serviceEndAt, fault);
              expect({
                used: labor.used,
                refund: labor.refund,
                pickupFeeToCustomer: labor.pickupFeeToCustomer,
              }).toEqual(expected);
              expect(labor.endedEarly).toBe(serviceEndAt !== null);
              // Hàm bọc cũ cũng ra đúng số đó.
              const wrapped = earlyReturnTerms({
                serviceEndAt,
                careStartedAt: CARE_STARTED_AT,
                durationDaysSnapshot: 30,
                finalTotal: finalTotal.toString(),
                provisionalTotal: finalTotal.toString(),
                faultMissedDays: fault,
              });
              expect(wrapped?.refund ?? 0n).toBe(labor.refund);
            }
          }
        }
      },
    );

    it('chăm đủ gói: ngày đã chăm = số ngày gói, refund 0, phí lấy cây về vườn', () => {
      expect(orderLaborTerms(input())).toMatchObject({
        endedEarly: false,
        usedDays: 30,
        missedDays: 0,
        paidPlantDays: 60,
        used: 400_000n,
        refund: 0n,
        pickupFeeToCustomer: false,
      });
    });

    it('đơn mẫu lấy sớm 09:00 08/12 → khách 310.934 · vườn 153.866 · sàn 19.200', () => {
      const labor = orderLaborTerms(
        input({ serviceEndAt: at('2026-12-08T09:00:00') }),
      );
      expect(labor.usedDays).toBe(8);
      expect(labor.paidPlantDays).toBe(16);
      expect(labor.used).toBe(106_666n);
      const result = settle(labor.refund, labor.pickupFeeToCustomer);
      expect(result.customerRefund).toBe(310_934n);
      expect(result.providerReceives).toBe(153_866n);
      expect(result.platformFee).toBe(19_200n);
      // Màn xem trước nhận thẳng kết quả hàm gốc → cùng số.
      expect(
        previewEarlyReturn({
          packagePaid: 400_000n,
          packageFeeCollected: 24_000n,
          finalTotal: 400_000n,
          addons: [],
          pickupFee: 60_000n,
          careStartedAt: CARE_STARTED_AT,
          at: at('2026-12-08T09:00:00'),
          durationDays: 30,
          labor,
        }),
      ).toMatchObject({
        customerReceives: 310_934n,
        providerReceives: 153_866n,
        platformFee: 19_200n,
      });
    });
  });

  describe('khoản trừ theo từng cây', () => {
    it('chăm đủ gói, cây A trừ ngày 4–6 → 27 + 30 = 57 ngày-cây · đã dùng 380.000 · tự hoàn 20.000', () => {
      const labor = orderLaborTerms(input({ deductions: [cut('A', 4, 6)] }));
      expect(labor.paidPlantDays).toBe(57);
      expect(labor.used).toBe(380_000n);
      expect(labor.refund).toBe(20_000n);
      expect(labor.plants).toEqual([
        { plantId: 'A', ownUnpaidDays: 3, paidDays: 27, used: 180_000n },
        { plantId: 'B', ownUnpaidDays: 0, paidDays: 30, used: 200_000n },
      ]);
      // Chia thật: khách 21.200 · vườn 394.400 · sàn 68.400.
      const result = settle(labor.refund);
      expect(result.customerRefund).toBe(21_200n);
      expect(result.providerReceives).toBe(394_400n);
      expect(result.platformFee).toBe(68_400n);
    });

    it('cây A trừ từ ngày 4 tới hết, lấy về 09:00 08/12 → A 3 + B 8 = 11 ngày-cây · đã dùng 73.333', () => {
      const labor = orderLaborTerms(
        input({
          serviceEndAt: at('2026-12-08T09:00:00'),
          deductions: [cut('A', 4, null)],
        }),
      );
      expect(labor.plants.map((plant) => plant.paidDays)).toEqual([3, 8]);
      expect(labor.paidPlantDays).toBe(11);
      expect(labor.used).toBe(73_333n);
      expect(labor.refund).toBe(326_667n);
      expect(labor.plants.map((plant) => plant.used)).toEqual([
        20_000n,
        53_333n,
      ]);
    });

    it('cả 2 cây trừ từ ngày 1 → đã dùng 0, tự hoàn 400.000', () => {
      const labor = orderLaborTerms(
        input({ deductions: [cut('A', 1, null), cut('B', 1, null)] }),
      );
      expect(labor.paidPlantDays).toBe(0);
      expect(labor.used).toBe(0n);
      expect(labor.refund).toBe(400_000n);
    });

    it('cây A có 2 khoảng trừ chồng nhau → tính HỢP các ngày, không cộng số ngày', () => {
      // Ngày 4–6 và 5–8 → hợp 4–8 = 5 ngày (không phải 3 + 4 = 7).
      const overlap = orderLaborTerms(
        input({ deductions: [cut('A', 4, 6), cut('A', 5, 8)] }),
      );
      expect(overlap.plants[0]).toMatchObject({
        ownUnpaidDays: 5,
        paidDays: 25,
      });
      expect(overlap.used).toBe(366_666n);
      // Trùng hẳn: 4–6 hai lần → 3 ngày.
      const twice = orderLaborTerms(
        input({ deductions: [cut('A', 4, 6), cut('A', 4, 6)] }),
      );
      expect(twice.plants[0].ownUnpaidDays).toBe(3);
      // Khoảng nằm trong khoảng khác: 1–10 và 3–5 → 10 ngày.
      const nested = orderLaborTerms(
        input({ deductions: [cut('A', 3, 5), cut('A', 1, 10)] }),
      );
      expect(nested.plants[0].ownUnpaidDays).toBe(10);
      // Hai khoảng rời nhau: 1–3 và 7–9 → 6 ngày.
      const apart = orderLaborTerms(
        input({ deductions: [cut('A', 7, 9), cut('A', 1, 3)] }),
      );
      expect(apart.plants[0].ownUnpaidDays).toBe(6);
    });

    it('khoảng trừ dài hơn số ngày đã chăm → cắt ở ngày đã chăm; khoảng bắt đầu sau ngày đã chăm → không trừ', () => {
      const end = at('2026-12-08T09:00:00');
      const long = orderLaborTerms(
        input({ serviceEndAt: end, deductions: [cut('A', 4, 20)] }),
      );
      expect(long.plants[0]).toMatchObject({ ownUnpaidDays: 5, paidDays: 3 });
      const later = orderLaborTerms(
        input({ serviceEndAt: end, deductions: [cut('A', 10, 12)] }),
      );
      expect(later.plants[0]).toMatchObject({ ownUnpaidDays: 0, paidDays: 8 });
    });

    it('ngày bỏ lỡ (cả đơn) cộng với khoản trừ riêng của cây, không âm', () => {
      // Lấy về 09:00 08/12, bỏ lỡ 6 ngày: A trừ thêm 4–5 → max(0, 8 − 6 − 2) = 0; B 2.
      const labor = orderLaborTerms(
        input({
          serviceEndAt: at('2026-12-08T09:00:00'),
          faultMissedDays: 6,
          deductions: [cut('A', 4, 5)],
        }),
      );
      expect(labor.plants.map((plant) => plant.paidDays)).toEqual([0, 2]);
      expect(labor.used).toBe(13_333n);
      expect(labor.pickupFeeToCustomer).toBe(true);
    });

    it('3 cây lộ phần lẻ: công từng cây cộng lại có thể thiếu 1 đồng so với công cả đơn', () => {
      // Lấy về sau đúng 10 ngày: mỗi cây floor(400.000 × 10 / 90) = 44.444, cả đơn floor(400.000 × 30 / 90) = 133.333.
      const tenDays = orderLaborTerms(
        input({
          serviceEndAt: new Date(CARE_STARTED_AT.getTime() + 10 * DAY_MS),
          plantIds: ['A', 'B', 'C'],
        }),
      );
      expect(tenDays.plants.map((plant) => plant.used)).toEqual([
        44_444n,
        44_444n,
        44_444n,
      ]);
      expect(tenDays.used).toBe(133_333n);
      // Chăm đủ gói, công chốt 100.001, cây A trừ từ ngày 1: B, C mỗi cây 33.333, cả đơn 66.667.
      const odd = orderLaborTerms(
        input({
          finalTotal: 100_001n,
          plantIds: ['A', 'B', 'C'],
          deductions: [cut('A', 1, null)],
        }),
      );
      expect(odd.plants.map((plant) => plant.used)).toEqual([
        0n,
        33_333n,
        33_333n,
      ]);
      expect(odd.used).toBe(66_667n);
      expect(odd.refund).toBe(33_334n);
    });
  });

  describe('cờ phí lấy cây', () => {
    it('lấy về trong quyền (exitWithinRight) → phí lấy cây về khách; đơn chăm đủ gói thì không', () => {
      expect(
        orderLaborTerms(
          input({
            serviceEndAt: at('2026-12-08T09:00:00'),
            exitWithinRight: true,
          }),
        ).pickupFeeToCustomer,
      ).toBe(true);
      expect(
        orderLaborTerms(input({ exitWithinRight: true })).pickupFeeToCustomer,
      ).toBe(false);
    });

    it('đơn chăm đủ gói bỏ qua faultMissedDays (chỉ đơn dừng sớm mới có), như hàm cũ', () => {
      expect(orderLaborTerms(input({ faultMissedDays: 6 }))).toMatchObject({
        missedDays: 0,
        refund: 0n,
        pickupFeeToCustomer: false,
      });
    });
  });

  describe('dữ liệu hỏng → RangeError', () => {
    it.each<[string, Partial<OrderLaborInput>]>([
      ['tiền âm', { finalTotal: -1n }],
      ['số ngày gói 0', { durationDays: 0 }],
      ['không có cây', { plantIds: [] }],
      ['cây trùng', { plantIds: ['A', 'A'] }],
      ['khoản trừ của cây lạ', { deductions: [cut('Z', 1, 3)] }],
      ['fromDay 0', { deductions: [cut('A', 0, 3)] }],
      ['toDay trước fromDay', { deductions: [cut('A', 5, 4)] }],
      ['fromDay không nguyên', { deductions: [cut('A', 1.5, 3)] }],
      [
        'dừng sớm thiếu careStartedAt',
        { careStartedAt: null, serviceEndAt: at('2026-12-08T09:00:00') },
      ],
      [
        'faultMissedDays âm',
        { serviceEndAt: at('2026-12-08T09:00:00'), faultMissedDays: -1 },
      ],
    ])('%s', (_label, patch) => {
      expect(() => orderLaborTerms(input(patch))).toThrow(RangeError);
    });
  });
});
