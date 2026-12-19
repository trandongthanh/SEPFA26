// Bất biến tiền của một lần chia theo lịch ô — CHỈ test dùng (unit + test đối chiếu ngẫu nhiên).
// Đuôi `.testkit.ts`: tsconfig.build.json loại khỏi bản build (không lọt vào dist), jest vẫn import được.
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

// Các số của màn tiền vườn (`loadProviderSettlement`, payments/customer-settlement.ts) — chuỗi đồng như API trả.
export interface ProviderScreenInput {
  serviceAmount: string;
  providerFee: string;
  pickupFee: string;
  pickupFeeForfeited: string;
  providerReceives: string;
}

/**
 * Màn tiền vườn cộng ra đúng lệnh chi: serviceAmount − providerFee + pickupFee − pickupFeeForfeited = providerReceives,
 * và providerReceives = tổng lệnh chi PAYOUT thật. `disputeRefund` = tiền công tranh chấp đã hoàn (disputes.refund_amount):
 * màn hiện CHƯA trừ khoản này khỏi serviceAmount (đã có từ trước PR2, test disputes.e2e khoá số 400.000) → nơi gọi
 * truyền để bất biến vẫn kiểm được phần còn lại; đơn không tranh chấp truyền 0.
 */
export function assertProviderScreenAddsUp(
  screen: ProviderScreenInput,
  payout: bigint,
  disputeRefund = 0n,
): void {
  const sum =
    BigInt(screen.serviceAmount) -
    disputeRefund -
    BigInt(screen.providerFee) +
    BigInt(screen.pickupFee) -
    BigInt(screen.pickupFeeForfeited);
  if (sum !== BigInt(screen.providerReceives)) {
    fail(
      'màn tiền vườn cộng ra providerReceives',
      `${screen.serviceAmount} − ${disputeRefund} − ${screen.providerFee} + ${screen.pickupFee} − ${screen.pickupFeeForfeited} = ${sum} ≠ ${screen.providerReceives}`,
    );
  }
  if (BigInt(screen.providerReceives) !== payout) {
    fail(
      'providerReceives = lệnh chi PAYOUT',
      `${screen.providerReceives} ≠ ${payout}`,
    );
  }
}
