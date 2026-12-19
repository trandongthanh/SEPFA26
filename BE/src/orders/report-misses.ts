// Ghi "bỏ lỡ báo cáo kỳ" (mốc 3, sửa 07/12) — dùng chung cho bộ quét mỗi phút, vườn bắt đầu trả cây và Admin chốt
// khách bỏ cây. Ghi NGAY trong transaction đơn rời IN_CARE nên vườn không né được bằng cách bấm trả cây chen trước
// bộ quét (vd cửa sổ đóng 00:00:00, bấm 00:00:03). Kỳ nào bỏ lỡ do reportPeriodStates quyết định (một hàm chung).
import type { EntityManager } from 'typeorm';
import { CareReportMiss } from '../care-reports/entities/care-report-miss.entity';
import {
  addDaysToKey,
  careDay1Key,
  careDayOf,
  periodDayRange,
  reportPeriodStates,
  vnDayStart,
  type ReportPeriodView,
} from '../care-reports/report-windows';
import type { NotificationsService } from '../notifications/notifications.service';
import { hasMonitoringRules } from '../providers/care-plan';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import type { ServiceOrder } from './entities/service-order.entity';
import { missesStrikeAlwaysFor } from './labor-facts';

type MissOrder = Pick<
  ServiceOrder,
  | 'status'
  | 'careStartedAt'
  | 'serviceEndAt'
  | 'durationDaysSnapshot'
  | 'reportFrequencySnapshot'
  | 'packageSnapshot'
>;

/** Kỳ đã nộp hoặc đã ghi bỏ lỡ, theo đơn. */
export async function handledPeriods(
  manager: EntityManager,
  orderIds: string[],
): Promise<Map<string, Set<number>>> {
  const rows = await manager.query<
    Array<{ service_order_id: string; period_index: number }>
  >(
    `SELECT service_order_id, period_index FROM care_reports WHERE service_order_id = ANY($1)
     UNION
     SELECT service_order_id, period_index FROM care_report_misses WHERE service_order_id = ANY($1)`,
    [orderIds],
  );
  const map = new Map<string, Set<number>>();
  for (const row of rows) {
    const set = map.get(row.service_order_id) ?? new Set<number>();
    set.add(row.period_index);
    map.set(row.service_order_id, set);
  }
  return map;
}

/** Kỳ MISSED (theo reportPeriodStates) chưa nộp, chưa ghi. Đơn cũ không bản chụp → []. */
export function missesToRecord(
  order: MissOrder,
  now: Date,
  handled: Set<number> | undefined,
): ReportPeriodView[] {
  if (!order.packageSnapshot || !order.careStartedAt) {
    return [];
  }
  return reportPeriodStates({
    durationDays: order.durationDaysSnapshot,
    reportFrequencyDays: order.reportFrequencySnapshot,
    careStartedAt: order.careStartedAt,
    serviceEndAt: order.serviceEndAt,
    orderStatus: order.status,
    // Kỳ đã ghi bỏ lỡ coi như đã xử lý (không ghi lại).
    submittedPeriods: handled ?? [],
    now,
  }).filter((period) => period.state === 'MISSED');
}

/**
 * Trong transaction, đơn ĐÃ KHOÁ: ghi các kỳ bỏ lỡ còn thiếu vào care_report_misses + cộng
 * provider_profiles.missed_report_count. Trả các kỳ vừa ghi (để gửi thông báo sau commit).
 */
export async function recordClosedMisses(
  manager: EntityManager,
  order: MissOrder & Pick<ServiceOrder, 'id' | 'providerId'>,
  now: Date,
): Promise<ReportPeriodView[]> {
  const careStartedAt = order.careStartedAt;
  if (!order.packageSnapshot || !careStartedAt) {
    return [];
  }
  const missed = missesToRecord(
    order,
    now,
    (await handledPeriods(manager, [order.id])).get(order.id),
  );
  if (missed.length === 0) {
    return [];
  }
  await manager.getRepository(CareReportMiss).insert(
    missed.map((period) => ({
      serviceOrderId: order.id,
      periodIndex: period.periodIndex,
      windowClosedAt: vnDayStart(careStartedAt, period.closeDay + 1),
    })),
  );
  await manager.increment(
    ProviderProfile,
    { id: order.providerId },
    'missedReportCount',
    missed.length,
  );
  return missed;
}

/**
 * Kỳ cuối đang mở mà vườn chưa nộp khi đơn đã HẾT HẠN CHĂM (không lấy sớm) → vườn chưa được bắt đầu trả cây
 * (409 FINAL_REPORT_REQUIRED, anh chốt 07/12). Vd nhận 14:00 01/12, gói 30 ngày: hạn chăm 14:00 31/12, kỳ cuối
 * nộp trong 31/12 → 14:00 31/12 chưa nộp thì chặn tới khi nộp (hoặc 00:00 01/01 cửa sổ đóng, ghi bỏ lỡ).
 * Nhận cây trước 12:00 thì cửa sổ cuối đã đóng trước hạn chăm → không bao giờ chặn. Đơn cũ → null.
 */
export function finalReportPending(
  order: MissOrder & Pick<ServiceOrder, 'careDueAt'>,
  submittedPeriods: Iterable<number>,
  now: Date,
): ReportPeriodView | null {
  if (
    !order.packageSnapshot ||
    !order.careStartedAt ||
    order.serviceEndAt !== null ||
    !order.careDueAt ||
    now < order.careDueAt
  ) {
    return null;
  }
  return (
    reportPeriodStates({
      durationDays: order.durationDaysSnapshot,
      reportFrequencyDays: order.reportFrequencySnapshot,
      careStartedAt: order.careStartedAt,
      serviceEndAt: null,
      orderStatus: 'IN_CARE',
      submittedPeriods,
      now,
    }).find((period) => period.state === 'OPEN') ?? null
  );
}

export interface OpenReportReminder {
  period: ReportPeriodView;
  /** Số kỳ không CANCELLED — FE hiện "kỳ 2/5". */
  totalPeriods: number;
  /** Ngày (giờ VN) đóng cửa sổ, dạng "DD/MM". */
  closesOn: string;
  isLastDay: boolean;
}

/**
 * (Sửa 08/12) Kỳ đang mở mà vườn chưa nộp → cần nhắc (tác vụ 07:00 mỗi ngày). Đơn cũ / không có kỳ mở → null.
 * Vd nhận 09:00 01/12, gói 30/7: 06, 07/12 → nhắc kỳ 1 (hạn hết 08/12); 08/12 → nhắc "ngày cuối"; đã nộp → null.
 */
export function openReportToRemind(
  order: MissOrder,
  submittedPeriods: Iterable<number>,
  now: Date,
): OpenReportReminder | null {
  const careStartedAt = order.careStartedAt;
  if (!order.packageSnapshot || !careStartedAt) {
    return null;
  }
  const periods = reportPeriodStates({
    durationDays: order.durationDaysSnapshot,
    reportFrequencyDays: order.reportFrequencySnapshot,
    careStartedAt,
    serviceEndAt: order.serviceEndAt,
    orderStatus: order.status,
    submittedPeriods,
    now,
  });
  const period = periods.find((p) => p.state === 'OPEN');
  if (!period) {
    return null;
  }
  return {
    period,
    totalPeriods: periods.filter((p) => p.state !== 'CANCELLED').length,
    closesOn: formatDayMonth(
      addDaysToKey(careDay1Key(careStartedAt), period.closeDay - 1),
    ),
    isLastDay: careDayOf(careStartedAt, now) === period.closeDay,
  };
}

/** Nhắc vườn nộp báo cáo kỳ đang mở (chỉ vườn, anh chốt 08/12). */
export async function notifyOpenReport(
  notifications: NotificationsService | undefined,
  order: Pick<ServiceOrder, 'id' | 'orderCode' | 'providerId'>,
  reminder: OpenReportReminder,
): Promise<void> {
  if (!notifications) {
    return;
  }
  const { period, totalPeriods, closesOn, isLastDay } = reminder;
  const label = `kỳ ${period.periodIndex}/${totalPeriods}`;
  await notifications.notifyOrderProviderSafe(order, {
    type: 'SYSTEM_ANNOUNCEMENT',
    title: isLastDay
      ? `Hôm nay là ngày cuối nộp báo cáo ${label} – đơn ${order.orderCode}`
      : `Đã tới kỳ báo cáo ${label} – đơn ${order.orderCode}`,
    body: isLastDay
      ? `Đơn ${order.orderCode} chưa có báo cáo ${label}. Hạn nộp hết hôm nay (${closesOn}); quá hạn kỳ này sẽ bị ghi bỏ lỡ.`
      : `Đơn ${order.orderCode} đang trong thời gian nộp báo cáo ${label}, hạn nộp hết ngày ${closesOn}.`,
    refEntity: 'ORDER',
    refId: order.id,
    metadata: {
      event: 'REPORT_WINDOW_OPEN',
      orderId: order.id,
      orderCode: order.orderCode,
      periodIndex: period.periodIndex,
      totalPeriods,
      closesOn,
      isLastDay,
    },
  });
}

/** Báo khách + vườn từng kỳ vừa ghi bỏ lỡ (gọi SAU commit). */
export async function notifyMissedReports(
  notifications: NotificationsService | undefined,
  order: ServiceOrder,
  missed: ReportPeriodView[],
): Promise<void> {
  const careStartedAt = order.careStartedAt;
  if (!notifications || !careStartedAt) {
    return;
  }
  const strikes =
    hasMonitoringRules(order.packageSnapshot) &&
    missesStrikeAlwaysFor(order.createdAt);
  for (const period of missed) {
    const reportDate = formatDayMonth(
      addDaysToKey(careDay1Key(careStartedAt), period.reportDay - 1),
    );
    const metadata = {
      event: 'REPORT_MISSED',
      orderId: order.id,
      orderCode: order.orderCode,
      periodIndex: period.periodIndex,
      reportDate,
    };
    // PR2: kỳ bỏ lỡ gạch ô trả công mọi cây trong các ngày của kỳ — CHỈ khi tiền thật gạch (`loadLaborFacts`): đơn có
    // luật giám sát VÀ đặt từ mốc 19/12. Đơn khác (không luật giám sát / trước mốc) không ghi câu này: kỳ bỏ lỡ chưa
    // làm vườn mất đồng nào (đơn trước mốc chỉ trừ khi khách lấy cây về qua cửa "vườn có lỗi").
    const range = strikes
      ? periodDayRange(
          order.durationDaysSnapshot,
          order.reportFrequencySnapshot,
          period.periodIndex,
        )
      : null;
    const unpaid = range
      ? ` Vườn không được trả công ${range.toDay - range.fromDay + 1} ngày của kỳ đó cho mọi cây.`
      : '';
    await notifications.notifyOrderPartiesSafe(order, {
      customer: {
        type: 'SYSTEM_ANNOUNCEMENT',
        title: `Vườn bỏ lỡ báo cáo kỳ ${period.periodIndex} – đơn ${order.orderCode}`,
        body: `Nhà vườn chưa gửi báo cáo chăm sóc kỳ ${period.periodIndex} (ngày ${reportDate}) của đơn ${order.orderCode} trong hạn. Kỳ này đã được ghi nhận bỏ lỡ.${unpaid}`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata,
      },
      provider: {
        type: 'SYSTEM_ANNOUNCEMENT',
        title: `Bỏ lỡ báo cáo kỳ ${period.periodIndex} – đơn ${order.orderCode}`,
        body: `Đơn ${order.orderCode} đã quá hạn nộp báo cáo kỳ ${period.periodIndex} (ngày ${reportDate}). Kỳ này bị khoá và ghi một lần bỏ lỡ vào hồ sơ vườn.${unpaid}`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata,
      },
    });
  }
}

function formatDayMonth(key: string): string {
  const [, month, day] = key.split('-');
  return `${day}/${month}`;
}
