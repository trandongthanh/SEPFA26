// Gói chăm sóc chi tiết — khớp BE/src/providers/care-plan.ts và orders/order-care-calendar.ts (PR #108).
export type CareTaskCategory =
  | 'WATERING'
  | 'FERTILIZING'
  | 'SPRAYING'
  | 'INSPECTION'
  | 'REPOTTING'
  | 'PRUNING'
  | 'OTHER';

export const CARE_TASK_LABELS: Record<CareTaskCategory, string> = {
  WATERING: 'Tưới',
  FERTILIZING: 'Bón phân',
  SPRAYING: 'Phun thuốc',
  INSPECTION: 'Kiểm tra',
  REPOTTING: 'Thay giá thể',
  PRUNING: 'Cắt tỉa',
  OTHER: 'Khác',
};

// Icon Ionicons + màu theo nhóm việc
export const CARE_TASK_STYLE: Record<CareTaskCategory, { icon: string; color: string; bg: string }> = {
  WATERING: { icon: 'water-outline', color: '#0369A1', bg: '#E0F2FE' },
  FERTILIZING: { icon: 'leaf-outline', color: '#047857', bg: '#D1FAE5' },
  SPRAYING: { icon: 'flask-outline', color: '#B45309', bg: '#FEF3C7' },
  INSPECTION: { icon: 'search-outline', color: '#334155', bg: '#F1F5F9' },
  REPOTTING: { icon: 'cube-outline', color: '#C2410C', bg: '#FFEDD5' },
  PRUNING: { icon: 'cut-outline', color: '#BE123C', bg: '#FFE4E6' },
  OTHER: { icon: 'ellipsis-horizontal-circle-outline', color: '#6D28D9', bg: '#EDE9FE' },
};

export type CommittedMetric =
  | 'leafLengthCm'
  | 'leafCount'
  | 'newRootLengthCm'
  | 'newShootCount'
  | 'flowerSpikeCount'
  | 'budCount'
  | 'flowerCount';

// Nhãn đúng như COMMITTED_METRIC_LABELS của BE (care-plan.ts).
export const COMMITTED_METRIC_LABELS: Record<CommittedMetric, string> = {
  leafLengthCm: 'Chiều dài lá (cm)',
  leafCount: 'Số lá',
  newRootLengthCm: 'Chiều dài rễ mới (cm)',
  newShootCount: 'Số chồi mới',
  flowerSpikeCount: 'Số vòi hoa',
  budCount: 'Số nụ',
  flowerCount: 'Số hoa',
};

export interface CareTask {
  category: CareTaskCategory;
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

export interface PackageCarePlan {
  careSchedule: CareTask[];
  inclusions: string[];
  exclusions: string[] | null;
  acceptanceConditions: string[];
  careEnvironment: CareEnvironment;
  committedMetrics: CommittedMetric[];
  // Có khoá này (kể cả []) = đơn áp luật giám sát (BE hasMonitoringRules). Gói/đơn cũ: không có khoá.
  monitoringCommitments?: MonitoringCommitment[];
  suitableSpecies: SuitableSpecies[] | null;
}

/** GET /providers/packages/:packageId/care-calendar */
export interface PackageCareCalendar {
  configured: boolean;
  durationDays: number;
  reportFrequencyDays: number;
  note: string;
  days: Array<{ day: number; isReportDay: boolean; tasks: Array<{ category: CareTaskCategory; detail: string }> }>;
  reportRequirements: ReportRequirement[];
}

export type CalendarReportStatus = 'SUBMITTED' | 'OPEN' | 'MISSED' | 'OVERDUE' | 'UPCOMING' | 'CANCELLED';

/** GET /orders/:id/care-calendar */
export interface OrderCareCalendar {
  configured: boolean;
  durationDays: number;
  reportFrequencyDays: number;
  note: string;
  startDate: string | null;
  today: { day: number; date: string } | null;
  serviceEndDay: number | null;
  days: Array<{
    day: number;
    date: string | null;
    isToday: boolean;
    isPast: boolean;
    isCancelled: boolean;
    tasks: Array<{ category: CareTaskCategory; detail: string }>;
    report: {
      periodIndex: number;
      status: CalendarReportStatus;
      openDate: string | null;
      closeDate: string | null;
      cancelReason: 'EARLY_RETURN' | 'ORDER_ENDED' | null;
      reportId: string | null;
      submittedAt: string | null;
      isLate: boolean | null;
      /** Mã kỳ 4 số — chỉ kỳ OPEN / SUBMITTED của đơn có luật giám sát. */
      periodCode: string | null;
    } | null;
  }>;
  reportRequirements: ReportRequirement[];
}

/** Mỗi báo cáo kỳ phải nộp gì (BE buildReportRequirements: bộ tối thiểu → mục gói cam kết → số đo). */
export interface ReportRequirement {
  code: string;
  label: string;
  scope: 'PLANT' | 'REPORT';
  source: 'SYSTEM' | 'PACKAGE';
}

// Cam kết giám sát mỗi kỳ (BE providers/care-plan.ts MONITORING_COMMITMENTS).
export type MonitoringCommitment = 'LEAF_PHOTO' | 'STEM_PHOTO' | 'ROOT_PHOTO' | 'SUBSTRATE_PHOTO' | 'WATER_QUALITY';
export const MONITORING_COMMITMENTS: MonitoringCommitment[] = ['LEAF_PHOTO', 'STEM_PHOTO', 'ROOT_PHOTO', 'SUBSTRATE_PHOTO', 'WATER_QUALITY'];
/** Nhãn đúng BE MONITORING_COMMITMENT_LABELS. */
export const MONITORING_COMMITMENT_LABELS: Record<MonitoringCommitment, string> = {
  LEAF_PHOTO: 'Ảnh cận lá từng cây',
  STEM_PHOTO: 'Ảnh cận thân từng cây',
  ROOT_PHOTO: 'Ảnh cận rễ từng cây',
  SUBSTRATE_PHOTO: 'Ảnh giá thể từng cây',
  WATER_QUALITY: 'Đo pH và EC nước tưới',
};
/** Nhãn ngắn cho bảng đối chiếu cam kết. */
export const MONITORING_COMMITMENT_SHORT: Record<string, string> = {
  LEAF_PHOTO: 'Ảnh lá',
  STEM_PHOTO: 'Ảnh thân',
  ROOT_PHOTO: 'Ảnh rễ',
  SUBSTRATE_PHOTO: 'Ảnh giá thể',
  WATER_QUALITY: 'pH + EC',
};

export type EnvironmentLevel = 'LOW' | 'IN_RANGE' | 'HIGH';
export interface EnvironmentCheck {
  temperature: EnvironmentLevel;
  humidity: EnvironmentLevel;
  light: EnvironmentLevel;
  outOfRange: boolean;
}

export const describeTask = (t: CareTask) =>
  t.everyDays ? `mỗi ${t.everyDays} ngày, từ ngày ${t.startDay}` : `1 lần, ngày ${t.startDay}`;

export const ddmm = (date: string | null) => (date ? `${date.slice(8, 10)}/${date.slice(5, 7)}` : '—');

export const fmtNum = (n: number) => n.toLocaleString('vi-VN');

/** Gói có khai lộ trình chưa (gói cũ = null hết → "Vườn chưa khai lộ trình"). */
export const carePlanOf = (pkg: {
  careSchedule?: CareTask[] | null;
  inclusions?: string[] | null;
  exclusions?: string[] | null;
  acceptanceConditions?: string[] | null;
  careEnvironment?: CareEnvironment | null;
  committedMetrics?: CommittedMetric[] | null;
  suitableSpecies?: SuitableSpecies[] | null;
  monitoringCommitments?: MonitoringCommitment[] | null;
}): PackageCarePlan | null =>
  pkg.careSchedule && pkg.careSchedule.length && pkg.careEnvironment
    ? {
        careSchedule: pkg.careSchedule,
        inclusions: pkg.inclusions ?? [],
        exclusions: pkg.exclusions ?? null,
        acceptanceConditions: pkg.acceptanceConditions ?? [],
        careEnvironment: pkg.careEnvironment,
        committedMetrics: pkg.committedMetrics ?? [],
        // Trước đây bị bỏ rơi → app không đọc được cam kết của gói.
        monitoringCommitments: pkg.monitoringCommitments ?? [],
        suitableSpecies: pkg.suitableSpecies ?? null,
      }
    : null;
