// Sự việc của một đơn → đầu vào hàm gốc lịch ô (`orderLaborTerms`, early-return.ts) — toán thuần, không đọc DB.
// MỘT định nghĩa cửa "lấy cây về vì vườn có lỗi" cho bấm nút, xem trước và chia tiền (PR2, chốt 19/12).
// Phần đọc DB nằm ở `loadLaborFacts` (payments/settle-order.ts) rồi gọi hàm này.
import {
  effectiveOutcome,
  FEEDBACK_EXIT_RIGHT_MS,
  type FeedbackOutcome,
  type FeedbackTiming,
  feedbackGap,
} from '../care-reports/feedback.rules';
import { periodDayRange } from '../care-reports/report-windows';
import type { DayRange } from './early-return';

/**
 * Điểm chốt 1 (19/12): kỳ vườn bỏ báo cáo LUÔN gạch ô của mọi cây, ở mọi đơn (kể cả chăm đủ gói, lấy về thường) —
 * NHƯNG chỉ cho đơn đặt từ mốc này (service_orders.created_at ≥ mốc). Mốc đặt ngay sau đơn mới nhất trên DB deploy
 * (Neon) lúc chốt: 4 đơn test đã hoàn tất ở đó đã chi tiền theo luật cũ, đổi luật cho chúng thì màn hình (GET đơn,
 * màn tiền vườn, màn Admin) sẽ hiện số khác lệnh chi đã ghi. Đơn trước mốc giữ luật 17/12: kỳ bỏ lỡ chỉ trừ khi khách
 * lấy cây về qua cửa "vườn có lỗi".
 */
export const MISSED_REPORT_STRIKE_FROM = new Date('2026-12-19T04:20:00.000Z');

/**
 * Đơn này có áp luật "bỏ 1 kỳ báo cáo → gạch ô kỳ đó ở mọi đơn" không — MỘT quyết định cho mọi nơi tính tiền công
 * (chia tiền, xem trước, màn tiền vườn, màn Admin, trần tranh chấp — tất cả đi qua `loadLaborFacts`) và cho câu
 * "vườn không được trả công" trong thông báo kỳ bỏ lỡ. Thiếu `createdAt` (object test, dữ liệu dựng tay) → coi là đơn mới.
 * Vd 04:19:59.999Z 19/12 → false · đúng 04:20:00.000Z → true.
 */
export function missesStrikeAlwaysFor(
  createdAt: Date | null | undefined,
): boolean {
  return (
    !createdAt || createdAt.getTime() >= MISSED_REPORT_STRIKE_FROM.getTime()
  );
}

/** Lý do cửa mở: bỏ báo cáo liên tiếp ≥ 6 ngày · phản ánh báo cáo kỳ thành lỗi vườn còn trong 48 giờ. */
export type ExitReason = 'MISSED_REPORTS' | 'CARE_FEEDBACK_FAULT';

/** Nguồn của một khoảng ô không trả công — màn hình hiện theo từng nguồn. */
export type GapReason = 'MISSED_REPORT' | 'CARE_FEEDBACK_FAULT';

/** Một dòng cây của phản ánh, đã qua `effectiveOutcome` tại `now`. */
export interface FeedbackRowFact {
  feedbackId: string;
  plantId: string;
  periodIndex: number;
  periodFromDay: number;
  periodToDay: number;
  // FAULT = đang là lỗi vườn · PENDING = chờ vườn trả lời / chờ Admin · CLEAR = NO_DEDUCTION / NOT_FAULT.
  state: 'FAULT' | 'PENDING' | 'CLEAR';
  // F — chỉ có ý nghĩa khi state = FAULT.
  faultAt: Date | null;
  appealed: boolean;
  adminDueAt: Date | null;
  resolvedAt: Date | null;
}

/**
 * Một dòng DB → sự việc, qua `effectiveOutcome(row, feedback, now)` (KHÔNG dựa `fault_at IS NOT NULL`):
 *  - dòng im lặng bộ quét chưa ghi (PENDING_REPLY quá hạn trả lời) → FAULT, F = hạn trả lời;
 *  - dòng im lặng Admin đã lật NOT_FAULT vẫn còn `fault_at` cũ → CLEAR (không gạch);
 *  - PENDING_REPLY còn hạn, PENDING_ADMIN → PENDING.
 */
export function feedbackRowFact(
  row: {
    feedbackId: string;
    plantId: string;
    periodFromDay: number;
    periodToDay: number;
    outcome: FeedbackOutcome;
    faultAt: Date | null;
    appealed: boolean;
    adminDueAt: Date | null;
    resolvedAt: Date | null;
  },
  feedback: FeedbackTiming & { periodIndex: number },
  now: Date,
): FeedbackRowFact {
  const effective = effectiveOutcome(row, feedback, now);
  const state: FeedbackRowFact['state'] =
    effective.outcome === 'FAULT'
      ? 'FAULT'
      : effective.outcome === 'PENDING_REPLY' ||
          effective.outcome === 'PENDING_ADMIN'
        ? 'PENDING'
        : 'CLEAR';
  return {
    feedbackId: row.feedbackId,
    plantId: row.plantId,
    periodIndex: feedback.periodIndex,
    periodFromDay: row.periodFromDay,
    periodToDay: row.periodToDay,
    state,
    faultAt: state === 'FAULT' ? effective.faultAt : null,
    appealed: row.appealed,
    adminDueAt: row.adminDueAt,
    resolvedAt: row.resolvedAt,
  };
}

/**
 * Dòng còn chờ xử thế nào: BLOCK = chưa chia được (chia tiền) · FAULT = coi như lỗi vườn, F ở vô cùng (trần tranh
 * chấp, khối "nếu là lỗi") · NOT_FAULT = coi như không lỗi (số chính của màn xem trước, cửa lúc khách bấm).
 */
export type PendingAs = 'BLOCK' | 'FAULT' | 'NOT_FAULT';

export interface LaborFactsInput {
  durationDays: number;
  reportFrequencyDays: number;
  careStartedAt: Date;
  careDueAt: Date;
  // T thật, hoặc T giả định khi xem trước; null = chăm đủ gói.
  serviceEndAt: Date | null;
  // Đơn có luật giám sát (hasMonitoringRules) — chỉ đơn này có kỳ bỏ lỡ.
  monitored: boolean;
  plantIds: readonly string[];
  // care_report_misses.period_index của đơn (+ kỳ MISSED tại T giả định khi xem trước).
  missedPeriods: readonly number[];
  // Lúc T, cửa mở vì bỏ báo cáo (đã bấm: fault_missed_days khác null; xem trước: providerFaultStatus(T).eligible).
  missedDoorOpen: boolean;
  rows: readonly FeedbackRowFact[];
  pendingAs: PendingAs;
  // true = kỳ bỏ lỡ luôn gạch (đơn từ mốc `MISSED_REPORT_STRIKE_FROM`) · false = chỉ gạch khi qua cửa (đơn trước mốc).
  // Nơi đọc DB truyền `missesStrikeAlwaysFor(order.createdAt)`; bỏ trống = đơn mới (true). Test truyền cả hai.
  missesStrikeAlways?: boolean;
  now: Date;
}

export interface OrderGap extends DayRange {
  periodIndex: number;
}

export interface PlantGap extends DayRange {
  plantId: string;
  periodIndex: number;
  feedbackId: string;
  withinRight: boolean;
}

export interface LaborFactsResult {
  plantIds: readonly string[];
  orderGaps: OrderGap[];
  plantGaps: PlantGap[];
  // Lấy về (đã có T) qua cửa "vườn có lỗi" → phí lấy cây về khách, vườn +1 bỏ đơn.
  faultExit: boolean;
  // Lý do qua cửa (rỗng khi không qua cửa), thứ tự cố định: MISSED_REPORTS trước.
  reasons: ExitReason[];
  // Lúc lần lấy về THÀNH qua cửa (giá trị ghi vào service_orders.fault_exit_at): cửa mở vì bỏ báo cáo → T;
  // vì phản ánh → sớm nhất của max(T, F) trên các dòng lỗi còn quyền (khách bấm trước, vườn thành lỗi sau → F).
  // Không qua cửa, hoặc chỉ qua cửa nhờ dòng chờ coi như lỗi (pendingAs = 'FAULT') → null.
  faultExitMoment: Date | null;
  // Còn dòng chờ và pendingAs = 'BLOCK' → chưa chia tiền (409 CARE_FEEDBACK_PENDING).
  pending: boolean;
  // Có dòng chờ (bất kể pendingAs) — màn hình hiện "đang chờ phán" + khối "nếu là lỗi".
  hasPendingRows: boolean;
  // Hạn muộn nhất còn lấy cây về vì phản ánh (min(F + 48 giờ, hạn chăm)) tính tại `now`; hết / không có → null.
  // Nơi gọi tự bỏ (null) khi khách đã bấm lấy về.
  feedbackExitUntil: Date | null;
}

/**
 * Sự việc → ô không trả công + cờ qua cửa.
 *  - plantGaps = `feedbackGap` của mọi dòng FAULT (+ dòng PENDING khi pendingAs = 'FAULT', F coi như vô cùng);
 *  - faultExit = có T và (cửa mở vì bỏ báo cáo, hoặc có dòng lỗi còn quyền 48 giờ — kể cả T trước F);
 *  - orderGaps = khoảng ngày của từng kỳ bỏ lỡ, khi đơn có luật giám sát và (luôn gạch — đơn từ mốc 19/12, hoặc qua cửa).
 * Đơn mẫu (2 cây, gói 30/3, nhận 08:00 01/12), lấy về 09:00 08/12, cây A lỗi kỳ 2 lúc 20:00 06/12:
 *   → plantGaps [A 4..null còn quyền], orderGaps [], faultExit true, reasons [CARE_FEEDBACK_FAULT] → 3 + 8 ô ✓.
 */
export function laborFactsFrom(input: LaborFactsInput): LaborFactsResult {
  const T = input.serviceEndAt;
  const strikeAlways = input.missesStrikeAlways ?? true;
  const hasPendingRows = input.rows.some((row) => row.state === 'PENDING');
  const plantGaps: PlantGap[] = [];
  for (const row of input.rows) {
    const asFault =
      row.state === 'FAULT' ||
      (row.state === 'PENDING' && input.pendingAs === 'FAULT');
    if (!asFault) {
      continue;
    }
    const gap = feedbackGap({
      periodFromDay: row.periodFromDay,
      periodToDay: row.periodToDay,
      faultAt: row.state === 'FAULT' ? row.faultAt : null,
      appealed: row.appealed,
      adminDueAt: row.adminDueAt,
      resolvedAt: row.resolvedAt,
      careStartedAt: input.careStartedAt,
      careDueAt: input.careDueAt,
      durationDays: input.durationDays,
      serviceEndAt: T,
      now: input.now,
    });
    plantGaps.push({
      plantId: row.plantId,
      periodIndex: row.periodIndex,
      feedbackId: row.feedbackId,
      ...gap,
    });
  }
  const feedbackDoor = plantGaps.some((gap) => gap.withinRight);
  // Mốc thành lỗi của từng dòng còn quyền (chỉ dòng FAULT thật có F).
  const faultAtOf = new Map(
    input.rows
      .filter((row) => row.state === 'FAULT' && row.faultAt !== null)
      .map((row) => [`${row.feedbackId}:${row.plantId}`, row.faultAt!]),
  );
  const missedDoor = T !== null && input.missedDoorOpen;
  const faultExit = T !== null && (missedDoor || feedbackDoor);
  const reasons: ExitReason[] = [];
  if (faultExit && missedDoor) reasons.push('MISSED_REPORTS');
  if (faultExit && feedbackDoor) reasons.push('CARE_FEEDBACK_FAULT');
  let faultExitMoment: Date | null = null;
  if (T !== null && missedDoor) {
    faultExitMoment = T;
  } else if (T !== null) {
    for (const gap of plantGaps) {
      const faultAt = gap.withinRight
        ? faultAtOf.get(`${gap.feedbackId}:${gap.plantId}`)
        : undefined;
      if (!faultAt) continue;
      const moment = Math.max(T.getTime(), faultAt.getTime());
      if (faultExitMoment === null || moment < faultExitMoment.getTime()) {
        faultExitMoment = new Date(moment);
      }
    }
  }

  const orderGaps: OrderGap[] = [];
  if (input.monitored && (strikeAlways || faultExit)) {
    for (const periodIndex of [...new Set(input.missedPeriods)].sort(
      (a, b) => a - b,
    )) {
      const range = periodDayRange(
        input.durationDays,
        input.reportFrequencyDays,
        periodIndex,
      );
      if (range) {
        orderGaps.push({ periodIndex, ...range });
      }
    }
  }

  // Hạn quyền lấy về vì phản ánh, tại `now`: dòng FAULT có now ≤ F + 48 giờ và now < hạn chăm.
  let feedbackExitUntil: Date | null = null;
  const nowMs = input.now.getTime();
  const dueMs = input.careDueAt.getTime();
  if (nowMs < dueMs) {
    for (const row of input.rows) {
      if (row.state !== 'FAULT' || row.faultAt === null) continue;
      const rightEnd = row.faultAt.getTime() + FEEDBACK_EXIT_RIGHT_MS;
      if (nowMs > rightEnd) continue;
      const until = Math.min(rightEnd, dueMs);
      if (feedbackExitUntil === null || until > feedbackExitUntil.getTime()) {
        feedbackExitUntil = new Date(until);
      }
    }
  }

  return {
    plantIds: input.plantIds,
    orderGaps,
    plantGaps,
    faultExit,
    reasons,
    faultExitMoment,
    pending: hasPendingRows && input.pendingAs === 'BLOCK',
    hasPendingRows,
    feedbackExitUntil,
  };
}
