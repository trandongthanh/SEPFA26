// Tiến độ báo cáo chăm sóc của đơn — hàm thuần, tính lúc đọc, không lưu DB.
// Chỉ cần số báo cáo đã gửi (đếm bảng care_reports). Kỳ tính chung với lúc nộp
// (`care-reports/care-period.ts`) để kỳ cuối ngắn hơn tần suất vẫn được tính.
import {
  computeCarePeriod,
  countEndedPeriods,
  countTotalPeriods,
} from '../care-reports/care-period';
import {
  careDayOf,
  reportWindows,
  vnDayStart,
} from '../care-reports/report-windows';

export interface CareReportSchedule {
  /** Hạn kỳ báo cáo kế tiếp; null khi đơn không còn IN_CARE hoặc đã nộp đủ kỳ. */
  nextReportDueAt: Date | null;
  /** Đơn IN_CARE mà số báo cáo đã gửi ít hơn số kỳ đã kết thúc. */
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
  };
}

/**
 * (Mốc 3) Tiến độ báo cáo của đơn có bản chụp gói — theo cửa sổ nộp ±1 ngày giờ VN (report-windows.ts).
 * Kỳ quá cửa sổ là bỏ lỡ (khoá) chứ không "quá hạn nộp bù" → isReportOverdue luôn false, xem missedCount.
 * Vd nhận cây 01/12, 7 ngày/lần, hôm nay 16/12, đã nộp kỳ 1: hạn kế tiếp = hết 22/12 (kỳ 3), bỏ lỡ 1 (kỳ 2).
 */
export function computeWindowReportSchedule(input: {
  status: string;
  careStartedAt: Date | null;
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
  const today = careDayOf(careStartedAt, now);
  const submitted = new Set(input.submittedPeriods);
  const windows = reportWindows(
    input.durationDays,
    input.reportFrequencyDays,
    input.serviceEndAt ? careDayOf(careStartedAt, input.serviceEndAt) : null,
  );
  const closed = windows.filter((w) => today > w.closeDay);
  const next = windows.find(
    (w) => today <= w.closeDay && !submitted.has(w.periodIndex),
  );
  return {
    nextReportDueAt:
      input.status === 'IN_CARE' && next
        ? vnDayStart(careStartedAt, next.closeDay + 1)
        : null,
    isReportOverdue: false,
    submittedCount: submitted.size,
    expectedCount: closed.length,
    totalPeriods: Math.max(windows.length, submitted.size),
    missedCount: closed.filter((w) => !submitted.has(w.periodIndex)).length,
  };
}
