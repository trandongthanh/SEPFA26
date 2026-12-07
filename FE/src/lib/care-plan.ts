// Gói chăm sóc chi tiết — khớp BE/src/providers/care-plan.ts + dto/upsert-package.dto.ts (PR #108).
// Hàm trải lịch / kiểm luật chép đúng logic BE để form xem trước lịch trước khi lưu; BE vẫn là nơi quyết.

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

export const CARE_TASK_LABELS: Record<CareTaskCategory, string> = {
  WATERING: 'Tưới',
  FERTILIZING: 'Bón phân',
  SPRAYING: 'Phun thuốc',
  INSPECTION: 'Kiểm tra',
  REPOTTING: 'Thay giá thể',
  PRUNING: 'Cắt tỉa',
  OTHER: 'Khác',
};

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

export const COMMITTED_METRIC_LABELS: Record<CommittedMetric, string> = {
  leafLengthCm: 'Chiều dài lá (cm)',
  leafCount: 'Số lá',
  newRootLengthCm: 'Chiều dài rễ mới (cm)',
  newShootCount: 'Số chồi mới',
  flowerSpikeCount: 'Số vòi hoa',
  budCount: 'Số nụ',
  flowerCount: 'Số hoa',
};

// Giới hạn khớp DTO BE
export const PACKAGE_DURATION_MAX_DAYS = 365;
export const CARE_SCHEDULE_MAX_TASKS = 15;
export const CARE_TASK_DETAIL_MAX = 300;
export const CARE_LIST_MAX_ITEMS = 10;
export const CARE_LIST_ITEM_MAX = 150;
export const SUITABLE_SPECIES_CODES_MAX = 40;
export const CUSTOM_SPECIES_MAX = 10;
export const CUSTOM_SPECIES_NAME_MAX = 100;

export interface CareTask {
  category: CareTaskCategory;
  /** Lặp mỗi N ngày; null = chỉ làm 1 lần vào startDay. */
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

export interface SuitableSpecies {
  code: string | null;
  name: string;
}

/** Phần gói chi tiết (cột gói / bản chụp trong đơn / carePlan trong hợp đồng). */
export interface PackageCarePlan {
  careSchedule: CareTask[];
  inclusions: string[];
  exclusions: string[] | null;
  acceptanceConditions: string[];
  careEnvironment: CareEnvironment;
  committedMetrics: CommittedMetric[];
  suitableSpecies: SuitableSpecies[] | null;
}

export interface CareCalendarDay {
  day: number;
  isReportDay: boolean;
  tasks: Array<{ category: CareTaskCategory; detail: string }>;
}

export interface CareCalendar {
  configured: boolean;
  durationDays: number;
  reportFrequencyDays: number;
  note: string;
  days: CareCalendarDay[];
}

export const CARE_CALENDAR_NOTE =
  'Lộ trình dự kiến: nhà vườn được dời mỗi việc ±1 ngày theo thời tiết hoặc tình trạng cây; lệch nhiều hơn phải ghi trong báo cáo kỳ kế tiếp.';

/** Ngày báo cáo kỳ n = min(n × tần suất, số ngày gói) — kỳ cuối luôn rơi vào ngày cuối gói. */
export function reportDays(durationDays: number, reportFrequencyDays: number): number[] {
  if (durationDays < 1 || reportFrequencyDays < 1) return [];
  const days: number[] = [];
  for (let day = reportFrequencyDays; day < durationDays; day += reportFrequencyDays) days.push(day);
  days.push(durationDays);
  return days;
}

/** Trải lịch lặp ra từng ngày (giống expandCareCalendar của BE) — để xem trước trong form. */
export function expandCareCalendar(pkg: {
  durationDays: number;
  reportFrequencyDays: number;
  careSchedule: CareTask[] | null;
}): CareCalendar {
  const { durationDays, reportFrequencyDays, careSchedule } = pkg;
  const base = { durationDays, reportFrequencyDays, note: CARE_CALENDAR_NOTE };
  if (!careSchedule || careSchedule.length === 0) return { configured: false, ...base, days: [] };
  const byDay = new Map<number, CareCalendarDay>();
  const entry = (day: number) => {
    let e = byDay.get(day);
    if (!e) {
      e = { day, isReportDay: false, tasks: [] };
      byDay.set(day, e);
    }
    return e;
  };
  for (const task of careSchedule) {
    const step = task.everyDays ?? durationDays + 1;
    for (let day = task.startDay; day <= durationDays; day += step) {
      entry(day).tasks.push({ category: task.category, detail: task.detail });
    }
  }
  for (const day of reportDays(durationDays, reportFrequencyDays)) entry(day).isReportDay = true;
  return { configured: true, ...base, days: [...byDay.values()].sort((a, b) => a.day - b.day) };
}

/** Luật chéo giống checkCarePlan của BE — trả mã lỗi BE đầu tiên hoặc null. */
export function checkCarePlan(input: {
  durationDays: number;
  reportFrequencyDays: number;
  careSchedule: CareTask[];
  careEnvironment: CareEnvironment;
}): string | null {
  const { durationDays, careSchedule, careEnvironment: env } = input;
  if (input.reportFrequencyDays > durationDays) return 'REPORT_FREQUENCY_OUT_OF_RANGE';
  for (const task of careSchedule) {
    if (task.startDay > durationDays) return 'CARE_TASK_DAY_OUT_OF_RANGE';
    if (task.everyDays !== null && task.everyDays > durationDays) return 'CARE_TASK_INTERVAL_OUT_OF_RANGE';
  }
  if (env.tempMinC >= env.tempMaxC || env.humidityMinPct >= env.humidityMaxPct || env.lightMinLux >= env.lightMaxLux) {
    return 'CARE_ENVIRONMENT_RANGE_INVALID';
  }
  return null;
}

/** Câu tiếng Việt cho mã lỗi gói chi tiết của BE. */
export const CARE_PLAN_ERROR_TEXT: Record<string, string> = {
  REPORT_FREQUENCY_OUT_OF_RANGE: 'Tần suất báo cáo không được lớn hơn số ngày của gói.',
  CARE_TASK_DAY_OUT_OF_RANGE: 'Có việc bắt đầu sau ngày cuối của gói.',
  CARE_TASK_INTERVAL_OUT_OF_RANGE: 'Có việc lặp dài hơn cả gói — hãy chọn "Chỉ 1 lần".',
  CARE_ENVIRONMENT_RANGE_INVALID: 'Môi trường: giá trị thấp nhất phải nhỏ hơn cao nhất.',
  ORCHID_SPECIES_NOT_FOUND: 'Có loại lan không còn trong danh mục, hãy chọn lại.',
};

/** "Tưới · mỗi 2 ngày từ ngày 1" / "Thay giá thể · 1 lần ngày 1" */
export function describeTask(t: CareTask): string {
  const when = t.everyDays ? `mỗi ${t.everyDays} ngày từ ngày ${t.startDay}` : `1 lần ngày ${t.startDay}`;
  return `${CARE_TASK_LABELS[t.category]} · ${when}`;
}

export const formatLux = (n: number) => n.toLocaleString('vi-VN');
export function describeEnvironment(env: CareEnvironment) {
  return [
    `Nhiệt độ ${env.tempMinC}–${env.tempMaxC} °C`,
    `Độ ẩm ${env.humidityMinPct}–${env.humidityMaxPct} %`,
    `Ánh sáng ${formatLux(env.lightMinLux)}–${formatLux(env.lightMaxLux)} lux`,
  ];
}
