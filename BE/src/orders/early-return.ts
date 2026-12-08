import {
  type AddonLine,
  computeDisputeSettlement,
} from '../payments/settlement';

/**
 * Khách lấy cây về sớm — toán thuần (không DI, không đọc DB), tiền là bigint (đồng nguyên).
 *
 * Khách bấm "lấy cây về sớm" lúc `serviceEndAt` khi đơn đang IN_CARE. Vườn chỉ được tính công cho
 * số ngày ĐÃ chăm; phần còn lại (R) hoàn khách kèm 6% của đúng phần đó, phí 12% chỉ tính trên phần
 * đã dùng. Chia MỘT lần lúc đơn hoàn tất: `settleOrder` cộng R vào `refund` của
 * `computeDisputeSettlement` — file này không tự tính phí, chỉ tính số ngày, phần đã dùng và R.
 *
 * Đơn mẫu 2 cây × 200.000 (finalTotal 400.000), gói 30 ngày, phí 6% đã thu 24.000, phí lấy cây 60.000
 * (sổ đơn 484.000), bắt đầu chăm 08:00 01/12:
 *   bấm 14:00 10/12 → 10 ngày · đã dùng 133.333 · R 266.667 → khách 282.667 · vườn 177.333 · nền tảng 24.000
 *   bấm 10:00 01/12 → 1 ngày  · đã dùng 13.333  · R 386.667 → khách 409.867 · vườn 71.733  · nền tảng 2.400
 *   bấm 09:00 30/12 → 30 ngày · R = 0 → chia như đơn thường (vườn 412.000 · nền tảng 72.000)
 */

// Số ngày tối thiểu bị tính khi khách lấy sớm. ĐANG CHỜ MENTOR chốt (câu 2c) — chỉ sửa đúng chỗ này.
// 0 = chưa đặt mức sàn riêng; khi đó vẫn tính ít nhất 1 ngày (xem `countUsedDays`).
export const MIN_EARLY_RETURN_DAYS = 0;

const DAY_MS = 24 * 60 * 60 * 1000;

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

/**
 * Số ngày đã chăm = số KHỐI 24 GIỜ tính từ `careStartedAt`, phần lẻ tính tròn 1 ngày (ceil).
 * Sàn = max(1, MIN_EARLY_RETURN_DAYS), trần = `durationDays` (không bao giờ tính quá gói đã mua).
 * Bắt đầu 08:00 01/12: 10:00 01/12 → 1 · đúng 08:00 02/12 → 1 · 08:00 02/12 + 1ms → 2 ·
 * 14:00 10/12 → 10 · 09:00 30/12 → 30 · 08:00 31/12 (tròn 30 × 24h) → 30 · sau đó vẫn 30.
 * Ném RangeError khi ngày không hợp lệ, `serviceEndAt` trước `careStartedAt`, hoặc số ngày gói ≤ 0.
 */
export function countUsedDays(
  careStartedAt: Date,
  serviceEndAt: Date,
  durationDays: number,
): number {
  const startMs = careStartedAt.getTime();
  const endMs = serviceEndAt.getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    throw new RangeError('countUsedDays nhận ngày không hợp lệ');
  }
  if (!isPositiveInteger(durationDays)) {
    throw new RangeError('countUsedDays cần số ngày gói là số nguyên dương');
  }
  if (endMs < startMs) {
    throw new RangeError('serviceEndAt không được trước careStartedAt');
  }
  // Chia nguyên trên mili-giây (không dùng Math.ceil trên số thực) để mốc biên không lệch.
  const elapsedMs = endMs - startMs;
  const wholeDays = Math.floor(elapsedMs / DAY_MS);
  const rawDays = elapsedMs % DAY_MS === 0 ? wholeDays : wholeDays + 1;
  const minDays = Math.max(1, MIN_EARLY_RETURN_DAYS);
  return Math.min(durationDays, Math.max(rawDays, minDays));
}

export interface EarlyReturnRefundInput {
  // Giá công chốt lúc nhận cây (final_total ?? provisional_total), CHƯA gồm add-on và phí.
  finalTotal: bigint;
  durationDays: number;
  // Số ngày đã chăm, lấy từ `countUsedDays` (1..durationDays).
  usedDays: number;
}

export interface EarlyReturnRefund {
  // Tiền công đã dùng = floor(finalTotal × usedDays / durationDays) — phần lẻ nghiêng về khách.
  used: bigint;
  // R = finalTotal − used: tiền công chưa dùng, hoàn khách (chưa gồm 6%).
  refund: bigint;
}

/**
 * Chia giá công theo số ngày đã chăm. `used + refund` luôn đúng bằng `finalTotal`.
 * 400.000, 10/30 ngày → đã dùng 133.333, R 266.667; 30/30 → đã dùng 400.000, R 0.
 * Ném RangeError khi tiền âm hoặc số ngày không nằm trong 1..durationDays.
 */
export function computeEarlyReturnRefund({
  finalTotal,
  durationDays,
  usedDays,
}: EarlyReturnRefundInput): EarlyReturnRefund {
  if (finalTotal < 0n) {
    throw new RangeError('computeEarlyReturnRefund chỉ nhận số không âm');
  }
  if (
    !isPositiveInteger(durationDays) ||
    !isPositiveInteger(usedDays) ||
    usedDays > durationDays
  ) {
    throw new RangeError(
      'computeEarlyReturnRefund nhận số ngày không hợp lệ (1..durationDays)',
    );
  }
  const used = (finalTotal * BigInt(usedDays)) / BigInt(durationDays);
  return { used, refund: finalTotal - used };
}

// Phần của đơn mà công thức cần — kiểu cấu trúc để không phụ thuộc entity ServiceOrder.
export interface EarlyReturnOrder {
  // Lúc khách bấm lấy sớm; null = đơn thường.
  serviceEndAt: Date | null;
  careStartedAt: Date | null;
  durationDaysSnapshot: number;
  finalTotal: string | null;
  provisionalTotal: string;
}

/**
 * R của một đơn — `settleOrder` gọi hàm này rồi CỘNG vào `refund` trước khi chia tiền.
 * Đơn thường (`serviceEndAt` null) → 0n. Đơn trả sớm trong 24 giờ cuối của gói → 0n (đã dùng đủ gói).
 * Đơn có `serviceEndAt` mà thiếu `careStartedAt` là dữ liệu hỏng (chỉ bấm được khi IN_CARE) → ném
 * RangeError để transaction chia tiền huỷ, không âm thầm trả đủ cho vườn.
 */
export function earlyReturnRefundForOrder(order: EarlyReturnOrder): bigint {
  if (!order.serviceEndAt) return 0n;
  if (!order.careStartedAt) {
    throw new RangeError('Đơn trả sớm phải có careStartedAt');
  }
  const usedDays = countUsedDays(
    order.careStartedAt,
    order.serviceEndAt,
    order.durationDaysSnapshot,
  );
  return computeEarlyReturnRefund({
    finalTotal: BigInt(order.finalTotal ?? order.provisionalTotal),
    durationDays: order.durationDaysSnapshot,
    usedDays,
  }).refund;
}

export interface EarlyReturnPreviewInput {
  // Năm trường dưới giống hệt `OrderSettlementInput` — lấy cùng nguồn với `settleOrder`.
  packagePaid: bigint;
  packageFeeCollected: bigint;
  finalTotal: bigint;
  // Chỉ các dòng add-on PAID sẽ còn ở lại tới lúc chia tiền (add-on khách chọn huỷ được hoàn riêng,
  // không đưa vào đây).
  addons: AddonLine[];
  pickupFee: bigint;
  careStartedAt: Date;
  // Thời điểm giả định khách bấm (xem trước: now; đã bấm: serviceEndAt).
  at: Date;
  durationDays: number;
}

// Mọi số tiền là bigint (đồng nguyên) — lớp service đổi sang string khi trả API.
export interface EarlyReturnPreview {
  usedDays: number;
  durationDays: number;
  // Tiền công đã dùng (chưa gồm add-on).
  usedAmount: bigint;
  // R — tiền công chưa dùng, chưa gồm 6%.
  refundAmount: bigint;
  // Phí 6% hoàn kèm (của TOÀN BỘ phần hoàn ở dòng REFUND, xem `customerReceives`).
  feeRefund: bigint;
  // Tổng khách nhận ở bút toán REFUND lúc đơn hoàn tất = R + 6% của R. Đơn có cây bị từ chối lúc nhận
  // (finalTotal < packagePaid) thì số này GỒM CẢ phần chênh đó + 6%, vì cùng ra ở một dòng REFUND.
  customerReceives: bigint;
  // Vườn nhận từ sổ đơn = (đã dùng + add-on) − 12% + phí lấy cây.
  providerReceives: bigint;
  platformFee: bigint;
}

/**
 * Số tiền dự kiến nếu khách bấm lấy sớm lúc `at`. Tính bằng CHÍNH `computeDisputeSettlement` với
 * refund = R — cùng hàm, cùng đầu vào với `settleOrder` nên số xem trước khớp tuyệt đối lúc chia thật
 * (miễn là không phát sinh tranh chấp / add-on mới sau đó).
 * Đơn mẫu bấm 14:00 10/12: 10/30 ngày, đã dùng 133.333, R 266.667, phí hoàn 16.000,
 * khách 282.667 · vườn 177.333 · nền tảng 24.000. Thêm add-on 100.000 đã trả (106.000):
 * khách 282.667 · vườn 265.333 (12% trên 233.333) · nền tảng 42.000.
 */
export function previewEarlyReturn(
  input: EarlyReturnPreviewInput,
): EarlyReturnPreview {
  const usedDays = countUsedDays(
    input.careStartedAt,
    input.at,
    input.durationDays,
  );
  const { used, refund } = computeEarlyReturnRefund({
    finalTotal: input.finalTotal,
    durationDays: input.durationDays,
    usedDays,
  });
  const settlement = computeDisputeSettlement({
    packagePaid: input.packagePaid,
    packageFeeCollected: input.packageFeeCollected,
    finalTotal: input.finalTotal,
    addons: input.addons,
    pickupFee: input.pickupFee,
    refund,
  });
  return {
    usedDays,
    durationDays: input.durationDays,
    usedAmount: used,
    refundAmount: refund,
    feeRefund: settlement.customerFeeRefund,
    customerReceives: settlement.customerRefund,
    providerReceives: settlement.providerReceives,
    platformFee: settlement.platformFee,
  };
}

/**
 * Phần tiền công đã dùng của MỘT cây = floor(đã dùng / số cây đang chăm) — dùng khi phân xử cây lỗi
 * ở đơn trả sớm (thay cho giá gói 1 cây): hoàn thêm đúng phần này cho mỗi cây vườn có lỗi.
 * Đơn mẫu 10/30 ngày: 133.333 / 2 = 66.666 → refund = 266.667 + 66.666 = 333.333
 * → khách 353.333 · vườn 118.667 · nền tảng 12.000.
 * Ném RangeError khi tiền âm hoặc số cây không phải số nguyên dương.
 */
export function perPlantUsedPortion(
  used: bigint,
  caredPlantCount: number,
): bigint {
  if (used < 0n || !isPositiveInteger(caredPlantCount)) {
    throw new RangeError('perPlantUsedPortion nhận đầu vào không hợp lệ');
  }
  return used / BigInt(caredPlantCount);
}
