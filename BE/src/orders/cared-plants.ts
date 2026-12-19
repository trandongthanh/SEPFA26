import type { EntityManager } from 'typeorm';
import { Plant } from './entities/plant.entity';

// "Cây đang chăm" — MỘT định nghĩa cho tiền công (lịch ô), tranh chấp và phản ánh báo cáo kỳ: cây vườn nhận lúc
// giao (ACCEPT / ACCEPT_HIGH_RISK). Cây bị từ chối hoặc khách giữ lại (REJECT) không có ô, không phản ánh được.
// Ba nơi viết lệch nhau thì hàm gốc ném lỗi "khoảng gạch của cây lạ" (vd phản ánh nhận cây null mà lịch ô bỏ).
export const CARED_DECISIONS = ['ACCEPT', 'ACCEPT_HIGH_RISK'] as const;

export function isCaredPlant(plant: Pick<Plant, 'handoverDecision'>): boolean {
  return (CARED_DECISIONS as readonly (string | null)[]).includes(
    plant.handoverDecision,
  );
}

/** Mã các cây đang chăm của đơn, theo id tăng dần (thứ tự cố định cho lịch ô và màn hình). */
export async function loadCaredPlantIds(
  manager: EntityManager,
  orderId: string,
): Promise<string[]> {
  const plants = await manager.find(Plant, {
    where: { serviceOrderId: orderId },
  });
  return plants
    .filter(isCaredPlant)
    .map((plant) => plant.id)
    .sort();
}
