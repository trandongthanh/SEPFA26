import type { EntityManager } from 'typeorm';
import type { NotificationsService } from '../notifications/notifications.service';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { ServiceOrder } from './entities/service-order.entity';
import type { ExitReason } from './labor-facts';

/**
 * Đánh dấu lần lấy cây về của đơn là "qua cửa vườn có lỗi" — gọi trong transaction đã khoá đơn.
 * `UPDATE … SET fault_exit_at = :at WHERE id = :id AND fault_exit_at IS NULL`: đúng 1 dòng đổi → vườn +1 bỏ đơn
 * (cancelled_order_count) và trả true (nơi gọi gửi thông báo); gọi lại lần hai (bấm cửa rồi vườn thành lỗi thêm,
 * hai lý do cùng mở) không làm gì, trả false → 60.000 về khách và +1 bỏ đơn đúng 1 lần mỗi đơn.
 * Gán luôn `order.faultExitAt` để entity đang cầm khớp DB.
 */
export async function markFaultExit(
  manager: EntityManager,
  order: Pick<ServiceOrder, 'id' | 'providerId'> & {
    faultExitAt?: Date | null;
  },
  at: Date,
): Promise<boolean> {
  const result = await manager
    .createQueryBuilder()
    .update(ServiceOrder)
    .set({ faultExitAt: at })
    .where('id = :id', { id: order.id })
    .andWhere('fault_exit_at IS NULL')
    .execute();
  if (result.affected !== 1) {
    return false;
  }
  order.faultExitAt = at;
  await manager.increment(
    ProviderProfile,
    { id: order.providerId },
    'cancelledOrderCount',
    1,
  );
  return true;
}

/** Kết quả một lần ghi "qua cửa" mà nơi gọi phải báo hai bên SAU commit (`markFaultExit` vừa trả true). */
export interface BecameFaultExit {
  faultExitAt: Date;
  reasons: readonly ExitReason[];
}

/**
 * Báo hai bên EARLY_RETURN_BECAME_FAULT_EXIT — lần lấy cây về (khách đã bấm) vừa thành "qua cửa vườn có lỗi".
 * MỘT chỗ dựng thông báo cho mọi nơi `markFaultExit` trả true: vườn trả lời nhận lỗi / im lặng / Admin phán lỗi
 * (care-report-feedbacks.service.ts) và lưới an toàn lúc chia tiền (`settleOrder` → khách xác nhận, tự xác nhận
 * 48 giờ, Admin chốt bỏ cây, đóng tranh chấp). Gọi SAU commit; `notifications` thiếu (unit) → không làm gì.
 */
export async function notifyBecameFaultExit(
  notifications: NotificationsService | undefined,
  order: Pick<ServiceOrder, 'id' | 'orderCode' | 'customerId' | 'providerId'>,
  info: BecameFaultExit,
): Promise<void> {
  if (!notifications) {
    return;
  }
  const metadata = {
    event: 'EARLY_RETURN_BECAME_FAULT_EXIT',
    orderId: order.id,
    orderCode: order.orderCode,
    reasons: [...info.reasons],
    faultExitAt: info.faultExitAt.toISOString(),
  };
  const title = `Lần lấy cây về đơn ${order.orderCode} được tính là do vườn có lỗi`;
  const body = `Phản ánh báo cáo kỳ đã thành lỗi vườn trong 48 giờ quanh lúc khách lấy cây về, nên lần lấy cây về của đơn ${order.orderCode} được tính là do vườn có lỗi: khách nhận lại phí lấy cây, vườn không được trả công cây bị phản ánh từ kỳ đó và bị ghi 1 lần bỏ đơn.`;
  const payload = {
    type: 'SYSTEM_ANNOUNCEMENT' as const,
    title,
    body,
    refEntity: 'ORDER' as const,
    refId: order.id,
    metadata,
  };
  await notifications.notifyOrderPartiesSafe(order, {
    customer: payload,
    provider: payload,
  });
}
