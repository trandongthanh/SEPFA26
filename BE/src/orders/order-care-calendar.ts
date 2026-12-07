// Lịch chăm của ĐƠN theo ngày thật (mốc 2) — hàm thuần, tính lúc đọc, không lưu DB.
// Ngày 1 = ngày (giờ VN) của care_started_at (anh chốt 07/12): nhận cây 22:00 01/12 → ngày 1 = 01/12.
// Lộ trình lấy từ BẢN CHỤP trong đơn (package_snapshot), không đọc gói hiện tại.
// Ngày báo cáo kỳ n = min(n × tần suất, số ngày gói). Trạng thái báo cáo ở đây CHỈ để hiển thị;
// chặn nộp ngoài cửa sổ ±1 ngày / khoá kỳ bỏ lỡ làm ở mốc 3.
import {
  CARE_CALENDAR_NOTE,
  expandCareCalendar,
  reportDays,
  type CareTaskCategory,
  type PackageCarePlan,
} from '../providers/care-plan';

const VN_TZ = 'Asia/Ho_Chi_Minh';
const DAY_MS = 24 * 60 * 60 * 1000;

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

function addDays(key: string, days: number): string {
  return new Date(keyToUtcMs(key) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Số ngày lịch từ `from` tới `to` (cùng là "YYYY-MM-DD"). */
function diffDays(to: string, from: string): number {
  return Math.round((keyToUtcMs(to) - keyToUtcMs(from)) / DAY_MS);
}

export type CalendarReportStatus =
  | 'SUBMITTED' // đã nộp báo cáo kỳ này
  | 'OPEN' // hôm nay nằm trong [ngày báo cáo − 1, ngày báo cáo + 1]
  | 'OVERDUE' // đã qua ngày báo cáo + 1 mà chưa nộp
  | 'UPCOMING' // chưa tới cửa sổ (hoặc đơn chưa nhận cây)
  | 'CANCELLED'; // ngày sau mốc khách lấy cây về sớm

export interface OrderCareCalendarInput {
  carePlan: PackageCarePlan | null;
  durationDays: number;
  reportFrequencyDays: number;
  careStartedAt: Date | null;
  // Khách bấm lấy cây về sớm; null = chăm đủ hạn.
  serviceEndAt: Date | null;
  reports: Array<{
    id: string;
    periodIndex: number;
    submittedAt: Date;
    isLate: boolean;
  }>;
  now: Date;
}

export interface OrderCareCalendarDay {
  day: number;
  date: string | null;
  isToday: boolean;
  isPast: boolean;
  isCancelled: boolean;
  tasks: Array<{ category: CareTaskCategory; detail: string }>;
  report: {
    periodIndex: number;
    status: CalendarReportStatus;
    reportId: string | null;
    submittedAt: Date | null;
    isLate: boolean | null;
  } | null;
}

export interface OrderCareCalendar {
  configured: boolean;
  durationDays: number;
  reportFrequencyDays: number;
  note: string;
  startDate: string | null;
  today: { day: number; date: string } | null;
  serviceEndDay: number | null;
  days: OrderCareCalendarDay[];
}

export function buildOrderCareCalendar(
  input: OrderCareCalendarInput,
): OrderCareCalendar {
  const { durationDays, reportFrequencyDays, carePlan, now } = input;
  const plan = expandCareCalendar({
    durationDays,
    reportFrequencyDays,
    careSchedule: carePlan?.careSchedule ?? null,
  });
  // Đơn cũ không bản chụp: vẫn hiện các ngày báo cáo (không có việc).
  const planDays = plan.configured
    ? plan.days
    : reportDays(durationDays, reportFrequencyDays).map((day) => ({
        day,
        isReportDay: true,
        tasks: [],
      }));

  const startDate = input.careStartedAt ? vnDateKey(input.careStartedAt) : null;
  // Ngày chăm của hôm nay (có thể < 1 hoặc > số ngày); null khi chưa nhận cây.
  const todayDay =
    startDate !== null ? diffDays(vnDateKey(now), startDate) + 1 : null;
  const serviceEndDay =
    startDate !== null && input.serviceEndAt
      ? diffDays(vnDateKey(input.serviceEndAt), startDate) + 1
      : null;

  const periodByDay = new Map(
    reportDays(durationDays, reportFrequencyDays).map((day, i) => [day, i + 1]),
  );
  const reportByPeriod = new Map(input.reports.map((r) => [r.periodIndex, r]));

  const days = planDays.map((entry): OrderCareCalendarDay => {
    const isCancelled = serviceEndDay !== null && entry.day > serviceEndDay;
    const periodIndex = entry.isReportDay
      ? (periodByDay.get(entry.day) ?? null)
      : null;
    let report: OrderCareCalendarDay['report'] = null;
    if (periodIndex !== null) {
      const submitted = reportByPeriod.get(periodIndex);
      let status: CalendarReportStatus;
      if (submitted) {
        status = 'SUBMITTED';
      } else if (isCancelled) {
        status = 'CANCELLED';
      } else if (todayDay === null || todayDay < entry.day - 1) {
        status = 'UPCOMING';
      } else if (todayDay <= entry.day + 1) {
        status = 'OPEN';
      } else {
        status = 'OVERDUE';
      }
      report = {
        periodIndex,
        status,
        reportId: submitted?.id ?? null,
        submittedAt: submitted?.submittedAt ?? null,
        isLate: submitted ? submitted.isLate : null,
      };
    }
    return {
      day: entry.day,
      date: startDate !== null ? addDays(startDate, entry.day - 1) : null,
      isToday: todayDay === entry.day,
      isPast: todayDay !== null && entry.day < todayDay,
      isCancelled,
      tasks: entry.tasks,
      report,
    };
  });

  return {
    configured: plan.configured,
    durationDays,
    reportFrequencyDays,
    note: CARE_CALENDAR_NOTE,
    startDate,
    today:
      startDate !== null &&
      todayDay !== null &&
      todayDay >= 1 &&
      todayDay <= durationDays
        ? { day: todayDay, date: addDays(startDate, todayDay - 1) }
        : null,
    serviceEndDay,
    days,
  };
}
