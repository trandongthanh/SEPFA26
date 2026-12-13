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

// Cam kết giám sát (hội đồng 11/12: vườn upload ảnh định kỳ ĐÚNG cam kết lúc đầu) — vườn tick 0–5 mục trong gói,
// chụp vào đơn, báo cáo kỳ thiếu mục đã tick bị chặn (REPORT_COMMITMENT_MISSING).
// 4 mục ảnh = mỗi cây mỗi kỳ ≥ 1 ảnh đúng loại; WATER_QUALITY = báo cáo có cả pH và EC nước tưới (0 hợp lệ).
export const MONITORING_COMMITMENTS = [
  'LEAF_PHOTO',
  'STEM_PHOTO',
  'ROOT_PHOTO',
  'SUBSTRATE_PHOTO',
  'WATER_QUALITY',
] as const;
export type MonitoringCommitment = (typeof MONITORING_COMMITMENTS)[number];

// Mục ảnh → loại ảnh (evidenceType) phải có trong báo cáo.
export const COMMITMENT_EVIDENCE_TYPE: Partial<
  Record<MonitoringCommitment, string>
> = {
  LEAF_PHOTO: 'LEAF',
  STEM_PHOTO: 'STEM',
  ROOT_PHOTO: 'ROOT',
  SUBSTRATE_PHOTO: 'SUBSTRATE',
};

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
  // Mỗi báo cáo kỳ phải nộp gì (bộ tối thiểu + mục gói cam kết) — khách xem trước khi đặt.
  reportRequirements: ReportRequirement[];
}

/** Trải lịch lặp ra từng ngày (ngày 1..số ngày gói). Việc trong ngày giữ đúng thứ tự vườn khai. */
export function expandCareCalendar(pkg: {
  durationDays: number;
  reportFrequencyDays: number;
  careSchedule: CareTask[] | null;
  committedMetrics?: CommittedMetric[] | null;
  monitoringCommitments?: MonitoringCommitment[] | null;
}): CareCalendar {
  const { durationDays, reportFrequencyDays, careSchedule } = pkg;
  const base = {
    durationDays,
    reportFrequencyDays,
    note: CARE_CALENDAR_NOTE,
    reportRequirements: buildReportRequirements(
      pkg.monitoringCommitments ?? [],
      pkg.committedMetrics ?? [],
    ),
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
  // Tuỳ chọn: bản chụp đơn đặt trước 13/12 không có khoá này → không áp luật giám sát (xem hasMonitoringRules).
  monitoringCommitments?: MonitoringCommitment[];
}

/** Đơn có áp luật giám sát mới không: chỉ bản chụp có khoá monitoringCommitments là mảng (kể cả rỗng). */
export function hasMonitoringRules(
  plan: { monitoringCommitments?: unknown } | null | undefined,
): boolean {
  return Array.isArray(plan?.monitoringCommitments);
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
  monitoringCommitments?: MonitoringCommitment[] | null;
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
    monitoringCommitments: pkg.monitoringCommitments ?? [],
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

export const MONITORING_COMMITMENT_LABELS: Record<
  MonitoringCommitment,
  string
> = {
  LEAF_PHOTO: 'Ảnh cận lá từng cây',
  STEM_PHOTO: 'Ảnh cận thân từng cây',
  ROOT_PHOTO: 'Ảnh cận rễ từng cây',
  SUBSTRATE_PHOTO: 'Ảnh giá thể từng cây',
  WATER_QUALITY: 'Đo pH và EC nước tưới',
};

export interface ReportRequirement {
  code: string;
  label: string;
  // PLANT = mỗi cây phải có; REPORT = cả báo cáo có 1 lần.
  scope: 'PLANT' | 'REPORT';
  // SYSTEM = mọi gói đều phải nộp; PACKAGE = gói này cam kết thêm.
  source: 'SYSTEM' | 'PACKAGE';
}

// Bộ tối thiểu mọi báo cáo (luật có sẵn: ảnh toàn cảnh + 6 chỉ số sức khoẻ + 3 số đo môi trường).
const SYSTEM_REQUIREMENTS: ReportRequirement[] = [
  {
    code: 'OVERVIEW_PHOTO',
    label:
      'Ảnh toàn cảnh từng cây, thấy thẻ chậu và mã kỳ (kèm ảnh cận khi lá/thân/rễ xấu hoặc có sâu bệnh)',
    scope: 'PLANT',
    source: 'SYSTEM',
  },
  {
    code: 'PLANT_CONDITION',
    label:
      '6 chỉ số sức khoẻ từng cây (ẩm giá thể, lá, rễ, thân, sâu bệnh, tổng thể)',
    scope: 'PLANT',
    source: 'SYSTEM',
  },
  {
    code: 'ENVIRONMENT',
    label: 'Nhiệt độ, độ ẩm, ánh sáng nơi đặt cây',
    scope: 'REPORT',
    source: 'SYSTEM',
  },
];

/**
 * Mỗi báo cáo kỳ phải nộp gì — khách xem trước khi đặt (lịch gói) và trong lịch đơn.
 * Thứ tự cố định: bộ tối thiểu → mục cam kết (thứ tự hằng) → số đo cam kết (thứ tự hằng).
 */
export function buildReportRequirements(
  commitments: readonly MonitoringCommitment[],
  committedMetrics: readonly CommittedMetric[],
): ReportRequirement[] {
  const picked = new Set<string>(commitments);
  const metrics = new Set<string>(committedMetrics);
  return [
    ...SYSTEM_REQUIREMENTS.map((row) => ({ ...row })),
    ...MONITORING_COMMITMENTS.filter((item) => picked.has(item)).map(
      (item): ReportRequirement => ({
        code: item,
        label: MONITORING_COMMITMENT_LABELS[item],
        scope: item === 'WATER_QUALITY' ? 'REPORT' : 'PLANT',
        source: 'PACKAGE',
      }),
    ),
    ...COMMITTED_METRICS.filter((metric) => metrics.has(metric)).map(
      (metric): ReportRequirement => ({
        code: metric,
        label: COMMITTED_METRIC_LABELS[metric],
        scope: 'PLANT',
        source: 'PACKAGE',
      }),
    ),
  ];
}
