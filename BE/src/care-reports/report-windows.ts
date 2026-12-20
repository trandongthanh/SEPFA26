// Cửa sổ nộp báo cáo kỳ theo NGÀY giờ VN (mốc 3, anh chốt 07/12) — hàm thuần.
// Chỉ áp cho đơn có bản chụp gói (service_orders.package_snapshot); đơn cũ giữ luật cũ ở care-period.ts.
// Ngày 1 = ngày (giờ VN) nhận cây; nhận từ 12:00 trở đi → ngày 1 là hôm sau (làm tròn tới nửa đêm gần nhất,
// anh chốt 07/12: ngày 1 luôn ≥ 12 giờ, ngày chăm lệch 24 giờ thật tối đa nửa ngày). Ngày báo cáo kỳ n = min(n × tần suất, số ngày gói).
// Cửa sổ = ngày báo cáo ±1; ngày thuộc 2 cửa sổ → thuộc KỲ TRƯỚC; không vượt ngày cuối gói.
// Tần suất 1–2 ngày → chỉ đúng ngày báo cáo (±1 sẽ chồng lên nhau).
// Vd gói 30 ngày, 7 ngày/lần: kỳ 1 ngày 6–8, kỳ 2 13–15, kỳ 3 20–22, kỳ 4 27–29, kỳ 5 chỉ ngày 30.
import { reportDays, type CareEnvironment } from '../providers/care-plan';

const VN_TZ = 'Asia/Ho_Chi_Minh';
const DAY_MS = 24 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000; // VN không đổi giờ theo mùa

/** Ngày theo giờ VN dạng "YYYY-MM-DD" (không phụ thuộc múi giờ máy chủ). */
export function vnDateKey(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: VN_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

function keyToUtcMs(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** "YYYY-MM-DD" cộng `days` ngày. */
export function addDaysToKey(key: string, days: number): string {
  return new Date(keyToUtcMs(key) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Ngày VN "YYYY-MM-DD" của ngày chăm 1: nhận cây trước 12:00 giờ VN → chính ngày đó; từ 12:00 → hôm sau.
 * Vd nhận 11:59 01/12 → 2026-12-01; 12:00 hoặc 23:30 01/12 → 2026-12-02.
 */
export function careDay1Key(careStartedAt: Date): string {
  const key = vnDateKey(careStartedAt);
  const sinceMidnight = (careStartedAt.getTime() + VN_OFFSET_MS) % DAY_MS;
  return sinceMidnight >= DAY_MS / 2 ? addDaysToKey(key, 1) : key;
}

/** Ngày chăm thứ mấy của thời điểm `at` (ngày 1 xem careDay1Key); có thể ≤ 0 (chiều/tối hôm nhận cây) hoặc > số ngày gói. */
export function careDayOf(careStartedAt: Date, at: Date): number {
  return (
    Math.round(
      (keyToUtcMs(vnDateKey(at)) - keyToUtcMs(careDay1Key(careStartedAt))) /
        DAY_MS,
    ) + 1
  );
}

/** 00:00 giờ VN của ngày chăm `day`. Vd nhận cây 09:00 01/12, ngày 9 → 00:00 09/12 VN = 17:00Z 08/12. */
export function vnDayStart(careStartedAt: Date, day: number): Date {
  const startKey = careDay1Key(careStartedAt);
  return new Date(keyToUtcMs(startKey) + (day - 1) * DAY_MS - VN_OFFSET_MS);
}

export interface ReportWindow {
  periodIndex: number;
  reportDay: number;
  openDay: number;
  closeDay: number;
}

/**
 * Các cửa sổ nộp của gói. `serviceEndDay` (khách lấy cây về sớm, ngày chăm của service_end_at):
 * bỏ kỳ có ngày báo cáo sau ngày đó.
 */
export function reportWindows(
  durationDays: number,
  reportFrequencyDays: number,
  serviceEndDay: number | null = null,
): ReportWindow[] {
  const windows: ReportWindow[] = [];
  const days = reportDays(durationDays, reportFrequencyDays);
  let prevClose = 0;
  days.forEach((day, i) => {
    const exact = reportFrequencyDays <= 2;
    const openDay = exact ? day : Math.max(day - 1, prevClose + 1);
    // Không lấn sang ngày báo cáo của kỳ sau: gói 15/7 → kỳ 2 nộp 13–14, ngày 15 dành cho kỳ 3
    // (không chặn thì kỳ 3 mở 16 > đóng 15 = không bao giờ nộp được).
    const nextDay = days[i + 1] ?? Infinity;
    const closeDay = exact
      ? day
      : Math.min(day + 1, durationDays, Math.max(day, nextDay - 1));
    prevClose = closeDay;
    if (serviceEndDay !== null && day > serviceEndDay) {
      return;
    }
    windows.push({ periodIndex: i + 1, reportDay: day, openDay, closeDay });
  });
  return windows;
}

/**
 * Khoảng ngày chăm của kỳ thứ `periodIndex`: từ sau ngày báo cáo kỳ trước tới ngày báo cáo kỳ này (hai đầu
 * đều tính; kỳ 1 tính từ ngày 1). MỘT hàm chung cho "độ dài kỳ bỏ lỡ" (provider-fault.ts) và "kỳ bị khách
 * phản ánh" (care_report_feedback_plants.period_from_day / period_to_day).
 * Vd gói 30/3: kỳ 1 = 1–3, kỳ 2 = 4–6, kỳ 10 = 28–30. Gói 30/7: kỳ 5 = 29–30. Kỳ không có → null.
 */
export function periodDayRange(
  durationDays: number,
  reportFrequencyDays: number,
  periodIndex: number,
): { fromDay: number; toDay: number } | null {
  const days = reportDays(durationDays, reportFrequencyDays);
  if (!Number.isInteger(periodIndex) || periodIndex < 1) {
    return null;
  }
  const toDay = days[periodIndex - 1];
  if (toDay === undefined) {
    return null;
  }
  return { fromDay: (days[periodIndex - 2] ?? 0) + 1, toDay };
}

export type ReportPeriodState =
  'SUBMITTED' | 'MISSED' | 'CANCELLED' | 'OPEN' | 'UPCOMING';
// EARLY_RETURN: khách lấy cây về sớm — FE hiện "Chưa nộp – không tính do khách lấy sớm".
// ORDER_ENDED: đơn đã rời "đang chăm" (vd Admin chốt khách bỏ cây) khi cửa sổ chưa đóng.
export type ReportCancelReason = 'EARLY_RETURN' | 'ORDER_ENDED';

export interface ReportPeriodView extends ReportWindow {
  state: ReportPeriodState;
  cancelReason: ReportCancelReason | null;
}

/**
 * Trạng thái từng kỳ báo cáo của đơn có bản chụp gói — MỘT hàm dùng chung cho lịch đơn, tiến độ báo cáo,
 * bộ quét bỏ lỡ và chặn trả cây (anh chốt 07/12). Thứ tự xét:
 *  1. đã nộp → SUBMITTED;
 *  2. lấy sớm mà ngày báo cáo sau ngày lấy sớm → CANCELLED (EARLY_RETURN);
 *  3. cửa sổ đã đóng: kỳ bắt buộc (không lấy sớm, hoặc đóng TRƯỚC ngày lấy sớm) → MISSED, ngược lại CANCELLED;
 *  4. đơn không còn IN_CARE (cửa sổ chưa đóng) → CANCELLED (EARLY_RETURN nếu có lấy sớm, ngược lại ORDER_ENDED);
 *  5. trong cửa sổ → OPEN; còn lại → UPCOMING.
 * Vd gói 30/7, nhận 09:00 01/12, kỳ 1 = 06–08/12: lấy sớm 07/12 còn IN_CARE → OPEN; vườn đã đi trả → CANCELLED;
 * lấy sớm 09/12 mà chưa nộp → MISSED. Chưa nhận cây → tất cả UPCOMING.
 */
export function reportPeriodStates(input: {
  durationDays: number;
  reportFrequencyDays: number;
  careStartedAt: Date | null;
  serviceEndAt: Date | null;
  orderStatus: string;
  submittedPeriods: Iterable<number>;
  now: Date;
}): ReportPeriodView[] {
  const windows = reportWindows(input.durationDays, input.reportFrequencyDays);
  const { careStartedAt } = input;
  if (!careStartedAt) {
    return windows.map((w) => ({
      ...w,
      state: 'UPCOMING',
      cancelReason: null,
    }));
  }
  const submitted = new Set(input.submittedPeriods);
  const today = careDayOf(careStartedAt, input.now);
  // So !== null: lấy sớm ngay tối hôm nhận cây là ngày 0, vẫn hợp lệ.
  const serviceEndDay =
    input.serviceEndAt !== null
      ? careDayOf(careStartedAt, input.serviceEndAt)
      : null;
  const earlyReturn = serviceEndDay !== null;
  const inCare = input.orderStatus === 'IN_CARE';
  return windows.map((w): ReportPeriodView => {
    const view = (
      state: ReportPeriodState,
      cancelReason: ReportCancelReason | null = null,
    ) => ({ ...w, state, cancelReason });
    if (submitted.has(w.periodIndex)) {
      return view('SUBMITTED');
    }
    if (serviceEndDay !== null && w.reportDay > serviceEndDay) {
      return view('CANCELLED', 'EARLY_RETURN');
    }
    if (today > w.closeDay) {
      const required = serviceEndDay === null || w.closeDay < serviceEndDay;
      return required ? view('MISSED') : view('CANCELLED', 'EARLY_RETURN');
    }
    if (!inCare) {
      return view('CANCELLED', earlyReturn ? 'EARLY_RETURN' : 'ORDER_ENDED');
    }
    return today >= w.openDay ? view('OPEN') : view('UPCOMING');
  });
}

/** Cửa sổ chứa ngày `day`; không có → null. */
export function windowOfDay(
  windows: ReportWindow[],
  day: number,
): ReportWindow | null {
  return windows.find((w) => w.openDay <= day && day <= w.closeDay) ?? null;
}

export type EnvironmentLevel = 'LOW' | 'IN_RANGE' | 'HIGH';

export interface EnvironmentCheck {
  temperature: EnvironmentLevel;
  humidity: EnvironmentLevel;
  light: EnvironmentLevel;
  outOfRange: boolean;
}

/** So số đo báo cáo với khoảng môi trường gói cam kết (hai đầu đều tính là trong khoảng). */
export function checkEnvironment(
  measured: {
    airTemperature: number;
    airHumidity: number;
    lightIntensity: number;
  },
  env: CareEnvironment,
): EnvironmentCheck {
  const level = (value: number, min: number, max: number): EnvironmentLevel =>
    value < min ? 'LOW' : value > max ? 'HIGH' : 'IN_RANGE';
  const temperature = level(
    Number(measured.airTemperature),
    env.tempMinC,
    env.tempMaxC,
  );
  const humidity = level(
    Number(measured.airHumidity),
    env.humidityMinPct,
    env.humidityMaxPct,
  );
  const light = level(
    Number(measured.lightIntensity),
    env.lightMinLux,
    env.lightMaxLux,
  );
  return {
    temperature,
    humidity,
    light,
    outOfRange: [temperature, humidity, light].some((l) => l !== 'IN_RANGE'),
  };
}
