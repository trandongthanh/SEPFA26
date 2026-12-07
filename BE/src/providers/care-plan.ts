// Lộ trình chăm của gói (mentor 07/12: khách phải biết mỗi ngày vườn làm gì với cây) — hàm thuần.
// Vườn khai lịch LẶP (mỗi N ngày từ ngày X, hoặc chỉ 1 lần); BE trải ra từng ngày cho Web/Mobile chỉ việc hiện.
// Vd gói 30 ngày, báo cáo 7 ngày/lần, "Tưới mỗi 2 ngày từ ngày 1" + "Thay giá thể 1 lần ngày 1":
//   ngày 1 = tưới + thay giá thể; ngày 3, 5, ..., 29 = tưới; ngày báo cáo = 7, 14, 21, 28, 30.

// Nhóm việc cố định (FE gắn icon theo nhóm): Tưới, Bón phân, Phun thuốc, Kiểm tra, Thay giá thể, Cắt tỉa, Khác.
export const CARE_TASK_CATEGORIES = [
  'WATERING',
  'FERTILIZING',
  'SPRAYING',
  'INSPECTION',
  'REPOTTING',
  'PRUNING',
  'OTHER',
] as const;
export type CareTaskCategory = (typeof CARE_TASK_CATEGORIES)[number];

// 7 số đo sinh trưởng TUỲ CHỌN của báo cáo kỳ (tên field trong DTO báo cáo) — gói chọn 0–7 cái cam kết đo.
// 6 chỉ số nền (ẩm giá thể, lá, rễ, thân, sâu bệnh, tổng thể) vốn bắt buộc ở mọi báo cáo nên không nằm đây.
export const COMMITTED_METRICS = [
  'leafLengthCm',
  'leafCount',
  'newRootLengthCm',
  'newShootCount',
  'flowerSpikeCount',
  'budCount',
  'flowerCount',
] as const;
export type CommittedMetric = (typeof COMMITTED_METRICS)[number];

// Gói tối đa 1 năm: lịch chăm trải từng ngày lúc đọc (07/12: gói 1.000.000 ngày tốn ~509 MB RAM).
export const PACKAGE_DURATION_MAX_DAYS = 365;
export const CARE_SCHEDULE_MAX_TASKS = 15;
export const CARE_TASK_DETAIL_MAX = 300;
export const CARE_LIST_MAX_ITEMS = 10;
export const CARE_LIST_ITEM_MAX = 150;
export const SUITABLE_SPECIES_CODES_MAX = 40;
export const CUSTOM_SPECIES_MAX = 10;
export const CUSTOM_SPECIES_NAME_MAX = 100;

// Câu in kèm lịch (và hợp đồng ở mốc sau): lịch là kế hoạch, không phải nhật ký đã làm.
export const CARE_CALENDAR_NOTE =
  'Lộ trình dự kiến: nhà vườn được dời mỗi việc ±1 ngày theo thời tiết hoặc tình trạng cây; lệch nhiều hơn phải ghi trong báo cáo kỳ kế tiếp.';

export interface CareTask {
  category: CareTaskCategory;
  // Lặp mỗi N ngày; null = chỉ làm 1 lần vào startDay.
  everyDays: number | null;
  startDay: number;
  detail: string;
}

export interface CareEnvironment {
  tempMinC: number;
  tempMaxC: number;
  humidityMinPct: number;
  humidityMaxPct: number;
  lightMinLux: number;
  lightMaxLux: number;
}

// code = mã trong bảng orchid_species; null = vườn tự nhập tên (danh mục chưa có).
export interface SuitableSpecies {
  code: string | null;
  name: string;
}

export interface CarePlanCheckInput {
  durationDays: number;
  reportFrequencyDays: number;
  careSchedule: CareTask[];
  careEnvironment: CareEnvironment;
}

/**
 * Luật chéo giữa các trường (DTO đã chặn kiểu/khoảng từng trường). Trả mã lỗi đầu tiên hoặc null.
 * - startDay > số ngày gói → CARE_TASK_DAY_OUT_OF_RANGE (việc không bao giờ diễn ra).
 * - everyDays > số ngày gói → CARE_TASK_INTERVAL_OUT_OF_RANGE (lặp mà chỉ làm được 1 lần → phải chọn "chỉ 1 lần").
 * - min ≥ max ở bất kỳ cặp môi trường nào → CARE_ENVIRONMENT_RANGE_INVALID.
 * - Tần suất báo cáo > số ngày gói (vd gói 7 ngày, 30 ngày/lần) → REPORT_FREQUENCY_OUT_OF_RANGE.
 */
export function checkCarePlan(input: CarePlanCheckInput): string | null {
  const { durationDays, careSchedule, careEnvironment: env } = input;
  if (input.reportFrequencyDays > durationDays) {
    return 'REPORT_FREQUENCY_OUT_OF_RANGE';
  }
  for (const task of careSchedule) {
    if (task.startDay > durationDays) {
      return 'CARE_TASK_DAY_OUT_OF_RANGE';
    }
    if (task.everyDays !== null && task.everyDays > durationDays) {
      return 'CARE_TASK_INTERVAL_OUT_OF_RANGE';
    }
  }
  if (
    env.tempMinC >= env.tempMaxC ||
    env.humidityMinPct >= env.humidityMaxPct ||
    env.lightMinLux >= env.lightMaxLux
  ) {
    return 'CARE_ENVIRONMENT_RANGE_INVALID';
  }
  return null;
}

/** Ngày báo cáo kỳ n = min(n × tần suất, số ngày gói) → kỳ cuối luôn rơi vào ngày cuối gói. */
export function reportDays(
  durationDays: number,
  reportFrequencyDays: number,
): number[] {
  if (durationDays < 1 || reportFrequencyDays < 1) {
    return [];
  }
  const days: number[] = [];
  for (
    let day = reportFrequencyDays;
    day < durationDays;
    day += reportFrequencyDays
  ) {
    days.push(day);
  }
  days.push(durationDays);
  return days;
}

export interface CareCalendarDay {
  day: number;
  isReportDay: boolean;
  tasks: Array<{ category: CareTaskCategory; detail: string }>;
}

export interface CareCalendar {
  // false = gói cũ chưa khai lộ trình (cột null) → FE hiện "Vườn chưa khai lộ trình".
  configured: boolean;
  durationDays: number;
  reportFrequencyDays: number;
  note: string;
  // Thưa: chỉ ngày có việc hoặc là ngày báo cáo, tăng dần theo `day`.
  days: CareCalendarDay[];
}

/** Trải lịch lặp ra từng ngày (ngày 1..số ngày gói). Việc trong ngày giữ đúng thứ tự vườn khai. */
export function expandCareCalendar(pkg: {
  durationDays: number;
  reportFrequencyDays: number;
  careSchedule: CareTask[] | null;
}): CareCalendar {
  const { durationDays, reportFrequencyDays, careSchedule } = pkg;
  const base = {
    durationDays,
    reportFrequencyDays,
    note: CARE_CALENDAR_NOTE,
  };
  if (!careSchedule || careSchedule.length === 0) {
    return { configured: false, ...base, days: [] };
  }

  const byDay = new Map<number, CareCalendarDay>();
  const dayEntry = (day: number): CareCalendarDay => {
    let entry = byDay.get(day);
    if (!entry) {
      entry = { day, isReportDay: false, tasks: [] };
      byDay.set(day, entry);
    }
    return entry;
  };

  for (const task of careSchedule) {
    const step = task.everyDays ?? durationDays + 1; // 1 lần → bước vượt quá gói, chỉ ra startDay
    for (let day = task.startDay; day <= durationDays; day += step) {
      dayEntry(day).tasks.push({
        category: task.category,
        detail: task.detail,
      });
    }
  }
  for (const day of reportDays(durationDays, reportFrequencyDays)) {
    dayEntry(day).isReportDay = true;
  }

  const days = [...byDay.values()].sort((a, b) => a.day - b.day);
  return { configured: true, ...base, days };
}

// ── Bản chụp gói vào đơn (mốc 2): đơn giữ đúng lộ trình khách thấy lúc đặt, vườn sửa gói sau không ảnh hưởng.
export interface PackageCarePlan {
  careSchedule: CareTask[];
  inclusions: string[];
  exclusions: string[] | null;
  acceptanceConditions: string[];
  careEnvironment: CareEnvironment;
  committedMetrics: CommittedMetric[];
  suitableSpecies: SuitableSpecies[] | null;
}

/** Chụp phần gói chi tiết; gói cũ chưa khai lộ trình → null (đơn hiện "vườn chưa khai lộ trình"). */
export function snapshotCarePlan(pkg: {
  careSchedule: CareTask[] | null;
  inclusions: string[] | null;
  exclusions: string[] | null;
  acceptanceConditions: string[] | null;
  careEnvironment: CareEnvironment | null;
  committedMetrics: CommittedMetric[] | null;
  suitableSpecies: SuitableSpecies[] | null;
}): PackageCarePlan | null {
  if (!pkg.careSchedule || pkg.careSchedule.length === 0) {
    return null;
  }
  return {
    careSchedule: pkg.careSchedule,
    inclusions: pkg.inclusions ?? [],
    exclusions: pkg.exclusions,
    acceptanceConditions: pkg.acceptanceConditions ?? [],
    careEnvironment: pkg.careEnvironment!,
    committedMetrics: pkg.committedMetrics ?? [],
    suitableSpecies: pkg.suitableSpecies,
  };
}

// Nhãn tiếng Việt cho hợp đồng / tài liệu.
export const CARE_TASK_CATEGORY_LABELS: Record<CareTaskCategory, string> = {
  WATERING: 'Tưới',
  FERTILIZING: 'Bón phân',
  SPRAYING: 'Phun thuốc',
  INSPECTION: 'Kiểm tra',
  REPOTTING: 'Thay giá thể',
  PRUNING: 'Cắt tỉa',
  OTHER: 'Khác',
};

export const COMMITTED_METRIC_LABELS: Record<CommittedMetric, string> = {
  leafLengthCm: 'Chiều dài lá (cm)',
  leafCount: 'Số lá',
  newRootLengthCm: 'Chiều dài rễ mới (cm)',
  newShootCount: 'Số chồi mới',
  flowerSpikeCount: 'Số vòi hoa',
  budCount: 'Số nụ',
  flowerCount: 'Số hoa',
};
