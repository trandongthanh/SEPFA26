// Tiến độ báo cáo chăm sóc của đơn — hàm thuần, tính lúc đọc, không lưu DB.
// Chỉ cần số báo cáo đã gửi (đếm bảng care_reports). Kỳ tính chung với lúc nộp
// (`care-reports/care-period.ts`) để kỳ cuối ngắn hơn tần suất vẫn được tính.
import {
  computeCarePeriod,
  countEndedPeriods,
  countTotalPeriods,
} from '../care-reports/care-period';
import { reportPeriodStates, vnDayStart } from '../care-reports/report-windows';

export interface CareReportSchedule {
  /** Hạn kỳ báo cáo kế tiếp; null khi đơn không còn IN_CARE hoặc đã nộp đủ kỳ. */
  nextReportDueAt: Date | null;
  /** Đơn cũ: IN_CARE mà số báo cáo đã gửi ít hơn số kỳ đã kết thúc. Đơn có gói chi tiết: đã bỏ lỡ ≥ 1 kỳ. */
  isReportOverdue: boolean;
  submittedCount: number;
  /** Số kỳ đã kết thúc tính tới min(bây giờ, care_due_at), đã cắt theo service_end_at nếu lấy sớm. */
  expectedCount: number;
  /**
   * Tổng số kỳ của gói (kỳ cuối có thể ngắn; lấy sớm thì chỉ còn kỳ kết thúc trước lúc bấm, nhưng không nhỏ hơn
   * số báo cáo đã nộp) — FE hiện "kỳ 2/5".
   */
  totalPeriods: number;
  /**
   * (Mốc 3) Đơn có bản chụp gói: số kỳ đã bỏ lỡ (cửa sổ ±1 ngày đã đóng mà chưa nộp, đã khoá).
   * Đơn cũ (luật nộp bù) = null.
   */
  missedCount: number | null;
  /**
   * (Sửa 07/12) Hết hạn chăm mà kỳ báo cáo cuối còn mở, vườn chưa nộp → vườn chưa bắt đầu trả cây được
   * (POST return/start → 409 FINAL_REPORT_REQUIRED). FE hiện "Vườn cần nộp báo cáo cuối trước khi trả cây".
   * Đơn cũ luôn false.
   */
  finalReportRequired: boolean;
}

export function computeCareReportSchedule(input: {
  status: string;
  careStartedAt: Date | null;
  careDueAt: Date | null;
  reportFrequencyDays: number;
  submittedCount: number;
  now?: Date;
  // Khách lấy cây về sớm: chỉ còn các kỳ kết thúc trước/đúng mốc này (xem care-period.ts).
  serviceEndAt?: Date | null;
}): CareReportSchedule | null {
  const {
    status,
    careStartedAt,
    careDueAt,
    reportFrequencyDays,
    submittedCount,
  } = input;
  if (!careStartedAt || !careDueAt || reportFrequencyDays <= 0) {
    return null;
  }
  const window = {
    careStartedAt,
    careDueAt,
    reportFrequencyDays,
    serviceEndAt: input.serviceEndAt ?? null,
  };
  const now = input.now ?? new Date();
  const expectedCount = countEndedPeriods(window, now);
  const inCare = status === 'IN_CARE';
  const next = computeCarePeriod(window, submittedCount + 1);
  return {
    nextReportDueAt: inCare && next ? next.end : null,
    isReportOverdue: inCare && submittedCount < expectedCount,
    submittedCount,
    expectedCount,
    // Lấy sớm cắt bớt kỳ: vườn có thể đã nộp kỳ đang dở trước lúc khách bấm (nộp kỳ 2 ngày 09/12, bấm 10/12 →
    // chỉ còn 1 kỳ) → không cho tổng nhỏ hơn số đã nộp, tránh FE hiện "2/1".
    totalPeriods: Math.max(countTotalPeriods(window), submittedCount),
    missedCount: null,
    finalReportRequired: false,
  };
}

/**
 * (Mốc 3, sửa 07/12) Tiến độ báo cáo của đơn có bản chụp gói — đếm từ reportPeriodStates (hàm chung với lịch đơn,
 * bộ quét bỏ lỡ, chặn trả cây) nên luôn khớp với bảng care_report_misses.
 * - missedCount = số kỳ MISSED; expectedCount = SUBMITTED + MISSED; totalPeriods = số kỳ không CANCELLED.
 * - Kỳ quá cửa sổ là bỏ lỡ (khoá, không nộp bù). isReportOverdue = đã bỏ lỡ ≥ 1 kỳ (anh chốt 07/12: Mobile chỉ đọc cờ này
 *   để tô đỏ "Trễ hạn kỳ"; kỳ bỏ lỡ không xoá được nên cờ giữ tới hết đơn).
 * Vd nhận cây 01/12, 7 ngày/lần, hôm nay 16/12, đã nộp kỳ 1: hạn kế tiếp = hết 22/12 (kỳ 3), bỏ lỡ 1 (kỳ 2).
 * Lấy sớm 07/12 khi kỳ 1 đang mở, trả cây xong không nộp → 0/0 (kỳ 1 CANCELLED), không phải "0/1".
 */
export function computeWindowReportSchedule(input: {
  status: string;
  careStartedAt: Date | null;
  careDueAt: Date | null;
  serviceEndAt: Date | null;
  durationDays: number;
  reportFrequencyDays: number;
  submittedPeriods: number[];
  now?: Date;
}): CareReportSchedule | null {
  const { careStartedAt } = input;
  if (!careStartedAt || input.reportFrequencyDays <= 0) {
    return null;
  }
  const now = input.now ?? new Date();
  const periods = reportPeriodStates({
    durationDays: input.durationDays,
    reportFrequencyDays: input.reportFrequencyDays,
    careStartedAt,
    serviceEndAt: input.serviceEndAt,
    orderStatus: input.status,
    submittedPeriods: input.submittedPeriods,
    now,
  });
  const count = (state: string) =>
    periods.filter((p) => p.state === state).length;
  const submittedCount = count('SUBMITTED');
  const missedCount = count('MISSED');
  const next = periods.find(
    (p) => p.state === 'OPEN' || p.state === 'UPCOMING',
  );
  return {
    nextReportDueAt: next ? vnDayStart(careStartedAt, next.closeDay + 1) : null,
    isReportOverdue: missedCount > 0,
    submittedCount,
    expectedCount: submittedCount + missedCount,
    totalPeriods: periods.length - count('CANCELLED'),
    missedCount,
    // Cùng điều kiện với finalReportPending (report-misses.ts) — chặn trả cây.
    finalReportRequired:
      input.status === 'IN_CARE' &&
      input.serviceEndAt === null &&
      input.careDueAt !== null &&
      now >= input.careDueAt &&
      periods.some((p) => p.state === 'OPEN'),
  };
}
