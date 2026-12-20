import { reportPeriodStates } from '../care-reports/report-windows';
import { computeDisputeSettlement } from '../payments/settlement';
import { orderLaborTerms } from './early-return';
import {
  type FeedbackRowFact,
  type LaborFactsInput,
  feedbackRowFact,
  laborFactsFrom,
  MISSED_REPORT_STRIKE_FROM,
  missesStrikeAlwaysFor,
} from './labor-facts';
import { assertSplitInvariants } from './labor-grid.invariants.testkit';
import { providerFaultStatus } from './provider-fault';

// Đơn mẫu: 2 cây A, B × 200.000; gói 30 ngày, báo cáo 3 ngày/lần; nhận cây 08:00 01/12 (giờ VN); khách trả 484.000.
const CARE_STARTED_AT = new Date('2026-12-01T01:00:00Z');
const CARE_DUE_AT = new Date('2026-12-31T01:00:00Z');
const at = (iso: string) => new Date(`${iso}+07:00`);
const HOUR_MS = 3_600_000;

const row = (patch: Partial<FeedbackRowFact> = {}): FeedbackRowFact => ({
  feedbackId: 'fb-1',
  plantId: 'A',
  periodIndex: 2,
  periodFromDay: 4,
  periodToDay: 6,
  state: 'FAULT',
  faultAt: at('2026-12-06T20:00:00'),
  appealed: false,
  adminDueAt: null,
  resolvedAt: null,
  ...patch,
});

const facts = (patch: Partial<LaborFactsInput> = {}) =>
  laborFactsFrom({
    durationDays: 30,
    reportFrequencyDays: 3,
    careStartedAt: CARE_STARTED_AT,
    careDueAt: CARE_DUE_AT,
    serviceEndAt: null,
    monitored: true,
    plantIds: ['A', 'B'],
    missedPeriods: [],
    missedDoorOpen: false,
    rows: [],
    pendingAs: 'BLOCK',
    now: at('2026-12-20T00:00:00'),
    ...patch,
  });

// Chia đơn mẫu theo sự việc → [khách, vườn, sàn]; kiểm bất biến luôn.
function split(result: ReturnType<typeof laborFactsFrom>, end: Date | null) {
  const labor = orderLaborTerms({
    finalTotal: 400_000n,
    durationDays: 30,
    careStartedAt: CARE_STARTED_AT,
    serviceEndAt: end,
    plantIds: result.plantIds,
    orderGaps: result.orderGaps,
    plantGaps: result.plantGaps,
    faultExit: result.faultExit,
  });
  const settlement = computeDisputeSettlement({
    packagePaid: 400_000n,
    packageFeeCollected: 24_000n,
    finalTotal: 400_000n,
    addons: [],
    pickupFee: 60_000n,
    refund: labor.refund,
    pickupFeeToCustomer: labor.pickupFeeToCustomer,
  });
  assertSplitInvariants({
    totalPaid: settlement.totalPaid,
    customer: settlement.customerRefund,
    provider: settlement.providerReceives,
    platform: settlement.platformFee,
    finalTotal: 400_000n,
    labor,
  });
  return {
    cells: labor.plants.map((plant) => plant.paidDays),
    money: [
      settlement.customerRefund,
      settlement.providerReceives,
      settlement.platformFee,
    ],
  };
}

describe('laborFactsFrom — sự việc → ô gạch + cửa "lấy cây về vì vườn có lỗi"', () => {
  it('điểm chốt 1 + mốc 19/12: kỳ bỏ lỡ luôn gạch chỉ với đơn đặt từ 2026-12-19T04:20:00.000Z (đơn trước mốc giữ luật cũ)', () => {
    expect(MISSED_REPORT_STRIKE_FROM.toISOString()).toBe(
      '2026-12-19T04:20:00.000Z',
    );
    expect(missesStrikeAlwaysFor(new Date('2026-12-19T04:19:59.999Z'))).toBe(
      false,
    );
    expect(missesStrikeAlwaysFor(new Date('2026-12-19T04:20:00.000Z'))).toBe(
      true,
    );
    expect(missesStrikeAlwaysFor(new Date('2026-12-12T03:00:00.000Z'))).toBe(
      false,
    );
    // Thiếu createdAt (object test / dữ liệu dựng tay) → coi là đơn mới.
    expect(missesStrikeAlwaysFor(undefined)).toBe(true);
    expect(missesStrikeAlwaysFor(null)).toBe(true);
    // Bỏ trống trong laborFactsFrom = đơn mới (luôn gạch).
    expect(facts({ missedPeriods: [2] }).orderGaps).toEqual([
      { periodIndex: 2, fromDay: 4, toDay: 6 },
    ]);
  });

  it('đơn trước mốc, bỏ kỳ 2: chăm đủ gói → 0 · 412.000 · 72.000; lấy về thường 09:00 08/12 (8 + 8) → 310.934 · 153.866 · 19.200; qua cửa vì bỏ báo cáo → kỳ bỏ lỡ gạch như đơn mới', () => {
    const old = { missedPeriods: [2], missesStrikeAlways: false };
    expect(split(facts(old), null)).toEqual({
      cells: [30, 30],
      money: [0n, 412_000n, 72_000n],
    });
    const end = at('2026-12-08T09:00:00');
    expect(split(facts({ ...old, serviceEndAt: end }), end)).toEqual({
      cells: [8, 8],
      money: [310_934n, 153_866n, 19_200n],
    });
    // Đơn mới cùng sự việc: 42.400 · 376.800 · 64.800 và 353.334 · 118.666 · 12.000 (5 + 5).
    expect(split(facts({ missedPeriods: [2] }), null).money).toEqual([
      42_400n,
      376_800n,
      64_800n,
    ]);
    expect(
      split(facts({ missedPeriods: [2], serviceEndAt: end }), end).money,
    ).toEqual([353_334n, 118_666n, 12_000n]);
    // Bỏ kỳ 1 + 2, qua cửa vì bỏ báo cáo (2 + 2) → 455.734 · 23.466 · 4.800 ở cả hai luật.
    for (const missesStrikeAlways of [false, true]) {
      expect(
        split(
          facts({
            missedPeriods: [1, 2],
            missedDoorOpen: true,
            missesStrikeAlways,
            serviceEndAt: end,
          }),
          end,
        ).money,
      ).toEqual([455_734n, 23_466n, 4_800n]);
    }
  });

  it('cây A lỗi kỳ 2 (F 20:00 06/12), lấy về 09:00 08/12 → gạch dài, qua cửa vì phản ánh → 3 + 8 ô · 406.267 · 64.533 · 13.200', () => {
    const end = at('2026-12-08T09:00:00');
    const result = facts({ serviceEndAt: end, rows: [row()] });
    expect(result).toMatchObject({
      orderGaps: [],
      plantGaps: [
        {
          plantId: 'A',
          periodIndex: 2,
          feedbackId: 'fb-1',
          fromDay: 4,
          toDay: null,
          withinRight: true,
        },
      ],
      faultExit: true,
      reasons: ['CARE_FEEDBACK_FAULT'],
      pending: false,
    });
    expect(split(result, end)).toEqual({
      cells: [3, 8],
      money: [406_267n, 64_533n, 13_200n],
    });
  });

  it('lỗi cũ hết quyền (F 10:00 05/12), lấy về 09:00 08/12 → gạch ngắn, lấy về thường → 5 + 8 · 332.134 · 136.266 · 15.600', () => {
    const end = at('2026-12-08T09:00:00');
    const result = facts({
      serviceEndAt: end,
      rows: [row({ faultAt: at('2026-12-05T10:00:00') })],
    });
    expect(result.faultExit).toBe(false);
    expect(result.reasons).toEqual([]);
    expect(split(result, end)).toEqual({
      cells: [5, 8],
      money: [332_134n, 136_266n, 15_600n],
    });
  });

  it('hai lý do cùng mở → reasons theo thứ tự cố định, ô gạch 2 lần tính 1 (hình mục 1.2) → 5 + 8 · 392.134 · 76.266 · 15.600', () => {
    // Nộp kỳ 1, 2; bỏ kỳ 3 + 4; kháng 20:00 06/12 (hạn Admin 20:00 09/12), Admin phán lỗi 08:00 14/12 (trễ).
    const end = at('2026-12-14T09:00:00');
    const ruledAt = at('2026-12-14T08:00:00');
    const result = facts({
      serviceEndAt: end,
      missedPeriods: [4, 3],
      missedDoorOpen: true,
      rows: [
        row({
          appealed: true,
          adminDueAt: at('2026-12-09T20:00:00'),
          resolvedAt: ruledAt,
          faultAt: ruledAt,
        }),
      ],
    });
    expect(result.reasons).toEqual(['MISSED_REPORTS', 'CARE_FEEDBACK_FAULT']);
    expect(result.orderGaps).toEqual([
      { periodIndex: 3, fromDay: 7, toDay: 9 },
      { periodIndex: 4, fromDay: 10, toDay: 12 },
    ]);
    expect(result.plantGaps[0]).toMatchObject({ fromDay: 4, toDay: 9 });
    expect(split(result, end)).toEqual({
      cells: [5, 8],
      money: [392_134n, 76_266n, 15_600n],
    });
  });

  it('chưa bấm (T null) thì không bao giờ qua cửa, kể cả khi cửa đang mở', () => {
    const result = facts({ missedDoorOpen: true, missedPeriods: [1, 2] });
    expect(result.faultExit).toBe(false);
    expect(result.reasons).toEqual([]);
    // [mọi đơn]: kỳ bỏ lỡ vẫn gạch ô.
    expect(result.orderGaps).toHaveLength(2);
  });

  it('[chỉ qua cửa] (missesStrikeAlways false): kỳ bỏ lỡ chỉ gạch khi qua cửa', () => {
    const end = at('2026-12-08T09:00:00');
    expect(
      facts({ missedPeriods: [2], missesStrikeAlways: false }).orderGaps,
    ).toEqual([]);
    expect(
      facts({
        serviceEndAt: end,
        missedPeriods: [2],
        missesStrikeAlways: false,
        rows: [row()],
      }).orderGaps,
    ).toEqual([{ periodIndex: 2, fromDay: 4, toDay: 6 }]);
  });

  it('đơn không có luật giám sát → không gạch kỳ bỏ lỡ', () => {
    expect(facts({ monitored: false, missedPeriods: [2] }).orderGaps).toEqual(
      [],
    );
  });

  describe('dòng còn chờ', () => {
    const pendingRow = row({ state: 'PENDING', faultAt: null });
    const end = at('2026-12-08T09:00:00');

    it('BLOCK → pending true (chưa chia tiền), không gạch', () => {
      const result = facts({ serviceEndAt: end, rows: [pendingRow] });
      expect(result).toMatchObject({
        pending: true,
        hasPendingRows: true,
        plantGaps: [],
        faultExit: false,
      });
    });

    it('NOT_FAULT → như không lỗi: 8 + 8 · 310.934 · 153.866 · 19.200', () => {
      const result = facts({
        serviceEndAt: end,
        rows: [pendingRow],
        pendingAs: 'NOT_FAULT',
      });
      expect(result.pending).toBe(false);
      expect(result.hasPendingRows).toBe(true);
      expect(split(result, end).money).toEqual([310_934n, 153_866n, 19_200n]);
    });

    it('FAULT → như lỗi với F ở vô cùng (còn quyền nếu T trước hạn chăm): 3 + 8 · 406.267', () => {
      const result = facts({
        serviceEndAt: end,
        rows: [pendingRow],
        pendingAs: 'FAULT',
      });
      expect(result.faultExit).toBe(true);
      expect(split(result, end).money).toEqual([406_267n, 64_533n, 13_200n]);
    });

    it('dòng CLEAR (NO_DEDUCTION / NOT_FAULT) không gạch, không chặn', () => {
      const result = facts({
        serviceEndAt: end,
        rows: [row({ state: 'CLEAR', faultAt: null })],
      });
      expect(result).toMatchObject({
        plantGaps: [],
        pending: false,
        faultExit: false,
      });
    });
  });

  describe('feedbackExitUntil — hạn quyền lấy về vì phản ánh, tại now', () => {
    const F = at('2026-12-06T20:00:00');
    it('now ≤ F + 48 giờ → F + 48 giờ; quá 1 ms → null', () => {
      const right = new Date(F.getTime() + 48 * HOUR_MS);
      expect(facts({ rows: [row()], now: right }).feedbackExitUntil).toEqual(
        right,
      );
      expect(
        facts({ rows: [row()], now: new Date(right.getTime() + 1) })
          .feedbackExitUntil,
      ).toBeNull();
    });

    it('không quá hạn chăm; tới hạn chăm → null', () => {
      const lateF = new Date(CARE_DUE_AT.getTime() - 10 * HOUR_MS);
      expect(
        facts({
          rows: [row({ faultAt: lateF })],
          now: new Date(CARE_DUE_AT.getTime() - HOUR_MS),
        }).feedbackExitUntil,
      ).toEqual(CARE_DUE_AT);
      expect(
        facts({ rows: [row({ faultAt: lateF })], now: CARE_DUE_AT })
          .feedbackExitUntil,
      ).toBeNull();
    });

    it('nhiều dòng → hạn muộn nhất', () => {
      const later = at('2026-12-07T08:00:00');
      expect(
        facts({
          rows: [row(), row({ feedbackId: 'fb-2', faultAt: later })],
          now: at('2026-12-07T09:00:00'),
        }).feedbackExitUntil,
      ).toEqual(new Date(later.getTime() + 48 * HOUR_MS));
    });
  });

  describe('mốc 6 ngày bỏ báo cáo (vườn không nộp gì) — cùng cách xem trước tính cửa', () => {
    // Kỳ bỏ lỡ tại T theo khung nộp giờ VN + providerFaultStatus(T) — như loadLaborFacts khi xem trước.
    const doorAt = (end: Date, strikeAlways: boolean) => {
      const missedPeriods = reportPeriodStates({
        durationDays: 30,
        reportFrequencyDays: 3,
        careStartedAt: CARE_STARTED_AT,
        serviceEndAt: null,
        orderStatus: 'IN_CARE',
        submittedPeriods: [],
        now: end,
      })
        .filter((period) => period.state === 'MISSED')
        .map((period) => period.periodIndex);
      const status = providerFaultStatus({
        durationDays: 30,
        reportFrequencyDays: 3,
        careStartedAt: CARE_STARTED_AT,
        now: end,
        submittedPeriods: [],
      });
      return facts({
        serviceEndAt: end,
        missedPeriods,
        missedDoorOpen: status.eligible,
        missesStrikeAlways: strikeAlways,
      });
    };

    it('23:59:59 07/12 → cửa đóng; [mọi đơn] 4 + 4 · 367.467 · 106.933 · 9.600; [chỉ qua cửa] 7 + 7 · 325.067 · 142.133 · 16.800', () => {
      const end = at('2026-12-07T23:59:59');
      const always = doorAt(end, true);
      expect(always.faultExit).toBe(false);
      expect(split(always, end)).toEqual({
        cells: [4, 4],
        money: [367_467n, 106_933n, 9_600n],
      });
      expect(split(doorAt(end, false), end)).toEqual({
        cells: [7, 7],
        money: [325_067n, 142_133n, 16_800n],
      });
    });

    it('00:00:00 08/12 → cửa mở vì bỏ báo cáo; 1 + 1 · 469.867 · 11.733 · 2.400', () => {
      const end = at('2026-12-08T00:00:00');
      const result = doorAt(end, true);
      expect(result.faultExit).toBe(true);
      expect(result.reasons).toEqual(['MISSED_REPORTS']);
      expect(split(result, end)).toEqual({
        cells: [1, 1],
        money: [469_867n, 11_733n, 2_400n],
      });
    });
  });

  it('fault_missed_days = số ngày trong hợp orderGaps: bỏ 1, nộp 2, bỏ 3 + 4 → 9 ngày', () => {
    const end = at('2026-12-14T09:00:00');
    const status = providerFaultStatus({
      durationDays: 30,
      reportFrequencyDays: 3,
      careStartedAt: CARE_STARTED_AT,
      now: end,
      submittedPeriods: [2],
    });
    expect(status).toMatchObject({ eligible: true, missedDaysTotal: 9 });
    const result = facts({
      serviceEndAt: end,
      missedPeriods: [1, 3, 4],
      missedDoorOpen: status.eligible,
    });
    const labor = orderLaborTerms({
      finalTotal: 400_000n,
      durationDays: 30,
      careStartedAt: CARE_STARTED_AT,
      serviceEndAt: end,
      plantIds: result.plantIds,
      orderGaps: result.orderGaps,
      plantGaps: result.plantGaps,
      faultExit: result.faultExit,
    });
    expect(labor.missedDays).toBe(status.missedDaysTotal);
    expect(split(result, end)).toEqual({
      cells: [5, 5],
      money: [413_334n, 58_666n, 12_000n],
    });
  });
});

describe('feedbackRowFact — dòng DB qua effectiveOutcome', () => {
  const feedback = {
    periodIndex: 2,
    replyDueAt: at('2026-12-08T09:00:00'),
    repliedAt: null,
  };
  const dbRow = {
    feedbackId: 'fb-1',
    plantId: 'A',
    periodFromDay: 4,
    periodToDay: 6,
    outcome: 'PENDING_REPLY' as const,
    faultAt: null,
    appealed: false,
    adminDueAt: null,
    resolvedAt: null,
  };

  it('im lặng bộ quét chưa ghi → FAULT, F = hạn trả lời; còn hạn → PENDING', () => {
    expect(
      feedbackRowFact(dbRow, feedback, at('2026-12-08T09:00:01')),
    ).toMatchObject({ state: 'FAULT', faultAt: feedback.replyDueAt });
    expect(
      feedbackRowFact(dbRow, feedback, at('2026-12-08T09:00:00')),
    ).toMatchObject({ state: 'PENDING', faultAt: null });
  });

  it('dòng im lặng Admin lật NOT_FAULT còn fault_at cũ → CLEAR (không gạch)', () => {
    expect(
      feedbackRowFact(
        { ...dbRow, outcome: 'NOT_FAULT', faultAt: feedback.replyDueAt },
        feedback,
        at('2026-12-20T00:00:00'),
      ),
    ).toMatchObject({ state: 'CLEAR', faultAt: null });
  });

  it('PENDING_ADMIN → PENDING; NO_DEDUCTION → CLEAR', () => {
    const replied = { ...feedback, repliedAt: at('2026-12-07T09:00:00') };
    expect(
      feedbackRowFact(
        { ...dbRow, outcome: 'PENDING_ADMIN', appealed: true },
        replied,
        at('2026-12-20T00:00:00'),
      ).state,
    ).toBe('PENDING');
    expect(
      feedbackRowFact(
        { ...dbRow, outcome: 'NO_DEDUCTION' },
        replied,
        at('2026-12-20T00:00:00'),
      ).state,
    ).toBe('CLEAR');
  });
});

describe('laborFactsFrom — faultExitMoment (giá trị ghi vào fault_exit_at)', () => {
  it('khách bấm 09:00 08/12, F = 20:00 06/12 → lúc bấm; bấm 10:00 06/12 rồi F = 09:00 08/12 → F', () => {
    const pressedAfter = at('2026-12-08T09:00:00');
    expect(
      facts({ serviceEndAt: pressedAfter, rows: [row()] }).faultExitMoment,
    ).toEqual(pressedAfter);
    const F = at('2026-12-08T09:00:00');
    expect(
      facts({
        serviceEndAt: at('2026-12-06T10:00:00'),
        rows: [row({ faultAt: F })],
      }).faultExitMoment,
    ).toEqual(F);
  });

  it('cửa mở vì bỏ báo cáo → lúc bấm, kể cả khi có thêm dòng lỗi sau đó', () => {
    const T = at('2026-12-14T09:00:00');
    expect(
      facts({
        serviceEndAt: T,
        missedPeriods: [3, 4],
        missedDoorOpen: true,
        rows: [row({ faultAt: at('2026-12-14T10:00:00') })],
      }).faultExitMoment,
    ).toEqual(T);
  });

  it('không qua cửa / chỉ qua cửa nhờ dòng chờ coi như lỗi → null', () => {
    expect(
      facts({
        serviceEndAt: at('2026-12-10T09:00:00'),
        rows: [row({ faultAt: at('2026-12-05T10:00:00') })],
      }).faultExitMoment,
    ).toBeNull();
    const asFault = facts({
      serviceEndAt: at('2026-12-08T09:00:00'),
      rows: [row({ state: 'PENDING', faultAt: null })],
      pendingAs: 'FAULT',
    });
    expect(asFault.faultExit).toBe(true);
    expect(asFault.faultExitMoment).toBeNull();
  });
});

describe('ca 7.2 đặc tả — vườn chốt giá 300.000 cho 2 cây (khách trả 300.000 + 18.000 + 60.000 = 378.000)', () => {
  // Chia với công chốt 300.000 (giá gói đã trả cũng 300.000) → [khách, vườn, sàn], kiểm bất biến.
  const split300 = (
    result: ReturnType<typeof laborFactsFrom>,
    end: Date | null,
  ) => {
    const labor = orderLaborTerms({
      finalTotal: 300_000n,
      durationDays: 30,
      careStartedAt: CARE_STARTED_AT,
      serviceEndAt: end,
      plantIds: result.plantIds,
      orderGaps: result.orderGaps,
      plantGaps: result.plantGaps,
      faultExit: result.faultExit,
    });
    const settlement = computeDisputeSettlement({
      packagePaid: 300_000n,
      packageFeeCollected: 18_000n,
      finalTotal: 300_000n,
      addons: [],
      pickupFee: 60_000n,
      refund: labor.refund,
      pickupFeeToCustomer: labor.pickupFeeToCustomer,
    });
    assertSplitInvariants({
      totalPaid: settlement.totalPaid,
      customer: settlement.customerRefund,
      provider: settlement.providerReceives,
      platform: settlement.platformFee,
      finalTotal: 300_000n,
      labor,
    });
    expect(settlement.totalPaid).toBe(378_000n);
    return [
      settlement.customerRefund,
      settlement.providerReceives,
      settlement.platformFee,
    ];
  };

  it('chăm đủ gói không lỗi → 0 · 324.000 · 54.000', () => {
    expect(split300(facts(), null)).toEqual([0n, 324_000n, 54_000n]);
  });

  it('như ca 1.5 (F = 20:00 06/12, lấy về 09:00 08/12, 3 + 8 ô, qua cửa) → 319.700 · 48.400 · 9.900', () => {
    const T = at('2026-12-08T09:00:00');
    expect(split300(facts({ serviceEndAt: T, rows: [row()] }), T)).toEqual([
      319_700n,
      48_400n,
      9_900n,
    ]);
  });
});
