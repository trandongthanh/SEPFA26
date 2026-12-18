// Khách chấm dứt do vườn vi phạm (bỏ báo cáo kỳ) — luật thuần, không đọc DB (anh chốt 17/12/2026).
// Mốc: các kỳ bỏ lỡ LIÊN TIẾP cộng độ dài ≥ 6 ngày; vườn nộp 1 kỳ (kể cả kỳ đang mở) thì đếm lại từ đầu.
// Độ dài kỳ = ngày báo cáo của kỳ − ngày báo cáo kỳ trước (kỳ 1: tính từ ngày 0) — cùng số ngày dùng để trừ tiền.
// Kỳ nào bỏ lỡ do `reportPeriodStates` quyết (một hàm chung với lịch đơn, bộ quét bỏ lỡ, chặn trả cây), nên nút
// mở đúng lúc cửa sổ kỳ đóng (00:00 hôm sau ngày đóng, giờ VN).
import {
  periodDayRange,
  reportPeriodStates,
} from '../care-reports/report-windows';

export const PROVIDER_FAULT_MIN_MISSED_DAYS = 6;

export interface ProviderFaultInput {
  durationDays: number;
  reportFrequencyDays: number;
  careStartedAt: Date;
  now: Date;
  // Kỳ vườn ĐÃ NỘP (chỉ bảng care_reports — không gộp care_report_misses, không thì kỳ bỏ lỡ thành "đã nộp").
  submittedPeriods: Iterable<number>;
}

export interface ProviderFaultStatus {
  // Đủ mốc để khách bấm chấm dứt.
  eligible: boolean;
  // Số ngày của chuỗi kỳ bỏ lỡ liên tiếp gần nhất (vườn nộp 1 kỳ → 0).
  missedRunDays: number;
  // Tổng số ngày MỌI kỳ bỏ lỡ tới `now` — số ngày bị trừ khỏi tiền công lúc chia tiền.
  missedDaysTotal: number;
}

/**
 * Đơn mẫu gói 30 ngày / 3 ngày, nhận 08:00 01/12 (cửa sổ kỳ 1 ngày 2–4, kỳ 2 ngày 5–7, kỳ 3 ngày 8–10):
 *   không nộp gì, 23:59 07/12        → run 3 (chỉ kỳ 1 đã đóng)     → chưa đủ
 *   không nộp gì, 00:00 08/12        → run 6, tổng 6                → đủ
 *   bỏ kỳ 1 + 2, 08:00 08/12 nộp kỳ 3 → run 0, tổng 6               → chưa đủ
 *   bỏ 1, nộp 2, bỏ 3 + 4 (00:00 14/12) → run 6, tổng 9              → đủ, trừ 9 ngày
 * Gói 30/7: bỏ kỳ 1 (7 ngày) → đủ ngay 00:00 ngày 9. Gói 7/1: phải bỏ 6 kỳ liên tiếp.
 */
export function providerFaultStatus(
  input: ProviderFaultInput,
): ProviderFaultStatus {
  const periods = reportPeriodStates({
    durationDays: input.durationDays,
    reportFrequencyDays: input.reportFrequencyDays,
    careStartedAt: input.careStartedAt,
    serviceEndAt: null,
    orderStatus: 'IN_CARE',
    submittedPeriods: input.submittedPeriods,
    now: input.now,
  });
  let missedRunDays = 0;
  let missedDaysTotal = 0;
  for (const period of periods) {
    // Cùng hàm khoảng ngày với kỳ bị khách phản ánh (report-windows.ts periodDayRange).
    const range = periodDayRange(
      input.durationDays,
      input.reportFrequencyDays,
      period.periodIndex,
    )!;
    const length = range.toDay - range.fromDay + 1;
    if (period.state === 'SUBMITTED') {
      missedRunDays = 0;
    } else if (period.state === 'MISSED') {
      missedRunDays += length;
      missedDaysTotal += length;
    }
  }
  return {
    eligible: missedRunDays >= PROVIDER_FAULT_MIN_MISSED_DAYS,
    missedRunDays,
    missedDaysTotal,
  };
}
