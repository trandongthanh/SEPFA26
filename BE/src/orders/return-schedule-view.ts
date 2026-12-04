import type { ServiceOrder } from './entities/service-order.entity';
import {
  REDELIVERY_MIN_LEAD_MS,
  RESCHEDULE_WINDOW_MS,
  redeliveryWindow,
} from './return-deadlines';

/**
 * Hai khối chặng trả cây của GET /orders/:orderId (contract FE: docs/artifacts/api-lay-cay-som-fe.html mục 2) —
 * toán thuần, chỉ đọc cột của đơn, không ghi gì.
 * Ví dụ: vườn báo vắng 18:00 01/12, khách mở màn 19:00 01/12 → canReschedule = true,
 * chọn giờ trong [22:00 01/12, 18:00 03/12]; khách chọn 19:00 02/12 → hạn trả 19:30 02/12,
 * secondAbsenceWindow = { from: 19:00 02/12, to: null } (báo vắng lần 2 từ 19:00 trở đi, không mốc trên).
 */
export type ReturnScheduleFacts = Pick<
  ServiceOrder,
  | 'status'
  | 'returnDueAt'
  | 'returnLateAt'
  | 'customerAbsentCount'
  | 'absentReportedAt'
  | 'redeliveryAt'
  | 'abandonReviewAt'
  | 'abandonedAt'
>;

export interface ReturnScheduleView {
  // Chỉ có khi đơn còn ở chặng trả (IN_CARE / RETURN_IN_PROGRESS); trạng thái khác → null (FE khỏi đếm ngược mốc cũ).
  returnDueAt: Date | null;
  isLate: boolean;
  lateAt: Date | null;
  absentCount: number;
  absentReportedAt: Date | null;
  rescheduleDeadline: Date | null;
  canReschedule: boolean;
  redeliveryEarliest: Date | null;
  redeliveryLatest: Date | null;
  redeliveryAt: Date | null;
  // Báo vắng lần 2 được từ `from` (giờ giao lại) trở đi; `to` luôn null — không còn mốc trên (giữ khoá cho FE cũ).
  secondAbsenceWindow: { from: Date; to: null } | null;
  awaitingAdmin: boolean;
}

/**
 * Khối `returnSchedule` (cả hai vai). null khi đơn chưa có hạn trả, chưa vắng lần nào và chưa từng trễ.
 * canReschedule chỉ bật cho khách: đơn IN_CARE, vắng đúng 1 lần, chưa chọn giờ, chưa quá báo vắng + 48 giờ
 * (đúng mốc 48 giờ vẫn còn chọn). Khoảng chọn giờ chỉ có khi canReschedule.
 */
export function buildReturnSchedule(
  order: ReturnScheduleFacts,
  role: string,
  now: Date,
): ReturnScheduleView | null {
  if (
    order.returnDueAt === null &&
    order.customerAbsentCount === 0 &&
    order.returnLateAt === null
  ) {
    return null;
  }
  const rescheduleDeadline = order.absentReportedAt
    ? new Date(order.absentReportedAt.getTime() + RESCHEDULE_WINDOW_MS)
    : null;
  const canReschedule =
    role === 'CUSTOMER' &&
    order.status === 'IN_CARE' &&
    order.customerAbsentCount === 1 &&
    order.redeliveryAt === null &&
    rescheduleDeadline !== null &&
    // Giờ chọn phải ≥ lúc chọn + 3 giờ và ≤ báo vắng + 48 giờ → 3 giờ cuối không còn giờ nào hợp lệ: ẩn nút.
    now.getTime() + REDELIVERY_MIN_LEAD_MS <= rescheduleDeadline.getTime();
  const window =
    canReschedule && order.absentReportedAt
      ? redeliveryWindow(order.absentReportedAt, now)
      : null;
  // Vườn đã chốt biên bản / đơn đã đóng → hạn trả không còn ý nghĩa đếm ngược.
  const returnDueActive =
    order.status === 'IN_CARE' || order.status === 'RETURN_IN_PROGRESS';
  return {
    returnDueAt: returnDueActive ? order.returnDueAt : null,
    isLate: order.returnLateAt !== null,
    lateAt: order.returnLateAt,
    absentCount: order.customerAbsentCount,
    absentReportedAt: order.absentReportedAt,
    rescheduleDeadline,
    canReschedule,
    redeliveryEarliest: window?.earliest ?? null,
    redeliveryLatest: window?.latest ?? null,
    redeliveryAt: order.redeliveryAt,
    secondAbsenceWindow:
      order.customerAbsentCount === 1 && order.redeliveryAt
        ? { from: order.redeliveryAt, to: null }
        : null,
    // Chờ Admin khi đơn còn IN_CARE (lúc này vườn không mở phiên trả được — 409 AWAITING_ADMIN_REVIEW); Admin chốt xong đơn rời IN_CARE.
    awaitingAdmin:
      order.status === 'IN_CARE' &&
      order.abandonReviewAt !== null &&
      order.abandonedAt === null,
  };
}

export type AbandonmentFacts = Pick<
  ServiceOrder,
  'abandonedAt' | 'abandonNote' | 'plantHoldUntil' | 'plantsCollectedAt'
>;

/** Khối `abandonment` (cả hai vai): chỉ có sau khi Admin chốt "khách bỏ cây". */
export function buildAbandonment(order: AbandonmentFacts): {
  abandonedAt: Date;
  note: string | null;
  plantHoldUntil: Date | null;
  plantsCollectedAt: Date | null;
} | null {
  if (!order.abandonedAt) {
    return null;
  }
  return {
    abandonedAt: order.abandonedAt,
    note: order.abandonNote,
    plantHoldUntil: order.plantHoldUntil,
    plantsCollectedAt: order.plantsCollectedAt,
  };
}
