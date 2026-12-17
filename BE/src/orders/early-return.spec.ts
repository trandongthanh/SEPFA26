import { computeDisputeSettlement } from '../payments/settlement';
import {
  MIN_EARLY_RETURN_DAYS,
  computeEarlyReturnRefund,
  countUsedDays,
  earlyReturnRefundForOrder,
  earlyReturnTerms,
  perPlantUsedPortion,
  previewEarlyReturn,
} from './early-return';

// Đơn mẫu: 2 cây × 200.000 = 400.000, gói 30 ngày, phí 6% đã thu 24.000, phí lấy cây 60.000
// (sổ đơn 484.000). Bắt đầu chăm 08:00 01/12 (+07:00).
const CARE_STARTED_AT = new Date('2026-12-01T08:00:00+07:00');
const DURATION_DAYS = 30;
const at = (iso: string) => new Date(`${iso}+07:00`);

const SAMPLE = {
  packagePaid: 400_000n,
  packageFeeCollected: 24_000n,
  finalTotal: 400_000n,
  addons: [],
  pickupFee: 60_000n,
  careStartedAt: CARE_STARTED_AT,
  durationDays: DURATION_DAYS,
};

const sampleOrder = (serviceEndAt: Date | null) => ({
  serviceEndAt,
  careStartedAt: CARE_STARTED_AT,
  durationDaysSnapshot: DURATION_DAYS,
  finalTotal: '400000',
  provisionalTotal: '400000',
});

describe('early-return', () => {
  it('MIN_EARLY_RETURN_DAYS đang là 0 (chờ mentor) — đổi thì phải xem lại bảng mốc', () => {
    expect(MIN_EARLY_RETURN_DAYS).toBe(0);
  });

  describe('countUsedDays — khối 24 giờ từ lúc bắt đầu chăm, phần lẻ tính 1 ngày', () => {
    it('bấm 10:00 01/12 (mới 2 giờ) → 1 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-01T10:00:00'), 30),
      ).toBe(1);
    });

    it('bấm ngay lúc bắt đầu chăm (0 giờ) → vẫn tính tối thiểu 1 ngày', () => {
      expect(countUsedDays(CARE_STARTED_AT, CARE_STARTED_AT, 30)).toBe(1);
    });

    it('đúng 08:00 02/12 (tròn 24 giờ) → 1 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-02T08:00:00'), 30),
      ).toBe(1);
    });

    it('08:00 02/12 + 1ms → 2 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-02T08:00:00.001'), 30),
      ).toBe(2);
    });

    it('08:00 02/12 − 1ms → 1 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-02T07:59:59.999'), 30),
      ).toBe(1);
    });

    it('bấm 14:00 10/12 (9 ngày 6 giờ) → 10 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-10T14:00:00'), 30),
      ).toBe(10);
    });

    it('bấm 09:00 30/12 (trong 24 giờ cuối) → 30 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-30T09:00:00'), 30),
      ).toBe(30);
    });

    it('đúng 08:00 30/12 (tròn 29 × 24 giờ) → 29 ngày; + 1ms → 30 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-30T08:00:00'), 30),
      ).toBe(29);
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-30T08:00:00.001'), 30),
      ).toBe(30);
    });

    it('đúng 08:00 31/12 (tròn 30 × 24 giờ) → 30 ngày', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2026-12-31T08:00:00'), 30),
      ).toBe(30);
    });

    it('quá hạn gói → chặn trần ở số ngày gói', () => {
      expect(
        countUsedDays(CARE_STARTED_AT, at('2027-01-15T08:00:00'), 30),
      ).toBe(30);
    });

    it('gói 1 ngày → luôn 1 ngày', () => {
      expect(countUsedDays(CARE_STARTED_AT, at('2026-12-01T09:00:00'), 1)).toBe(
        1,
      );
      expect(countUsedDays(CARE_STARTED_AT, at('2026-12-05T09:00:00'), 1)).toBe(
        1,
      );
    });

    it('ném RangeError khi đầu vào vô lý', () => {
      // Bấm trước lúc bắt đầu chăm.
      expect(() =>
        countUsedDays(CARE_STARTED_AT, at('2026-12-01T07:59:59'), 30),
      ).toThrow(RangeError);
      expect(() =>
        countUsedDays(CARE_STARTED_AT, at('2026-12-02T08:00:00'), 0),
      ).toThrow(RangeError);
      expect(() =>
        countUsedDays(CARE_STARTED_AT, at('2026-12-02T08:00:00'), -3),
      ).toThrow(RangeError);
      expect(() =>
        countUsedDays(CARE_STARTED_AT, at('2026-12-02T08:00:00'), 7.5),
      ).toThrow(RangeError);
      expect(() => countUsedDays(new Date(NaN), CARE_STARTED_AT, 30)).toThrow(
        RangeError,
      );
      expect(() => countUsedDays(CARE_STARTED_AT, new Date(NaN), 30)).toThrow(
        RangeError,
      );
    });
  });

  describe('computeEarlyReturnRefund — đã dùng = floor(finalTotal × ngày / gói), R = phần còn lại', () => {
    it('10/30 ngày của 400.000 → đã dùng 133.333, R 266.667', () => {
      expect(
        computeEarlyReturnRefund({
          finalTotal: 400_000n,
          durationDays: 30,
          usedDays: 10,
        }),
      ).toEqual({ used: 133_333n, refund: 266_667n });
    });

    it('1/30 ngày → đã dùng 13.333, R 386.667', () => {
      expect(
        computeEarlyReturnRefund({
          finalTotal: 400_000n,
          durationDays: 30,
          usedDays: 1,
        }),
      ).toEqual({ used: 13_333n, refund: 386_667n });
    });

    it('30/30 ngày → R = 0', () => {
      expect(
        computeEarlyReturnRefund({
          finalTotal: 400_000n,
          durationDays: 30,
          usedDays: 30,
        }),
      ).toEqual({ used: 400_000n, refund: 0n });
    });

    it('đã dùng + R luôn đúng bằng finalTotal với mọi số ngày', () => {
      for (let usedDays = 1; usedDays <= 30; usedDays += 1) {
        const { used, refund } = computeEarlyReturnRefund({
          finalTotal: 400_000n,
          durationDays: 30,
          usedDays,
        });
        expect(used + refund).toBe(400_000n);
        expect(refund >= 0n).toBe(true);
      }
    });

    it('giá công 0đ → đã dùng 0, R 0', () => {
      expect(
        computeEarlyReturnRefund({
          finalTotal: 0n,
          durationDays: 30,
          usedDays: 10,
        }),
      ).toEqual({ used: 0n, refund: 0n });
    });

    it('ném RangeError khi đầu vào vô lý', () => {
      const call = (
        finalTotal: bigint,
        durationDays: number,
        usedDays: number,
      ) => computeEarlyReturnRefund({ finalTotal, durationDays, usedDays });
      expect(() => call(-1n, 30, 10)).toThrow(RangeError);
      expect(() => call(400_000n, 0, 1)).toThrow(RangeError);
      expect(() => call(400_000n, 30, -1)).toThrow(RangeError);
      expect(() => call(400_000n, 30, 31)).toThrow(RangeError);
      expect(() => call(400_000n, 30, 1.5)).toThrow(RangeError);
    });
  });

  describe('earlyReturnRefundForOrder — R mà settleOrder cộng vào refund', () => {
    it('đơn thường (serviceEndAt null) → 0', () => {
      expect(earlyReturnRefundForOrder(sampleOrder(null))).toBe(0n);
    });

    it('bấm 14:00 10/12 → 266.667', () => {
      expect(
        earlyReturnRefundForOrder(sampleOrder(at('2026-12-10T14:00:00'))),
      ).toBe(266_667n);
    });

    it('bấm 10:00 01/12 → 386.667', () => {
      expect(
        earlyReturnRefundForOrder(sampleOrder(at('2026-12-01T10:00:00'))),
      ).toBe(386_667n);
    });

    it('bấm 09:00 30/12 (24 giờ cuối) → 0', () => {
      expect(
        earlyReturnRefundForOrder(sampleOrder(at('2026-12-30T09:00:00'))),
      ).toBe(0n);
    });

    it('finalTotal null → dùng provisionalTotal', () => {
      expect(
        earlyReturnRefundForOrder({
          ...sampleOrder(at('2026-12-10T14:00:00')),
          finalTotal: null,
          provisionalTotal: '600000',
        }),
        // 600.000 × 10 / 30 = 200.000 đã dùng → R 400.000
      ).toBe(400_000n);
    });

    it('1 cây bị từ chối lúc nhận (finalTotal 200.000) → R tính trên giá chốt', () => {
      expect(
        earlyReturnRefundForOrder({
          ...sampleOrder(at('2026-12-10T14:00:00')),
          finalTotal: '200000',
        }),
        // 200.000 × 10 / 30 = 66.666 đã dùng → R 133.334
      ).toBe(133_334n);
    });

    it('có serviceEndAt mà thiếu careStartedAt (dữ liệu hỏng) → RangeError', () => {
      expect(() =>
        earlyReturnRefundForOrder({
          ...sampleOrder(at('2026-12-10T14:00:00')),
          careStartedAt: null,
        }),
      ).toThrow(RangeError);
    });
  });

  describe('previewEarlyReturn — số xem trước, tính bằng computeDisputeSettlement', () => {
    it('bấm 14:00 10/12 → 10 ngày; khách 282.667 · vườn 177.333 · nền tảng 24.000', () => {
      expect(
        previewEarlyReturn({ ...SAMPLE, at: at('2026-12-10T14:00:00') }),
      ).toEqual({
        usedDays: 10,
        missedDays: 0,
        paidDays: 10,
        durationDays: 30,
        pickupFeeRefunded: 0n,
        usedAmount: 133_333n,
        refundAmount: 266_667n,
        feeRefund: 16_000n,
        customerReceives: 282_667n,
        providerReceives: 177_333n,
        platformFee: 24_000n,
      });
    });

    it('bấm 10:00 01/12 (2 giờ) → 1 ngày; khách 409.867 · vườn 71.733 · nền tảng 2.400', () => {
      expect(
        previewEarlyReturn({ ...SAMPLE, at: at('2026-12-01T10:00:00') }),
      ).toEqual({
        usedDays: 1,
        missedDays: 0,
        paidDays: 1,
        durationDays: 30,
        pickupFeeRefunded: 0n,
        usedAmount: 13_333n,
        refundAmount: 386_667n,
        feeRefund: 23_200n,
        customerReceives: 409_867n,
        providerReceives: 71_733n,
        platformFee: 2_400n,
      });
    });

    it('bấm 09:00 30/12 (24 giờ cuối) → 30 ngày, R = 0, chia như đơn thường', () => {
      expect(
        previewEarlyReturn({ ...SAMPLE, at: at('2026-12-30T09:00:00') }),
      ).toEqual({
        usedDays: 30,
        missedDays: 0,
        paidDays: 30,
        durationDays: 30,
        pickupFeeRefunded: 0n,
        usedAmount: 400_000n,
        refundAmount: 0n,
        feeRefund: 0n,
        customerReceives: 0n,
        providerReceives: 412_000n,
        platformFee: 72_000n,
      });
    });

    it('đúng 08:00 31/12 (tròn 30 × 24 giờ) → 30 ngày, R = 0', () => {
      const preview = previewEarlyReturn({
        ...SAMPLE,
        at: at('2026-12-31T08:00:00'),
      });
      expect(preview.usedDays).toBe(30);
      expect(preview.refundAmount).toBe(0n);
      expect(preview.customerReceives).toBe(0n);
    });

    it('đúng 08:00 02/12 → 1 ngày; + 1ms → 2 ngày (đã dùng 26.666)', () => {
      const exact = previewEarlyReturn({
        ...SAMPLE,
        at: at('2026-12-02T08:00:00'),
      });
      expect(exact.usedDays).toBe(1);
      expect(exact.usedAmount).toBe(13_333n);
      const justAfter = previewEarlyReturn({
        ...SAMPLE,
        at: at('2026-12-02T08:00:00.001'),
      });
      expect(justAfter.usedDays).toBe(2);
      expect(justAfter.usedAmount).toBe(26_666n);
      expect(justAfter.refundAmount).toBe(373_334n);
    });

    it('có add-on 100.000 đã làm (khách trả 106.000) → add-on không bị cắt, 12% trên đã dùng + add-on', () => {
      const preview = previewEarlyReturn({
        ...SAMPLE,
        addons: [{ amount: 100_000n, customerFee: 6_000n }],
        at: at('2026-12-10T14:00:00'),
      });
      // Khách vẫn chỉ nhận R + 6% của R — add-on giữ nguyên.
      expect(preview.usedAmount).toBe(133_333n);
      expect(preview.refundAmount).toBe(266_667n);
      expect(preview.feeRefund).toBe(16_000n);
      expect(preview.customerReceives).toBe(282_667n);
      // Vườn: (133.333 + 100.000) − 12% (28.000) + 60.000 = 265.333.
      expect(preview.providerReceives).toBe(265_333n);
      // Nền tảng: 6% còn giữ (30.000 − 16.000) + 12% (28.000) = 42.000.
      expect(preview.platformFee).toBe(42_000n);
      // Sổ đơn 590.000 chia hết.
      expect(
        preview.customerReceives +
          preview.providerReceives +
          preview.platformFee,
      ).toBe(590_000n);
    });

    it('1 cây bị từ chối lúc nhận → customerReceives gồm cả phần chênh cây bị từ chối', () => {
      const preview = previewEarlyReturn({
        ...SAMPLE,
        finalTotal: 200_000n,
        at: at('2026-12-10T14:00:00'),
      });
      // Đã dùng 66.666, R 133.334; phần chênh 200.000 → hoàn (333.334) + 6% (20.000).
      expect(preview.usedAmount).toBe(66_666n);
      expect(preview.refundAmount).toBe(133_334n);
      expect(preview.feeRefund).toBe(20_000n);
      expect(preview.customerReceives).toBe(353_334n);
      // Vườn: 66.666 − 12% (8.000) + 60.000.
      expect(preview.providerReceives).toBe(118_666n);
      expect(preview.platformFee).toBe(12_000n);
    });

    it('khớp tuyệt đối với computeDisputeSettlement(refund = R của đơn) ở mọi ngày trong gói', () => {
      for (let day = 0; day <= 31; day += 1) {
        // Bấm lúc 14:00 mỗi ngày (ngày 0 = 6 giờ sau khi bắt đầu chăm).
        const pressedAt = new Date(
          CARE_STARTED_AT.getTime() + (day * 24 + 6) * 60 * 60 * 1000,
        );
        const preview = previewEarlyReturn({ ...SAMPLE, at: pressedAt });
        const real = computeDisputeSettlement({
          packagePaid: SAMPLE.packagePaid,
          packageFeeCollected: SAMPLE.packageFeeCollected,
          finalTotal: SAMPLE.finalTotal,
          addons: SAMPLE.addons,
          pickupFee: SAMPLE.pickupFee,
          refund: earlyReturnRefundForOrder(sampleOrder(pressedAt)),
        });
        expect(preview.customerReceives).toBe(real.customerRefund);
        expect(preview.feeRefund).toBe(real.customerFeeRefund);
        expect(preview.providerReceives).toBe(real.providerReceives);
        expect(preview.platformFee).toBe(real.platformFee);
        // Sổ đơn về 0: tổng khách đã trả = khách + vườn + nền tảng.
        expect(
          preview.customerReceives +
            preview.providerReceives +
            preview.platformFee,
        ).toBe(real.totalPaid);
        expect(preview.platformFee >= 0n).toBe(true);
      }
    });
  });

  describe('ba sổ cộng về 0 — ví dụ 10/30 ngày', () => {
    it('sổ đơn 484.000 = khách 282.667 + vườn 177.333 + nền tảng 24.000; sổ bảo đảm về vườn đủ', () => {
      const refund = earlyReturnRefundForOrder(
        sampleOrder(at('2026-12-10T14:00:00')),
      );
      const settlement = computeDisputeSettlement({
        packagePaid: 400_000n,
        packageFeeCollected: 24_000n,
        finalTotal: 400_000n,
        addons: [],
        pickupFee: 60_000n,
        refund,
        securityBalance: 3_400_000n,
      });
      expect(settlement.totalPaid).toBe(484_000n);
      expect(settlement.customerRefund).toBe(282_667n);
      expect(settlement.providerReceives).toBe(177_333n);
      expect(settlement.platformFee).toBe(24_000n);
      expect(
        settlement.customerRefund +
          settlement.providerReceives +
          settlement.platformFee,
      ).toBe(settlement.totalPaid);
      // Sổ bảo đảm: không đền → trả đủ cho vườn.
      expect(settlement.compensation + settlement.securityReturn).toBe(
        3_400_000n,
      );
      // Phí 12% tính MỘT lần trên phần đã dùng (133.333 → 16.000), ghi vào dòng gói.
      expect(settlement.packageProviderFee).toBe(16_000n);
    });
  });

  describe('perPlantUsedPortion — phần đã dùng của 1 cây khi phân xử cây lỗi', () => {
    it('133.333 / 2 cây → 66.666 (phần lẻ bỏ)', () => {
      expect(perPlantUsedPortion(133_333n, 2)).toBe(66_666n);
    });

    it('1 cây → đúng bằng phần đã dùng; đã dùng 0 → 0', () => {
      expect(perPlantUsedPortion(133_333n, 1)).toBe(133_333n);
      expect(perPlantUsedPortion(0n, 2)).toBe(0n);
    });

    it('ném RangeError khi đầu vào vô lý', () => {
      expect(() => perPlantUsedPortion(-1n, 2)).toThrow(RangeError);
      expect(() => perPlantUsedPortion(133_333n, 0)).toThrow(RangeError);
      expect(() => perPlantUsedPortion(133_333n, 1.5)).toThrow(RangeError);
    });

    it('tranh chấp sau trả sớm, cây A lỗi: refund = R + 66.666 → khách 353.333 + đền 3.000.000 · vườn 118.667 + 400.000 · nền tảng 12.000', () => {
      const { used, refund } = computeEarlyReturnRefund({
        finalTotal: 400_000n,
        durationDays: 30,
        usedDays: 10,
      });
      const settlement = computeDisputeSettlement({
        packagePaid: 400_000n,
        packageFeeCollected: 24_000n,
        finalTotal: 400_000n,
        addons: [],
        pickupFee: 60_000n,
        refund: refund + perPlantUsedPortion(used, 2),
        compensation: 3_000_000n,
        securityBalance: 3_400_000n,
      });
      expect(settlement.customerRefund).toBe(353_333n);
      expect(settlement.providerReceives).toBe(118_667n);
      expect(settlement.platformFee).toBe(12_000n);
      expect(
        settlement.customerRefund +
          settlement.providerReceives +
          settlement.platformFee,
      ).toBe(484_000n);
      expect(settlement.compensation).toBe(3_000_000n);
      expect(settlement.securityReturn).toBe(400_000n);
    });

    it('cả 2 cây lỗi: refund = R + 2 × 66.666 = 399.999 ≤ tiền công đang giữ (không vượt trần)', () => {
      const { used, refund } = computeEarlyReturnRefund({
        finalTotal: 400_000n,
        durationDays: 30,
        usedDays: 10,
      });
      const total = refund + 2n * perPlantUsedPortion(used, 2);
      expect(total).toBe(399_999n);
      expect(() =>
        computeDisputeSettlement({
          packagePaid: 400_000n,
          packageFeeCollected: 24_000n,
          finalTotal: 400_000n,
          addons: [],
          pickupFee: 60_000n,
          refund: total,
        }),
      ).not.toThrow();
    });
  });

  describe('chấm dứt do vườn vi phạm — earlyReturnTerms + previewEarlyReturn (trừ ngày bỏ lỡ, phí lấy cây về khách)', () => {
    const faultOrder = (
      serviceEndAt: Date,
      faultMissedDays: number | null,
    ) => ({
      ...sampleOrder(serviceEndAt),
      faultMissedDays,
    });

    it('đơn thường → null; lấy sớm thường → trừ 0, phí lấy cây về vườn', () => {
      expect(earlyReturnTerms(sampleOrder(null))).toBeNull();
      expect(
        earlyReturnTerms(faultOrder(at('2026-12-08T09:00:00'), null)),
      ).toEqual({
        usedDays: 8,
        missedDays: 0,
        paidDays: 8,
        durationDays: 30,
        used: 106_666n,
        refund: 293_334n,
        pickupFeeToCustomer: false,
      });
    });

    it.each([
      // [mô tả, lúc bấm, số ngày bỏ lỡ, ngày tính, ngày trả, R, khách, vườn, nền tảng]
      [
        'bỏ kỳ 1 + 2, bấm 09:00 08/12',
        '2026-12-08T09:00:00',
        6,
        8,
        2,
        373_334n,
        455_734n,
        23_466n,
        4_800n,
      ],
      [
        'như trên, bấm 07:59 08/12 (khối 24 giờ thứ 7)',
        '2026-12-08T07:59:00',
        6,
        7,
        1,
        386_667n,
        469_867n,
        11_733n,
        2_400n,
      ],
      [
        'nộp kỳ 1, bỏ kỳ 2 + 3, bấm 09:00 11/12',
        '2026-12-11T09:00:00',
        6,
        11,
        5,
        333_334n,
        413_334n,
        58_666n,
        12_000n,
      ],
      [
        'bỏ kỳ 9 + 10, bấm 09:00 31/12 (sau hạn chăm, cắt 30 ngày)',
        '2026-12-31T09:00:00',
        6,
        30,
        24,
        80_000n,
        144_800n,
        281_600n,
        57_600n,
      ],
      [
        'trả công 0 ngày (bỏ hết, ngày tính = ngày bỏ lỡ)',
        '2026-12-07T07:00:00',
        6,
        6,
        0,
        400_000n,
        484_000n,
        0n,
        0n,
      ],
    ])(
      '%s',
      (
        _label,
        pressed,
        missed,
        usedDays,
        paidDays,
        refund,
        customer,
        provider,
        platform,
      ) => {
        const terms = earlyReturnTerms(faultOrder(at(pressed), missed));
        expect(terms).toMatchObject({
          usedDays,
          missedDays: missed,
          paidDays,
          refund,
          pickupFeeToCustomer: true,
        });
        expect(earlyReturnRefundForOrder(faultOrder(at(pressed), missed))).toBe(
          refund,
        );
        const preview = previewEarlyReturn({
          ...SAMPLE,
          at: at(pressed),
          faultMissedDays: missed,
        });
        expect(preview).toMatchObject({
          usedDays,
          missedDays: missed,
          paidDays,
          refundAmount: refund,
          pickupFeeRefunded: 60_000n,
          customerReceives: customer,
          providerReceives: provider,
          platformFee: platform,
        });
        // Cộng lại đúng tiền khách đã trả.
        expect(customer + provider + platform).toBe(484_000n);
        // Số xem trước = số chia thật (cùng computeDisputeSettlement, cờ phí lấy cây từ terms).
        const real = computeDisputeSettlement({
          packagePaid: 400_000n,
          packageFeeCollected: 24_000n,
          finalTotal: 400_000n,
          addons: [],
          pickupFee: 60_000n,
          refund: terms!.refund,
          pickupFeeToCustomer: terms!.pickupFeeToCustomer,
        });
        expect(real.customerRefund).toBe(customer);
        expect(real.providerReceives).toBe(provider);
      },
    );

    it('so với lấy sớm thường cùng lúc 09:00 08/12: khách 310.934 · vườn 153.866 · nền tảng 19.200', () => {
      expect(
        previewEarlyReturn({ ...SAMPLE, at: at('2026-12-08T09:00:00') }),
      ).toMatchObject({
        customerReceives: 310_934n,
        providerReceives: 153_866n,
        platformFee: 19_200n,
        pickupFeeRefunded: 0n,
      });
    });

    it('faultMissedDays âm / không nguyên → RangeError (dữ liệu hỏng)', () => {
      expect(() =>
        earlyReturnTerms(faultOrder(at('2026-12-08T09:00:00'), -1)),
      ).toThrow(RangeError);
      expect(() =>
        earlyReturnTerms(faultOrder(at('2026-12-08T09:00:00'), 1.5)),
      ).toThrow(RangeError);
    });
  });
});
