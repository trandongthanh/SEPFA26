// Tiến độ báo cáo chăm sóc của đơn — hàm thuần, tính lúc đọc, không lưu DB.
// Chỉ cần số báo cáo đã gửi (đếm bảng care_reports). Kỳ tính chung với lúc nộp
// (`care-reports/care-period.ts`) để kỳ cuối ngắn hơn tần suất vẫn được tính.
import {
  computeCarePeriod,
  countEndedPeriods,
  countTotalPeriods,
} from '../care-reports/care-period';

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
  };
}
