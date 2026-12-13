// Lịch chăm của ĐƠN theo ngày thật (mốc 2) — hàm thuần, tính lúc đọc, không lưu DB.
// Ngày 1 = ngày (giờ VN) của care_started_at; nhận từ 12:00 → ngày 1 là hôm sau (anh chốt 07/12):
// nhận cây 09:00 01/12 → ngày 1 = 01/12; 22:00 01/12 → ngày 1 = 02/12.
// Lộ trình lấy từ BẢN CHỤP trong đơn (package_snapshot), không đọc gói hiện tại.
// Ngày báo cáo kỳ n = min(n × tần suất, số ngày gói).
// Đơn có bản chụp (mốc 3): cửa sổ nộp = report-windows.ts (luật thật: quá cửa sổ = MISSED, đã khoá).
// Đơn cũ: cửa sổ ±1 ngày chỉ để hiển thị, quá thì OVERDUE (vẫn nộp bù được theo luật cũ).
import {
  buildReportRequirements,
  CARE_CALENDAR_NOTE,
  expandCareCalendar,
  hasMonitoringRules,
  reportDays,
  type CareTaskCategory,
  type PackageCarePlan,
  type ReportRequirement,
} from '../providers/care-plan';
import {
  addDaysToKey,
  careDay1Key,
  careDayOf,
  reportPeriodStates,
  reportWindows,
  type ReportCancelReason,
} from '../care-reports/report-windows';

export type CalendarReportStatus =
  | 'SUBMITTED' // đã nộp báo cáo kỳ này
  | 'OPEN' // hôm nay nằm trong [ngày báo cáo − 1, ngày báo cáo + 1]
  | 'MISSED' // đơn có bản chụp: cửa sổ (bắt buộc) đã đóng mà chưa nộp → khoá, vườn bị ghi bỏ lỡ
  | 'OVERDUE' // đơn cũ: đã qua ngày báo cáo + 1 mà chưa nộp
  | 'UPCOMING' // chưa tới cửa sổ (hoặc đơn chưa nhận cây)
  | 'CANCELLED'; // không bắt nộp: xem report.cancelReason

export interface OrderCareCalendarInput {
  carePlan: PackageCarePlan | null;
  durationDays: number;
  reportFrequencyDays: number;
  careStartedAt: Date | null;
  // Khách bấm lấy cây về sớm; null = chăm đủ hạn.
  serviceEndAt: Date | null;
  // Trạng thái đơn: rời IN_CARE thì kỳ chưa đóng không còn "đang mở" (sửa 07/12).
  orderStatus: string;
  reports: Array<{
    id: string;
    periodIndex: number;
    submittedAt: Date;
    isLate: boolean;
    // Mã kỳ đã ghi lúc nộp — kỳ đã nộp hiện đúng mã này (đổi khoá bí mật không làm lệch ảnh đã nộp).
    periodCode?: string | null;
  }>;
  now: Date;
  // Mã kỳ 4 số (monitoring.rules.ts periodCode) — chỉ đơn trong luật giám sát, chỉ kỳ OPEN / SUBMITTED.
  // Không truyền → mọi kỳ periodCode null.
  periodCodeOf?: (periodIndex: number) => string;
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
    // Cửa sổ nộp (giờ VN, hai đầu đều tính); null khi chưa nhận cây.
    openDate: string | null;
    closeDate: string | null;
    // Chỉ khi CANCELLED: EARLY_RETURN = khách lấy sớm (FE: "Chưa nộp – không tính do khách lấy sớm"),
    // ORDER_ENDED = đơn đã kết thúc khi cửa sổ chưa đóng. Độc lập với days[].isCancelled (ngày sau mốc lấy sớm).
    cancelReason: ReportCancelReason | null;
    reportId: string | null;
    submittedAt: Date | null;
    isLate: boolean | null;
    // Mã kỳ vườn viết cạnh thẻ chậu khi chụp ảnh — chỉ có khi kỳ OPEN / SUBMITTED của đơn trong luật giám sát.
    periodCode: string | null;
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
  // Mỗi báo cáo kỳ phải nộp gì (bộ tối thiểu + mục gói cam kết theo bản chụp).
  reportRequirements: ReportRequirement[];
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

  const startDate = input.careStartedAt
    ? careDay1Key(input.careStartedAt)
    : null;
  // Ngày chăm của hôm nay (có thể < 1 hoặc > số ngày); null khi chưa nhận cây.
  const todayDay = input.careStartedAt
    ? careDayOf(input.careStartedAt, now)
    : null;
  const serviceEndDay =
    input.careStartedAt && input.serviceEndAt
      ? careDayOf(input.careStartedAt, input.serviceEndAt)
      : null;
  const dateOf = (day: number) =>
    startDate !== null ? addDaysToKey(startDate, day - 1) : null;

  // Cửa sổ nộp theo ngày báo cáo: đơn có bản chụp = luật thật; đơn cũ = ±1 ngày chỉ để hiển thị.
  const enforced = carePlan !== null;
  const windowByDay = new Map(
    enforced
      ? reportWindows(durationDays, reportFrequencyDays).map((w) => [
          w.reportDay,
          w,
        ])
      : reportDays(durationDays, reportFrequencyDays).map((day, i) => [
          day,
          {
            periodIndex: i + 1,
            reportDay: day,
            openDay: day - 1,
            closeDay: day + 1,
          },
        ]),
  );
  const reportByPeriod = new Map(input.reports.map((r) => [r.periodIndex, r]));
  const periodByIndex = new Map(
    enforced
      ? reportPeriodStates({
          durationDays,
          reportFrequencyDays,
          careStartedAt: input.careStartedAt,
          serviceEndAt: input.serviceEndAt,
          orderStatus: input.orderStatus,
          submittedPeriods: reportByPeriod.keys(),
          now,
        }).map((p) => [p.periodIndex, p])
      : [],
  );

  const days = planDays.map((entry): OrderCareCalendarDay => {
    const isCancelled = serviceEndDay !== null && entry.day > serviceEndDay;
    const window = entry.isReportDay ? windowByDay.get(entry.day) : undefined;
    let report: OrderCareCalendarDay['report'] = null;
    if (window) {
      const periodIndex = window.periodIndex;
      const submitted = reportByPeriod.get(periodIndex);
      let status: CalendarReportStatus;
      let cancelReason: ReportCancelReason | null = null;
      const period = enforced ? periodByIndex.get(periodIndex) : undefined;
      if (period) {
        // Đơn có bản chụp: cùng hàm với tiến độ, bộ quét bỏ lỡ, chặn trả cây.
        status = period.state;
        cancelReason = period.cancelReason;
      } else if (submitted) {
        status = 'SUBMITTED';
      } else if (isCancelled) {
        status = 'CANCELLED';
      } else if (todayDay === null || todayDay < window.openDay) {
        status = 'UPCOMING';
      } else if (todayDay <= window.closeDay) {
        status = 'OPEN';
      } else {
        status = 'OVERDUE';
      }
      report = {
        periodIndex,
        status,
        openDate: dateOf(window.openDay),
        closeDate: dateOf(window.closeDay),
        cancelReason,
        reportId: submitted?.id ?? null,
        submittedAt: submitted?.submittedAt ?? null,
        isLate: submitted ? submitted.isLate : null,
        periodCode:
          input.periodCodeOf &&
          hasMonitoringRules(carePlan) &&
          (status === 'OPEN' || status === 'SUBMITTED')
            ? (submitted?.periodCode ?? input.periodCodeOf(periodIndex))
            : null,
      };
    }
    return {
      day: entry.day,
      date: dateOf(entry.day),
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
        ? { day: todayDay, date: addDaysToKey(startDate, todayDay - 1) }
        : null,
    serviceEndDay,
    days,
    reportRequirements: buildReportRequirements(
      carePlan?.monitoringCommitments ?? [],
      carePlan?.committedMetrics ?? [],
    ),
  };
}
