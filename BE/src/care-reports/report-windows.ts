// Cửa sổ nộp báo cáo kỳ theo NGÀY giờ VN (mốc 3, anh chốt 07/12) — hàm thuần.
// Chỉ áp cho đơn có bản chụp gói (service_orders.package_snapshot); đơn cũ giữ luật cũ ở care-period.ts.
// Ngày 1 = ngày (giờ VN) nhận cây. Ngày báo cáo kỳ n = min(n × tần suất, số ngày gói).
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

/** Ngày chăm thứ mấy của thời điểm `at` (ngày 1 = ngày VN của careStartedAt); có thể ≤ 0 hoặc > số ngày gói. */
export function careDayOf(careStartedAt: Date, at: Date): number {
  return (
    Math.round(
      (keyToUtcMs(vnDateKey(at)) - keyToUtcMs(vnDateKey(careStartedAt))) /
        DAY_MS,
    ) + 1
  );
}

/** 00:00 giờ VN của ngày chăm `day`. Vd nhận cây 22:00 01/12, ngày 9 → 00:00 09/12 VN = 17:00Z 08/12. */
export function vnDayStart(careStartedAt: Date, day: number): Date {
  const startKey = vnDateKey(careStartedAt);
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
  let prevClose = 0;
  reportDays(durationDays, reportFrequencyDays).forEach((day, i) => {
    const exact = reportFrequencyDays <= 2;
    const openDay = exact ? day : Math.max(day - 1, prevClose + 1);
    const closeDay = exact ? day : Math.min(day + 1, durationDays);
    prevClose = closeDay;
    if (serviceEndDay !== null && day > serviceEndDay) {
      return;
    }
    windows.push({ periodIndex: i + 1, reportDay: day, openDay, closeDay });
  });
  return windows;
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
