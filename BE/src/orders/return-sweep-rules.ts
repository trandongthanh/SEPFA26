import type { ServiceOrder } from './entities/service-order.entity';
import type { OrderStatus } from './order-status';
import {
  RESCHEDULE_WINDOW_MS,
  RETURN_REMIND_BEFORE_MS,
} from './return-deadlines';

/**
 * Điều kiện của ba bước quét chặng trả cây (order-deadlines.service.ts) — toán thuần để unit-test mốc biên.
 * Bộ quét lọc ứng viên bằng SQL cùng điều kiện, rồi trong transaction (đã khoá đơn) gọi lại các hàm này để
 * kiểm lại: người dùng / lượt quét khác vừa đổi đơn thì bỏ qua êm.
 * Ví dụ hạn trả 19:00: nhắc vườn từ đúng 13:00 tới trước 19:00; từ đúng 19:00 là trễ hạn.
 * Báo vắng 18:00 01/12, khách chưa chọn giờ: đúng 18:00 03/12 khách vẫn còn chọn được; từ 18:00:00.001 vào hàng chờ Admin.
 */

// Hai trạng thái có hạn trả đang chạy: đang chăm (khách bấm lấy sớm / đã chọn giờ giao lại) và đang mở phiên trả.
export const RETURN_SWEEP_STATUSES = [
  'IN_CARE',
  'RETURN_IN_PROGRESS',
] as const satisfies readonly OrderStatus[];

export type ReturnSweepFacts = Pick<
  ServiceOrder,
  'status' | 'returnDueAt' | 'returnRemindedAt' | 'returnLateAt'
>;

export type AbandonReviewFacts = Pick<
  ServiceOrder,
  | 'status'
  | 'customerAbsentCount'
  | 'absentReportedAt'
  | 'redeliveryAt'
  | 'abandonReviewAt'
  | 'abandonedAt'
>;

function hasRunningReturnDue(
  order: ReturnSweepFacts,
): order is ReturnSweepFacts & { returnDueAt: Date } {
  return (
    (RETURN_SWEEP_STATUSES as readonly OrderStatus[]).includes(order.status) &&
    order.returnDueAt !== null
  );
}

/** Nhắc vườn: hạn − 6 giờ ≤ now < hạn, chưa nhắc lần nào. Quá hạn rồi thì không nhắc nữa (bước trễ hạn lo). */
export function isReturnReminderDue(
  order: ReturnSweepFacts,
  now: Date,
): boolean {
  if (!hasRunningReturnDue(order) || order.returnRemindedAt !== null) {
    return false;
  }
  const due = order.returnDueAt.getTime();
  const t = now.getTime();
  return t >= due - RETURN_REMIND_BEFORE_MS && t < due;
}

/** Trễ hạn trả: now ≥ hạn, chưa đánh dấu trễ (mỗi đơn chỉ cộng lần trễ cho vườn một lần). */
export function isReturnLate(order: ReturnSweepFacts, now: Date): boolean {
  return (
    hasRunningReturnDue(order) &&
    order.returnLateAt === null &&
    now.getTime() >= order.returnDueAt.getTime()
  );
}

/**
 * Vào hàng chờ Admin xét "bỏ cây" vì khách vắng 1 lần mà quá đúng 48 giờ chưa chọn giờ giao lại
 * (vắng lần 2 thì luồng báo vắng tự ghi abandon_review_at). Đơn còn IN_CARE, chưa vào hàng chờ, chưa bỏ cây.
 */
export function isAbandonReviewDue(
  order: AbandonReviewFacts,
  now: Date,
): boolean {
  return (
    order.status === 'IN_CARE' &&
    order.customerAbsentCount === 1 &&
    order.redeliveryAt === null &&
    order.absentReportedAt !== null &&
    order.abandonReviewAt === null &&
    order.abandonedAt === null &&
    now.getTime() > order.absentReportedAt.getTime() + RESCHEDULE_WINDOW_MS
  );
}
