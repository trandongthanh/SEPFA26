// Bất biến tiền của một lần chia theo lịch ô — CHỈ test dùng (unit + test đối chiếu ngẫu nhiên).
// Ném Error kèm tên bất biến bị vỡ để dòng lỗi của jest nói rõ vỡ chỗ nào.
import type { OrderLaborTerms } from './early-return';

export interface SplitInvariantInput {
  // Tổng khách đã trả vào sổ đơn: gói + 6% + phí lấy cây + add-on + 6% add-on.
  totalPaid: bigint;
  customer: bigint;
  provider: bigint;
  platform: bigint;
  // Công chốt (chưa gồm add-on, phí).
  finalTotal: bigint;
  labor: Pick<OrderLaborTerms, 'used' | 'usedDays' | 'plants'>;
}

function fail(name: string, detail: string): never {
  throw new Error(`Vỡ bất biến "${name}": ${detail}`);
}

/**
 * Kiểm ở CUỐI mọi ca có chia tiền:
 *  1. khách, vườn, nền tảng ≥ 0;
 *  2. khách + vườn + nền tảng = tổng khách đã trả;
 *  3. 0 ≤ tiền công ≤ công chốt;
 *  4. Σ công từng cây ≤ tiền công cả đơn, chênh < số cây (đồng — chỉ do lấy phần nguyên);
 *  5. mỗi cây: ô ✓ + ô ✗ = U, ô ✓ ≥ 0, ô ✗ ≥ 0.
 */
export function assertSplitInvariants(input: SplitInvariantInput): void {
  const { customer, provider, platform, totalPaid, finalTotal, labor } = input;
  if (customer < 0n || provider < 0n || platform < 0n) {
    fail(
      'không âm',
      `khách ${customer} · vườn ${provider} · nền tảng ${platform}`,
    );
  }
  if (customer + provider + platform !== totalPaid) {
    fail(
      'cộng đủ',
      `${customer} + ${provider} + ${platform} ≠ khách đã trả ${totalPaid}`,
    );
  }
  if (labor.used < 0n || labor.used > finalTotal) {
    fail('tiền công trong 0..công chốt', `${labor.used} / ${finalTotal}`);
  }
  const perPlant = labor.plants.reduce((sum, plant) => sum + plant.used, 0n);
  if (perPlant > labor.used) {
    fail('Σ công từng cây ≤ công cả đơn', `${perPlant} > ${labor.used}`);
  }
  if (labor.used - perPlant >= BigInt(Math.max(1, labor.plants.length))) {
    fail(
      'chênh do phần nguyên < số cây',
      `${labor.used} − ${perPlant} với ${labor.plants.length} cây`,
    );
  }
  for (const plant of labor.plants) {
    if (
      plant.paidDays < 0 ||
      plant.unpaidDays < 0 ||
      plant.paidDays + plant.unpaidDays !== labor.usedDays
    ) {
      fail(
        'ô ✓ + ô ✗ = U',
        `cây ${plant.plantId}: ${plant.paidDays} + ${plant.unpaidDays} ≠ ${labor.usedDays}`,
      );
    }
  }
}
