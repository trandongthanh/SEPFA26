import type { EntityManager } from 'typeorm';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { ServiceOrder } from './entities/service-order.entity';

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
