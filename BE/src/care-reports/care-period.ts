// Kỳ báo cáo chăm sóc — hàm thuần, server tự tính (client không gửi kỳ).
// Kỳ n: start = care_started_at + (n−1)·tần suất; end = min(start + tần suất, care_due_at).
// Kỳ cuối được phép ngắn hơn tần suất (vd gói 30 ngày, 7 ngày/lần → kỳ 5 dài 2 ngày).
// Khách lấy cây về sớm (service_end_at): chỉ còn các kỳ KẾT THÚC trước/đúng lúc bấm, kỳ đang dở bỏ.
// Vd bắt đầu 08:00 01/12, 7 ngày/lần, bấm 14:00 10/12 → chỉ còn kỳ 1 (01/12–08/12), kỳ 2 (08/12–15/12) bỏ.

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CareWindow {
  careStartedAt: Date;
  careDueAt: Date;
  reportFrequencyDays: number;
  // Lúc khách bấm lấy cây về sớm; null / bỏ trống = đơn chăm đủ hạn.
  serviceEndAt?: Date | null;
}

export interface CarePeriod {
  index: number;
  start: Date;
  end: Date;
}

/**
 * Tổng số kỳ của gói (kỳ cuối có thể ngắn). Mốc sai (hạn ≤ bắt đầu, tần suất ≤ 0) → 0.
 * Có service_end_at → chỉ đếm kỳ có end ≤ service_end_at (có thể ra 0 nếu bấm ngay trong kỳ 1).
 */
export function countTotalPeriods(window: CareWindow): number {
  const span = window.careDueAt.getTime() - window.careStartedAt.getTime();
  const periodMs = window.reportFrequencyDays * DAY_MS;
  if (span <= 0 || periodMs <= 0) {
    return 0;
  }
  const full = Math.ceil(span / periodMs);
  if (!window.serviceEndAt) {
    return full;
  }
  return Math.min(full, endedBy(window, window.serviceEndAt, full));
}

/** Kỳ thứ `index` (bắt đầu từ 1). Index ngoài [1, tổng số kỳ] → null. */
export function computeCarePeriod(
  window: CareWindow,
  index: number,
): CarePeriod | null {
  if (
    !Number.isInteger(index) ||
    index < 1 ||
    index > countTotalPeriods(window)
  ) {
    return null;
  }
  const periodMs = window.reportFrequencyDays * DAY_MS;
  const start = window.careStartedAt.getTime() + (index - 1) * periodMs;
  const end = Math.min(start + periodMs, window.careDueAt.getTime());
  return { index, start: new Date(start), end: new Date(end) };
}

/** Số kỳ đã kết thúc tính tới `now` (kỳ có end ≤ now), tối đa bằng tổng số kỳ (đã cắt theo service_end_at). */
export function countEndedPeriods(window: CareWindow, now: Date): number {
  const total = countTotalPeriods(window);
  if (total === 0) {
    return 0;
  }
  return Math.min(total, endedBy(window, now, total));
}

// Số kỳ có end ≤ `at` (kỳ cuối ngắn kết thúc đúng care_due_at), chặn trong [0, max].
function endedBy(window: CareWindow, at: Date, max: number): number {
  if (at.getTime() >= window.careDueAt.getTime()) {
    return max;
  }
  const periodMs = window.reportFrequencyDays * DAY_MS;
  const elapsed = at.getTime() - window.careStartedAt.getTime();
  return Math.max(0, Math.min(max, Math.floor(elapsed / periodMs)));
}
