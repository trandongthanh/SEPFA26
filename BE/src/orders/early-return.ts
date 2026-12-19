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
  // Số ngày được TRẢ CÔNG (0..durationDays): lấy sớm thường = `countUsedDays`; chấm dứt do vườn vi phạm =
  // số ngày đã chăm − số ngày các kỳ bỏ lỡ (có thể 0).
  usedDays: number;
}

export interface EarlyReturnRefund {
  // Tiền công đã dùng = floor(finalTotal × usedDays / durationDays) — phần lẻ nghiêng về khách.
  used: bigint;
  // R = finalTotal − used: tiền công chưa dùng, hoàn khách (chưa gồm 6%).
  refund: bigint;
}

/**
 * Chia giá công theo số ngày được trả công. `used + refund` luôn đúng bằng `finalTotal`.
 * 400.000, 10/30 ngày → đã dùng 133.333, R 266.667; 30/30 → đã dùng 400.000, R 0; 0/30 → đã dùng 0, R 400.000.
 * Ném RangeError khi tiền âm hoặc số ngày không nằm trong 0..durationDays.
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
    !Number.isInteger(usedDays) ||
    usedDays < 0 ||
    usedDays > durationDays
  ) {
    throw new RangeError(
      'computeEarlyReturnRefund nhận số ngày không hợp lệ (0..durationDays)',
    );
  }
  const used = (finalTotal * BigInt(usedDays)) / BigInt(durationDays);
  return { used, refund: finalTotal - used };
}

/**
 * ===== Hàm gốc "ngày-cây" =====
 * Tiền công vườn được trả = công chốt chia theo NGÀY-CÂY: mỗi cây đang chăm có số ngày được trả công riêng,
 * cộng lại rồi mới nhân tiền (MỘT phép floor trên tổng). Mọi chỗ cần tiền công đã dùng / tự hoàn / hoàn cho cây
 * lỗi đều đi qua `orderLaborTerms` để không chỗ nào tự tính số ngày khác.
 * Không có khoản trừ riêng của cây → tổng ngày-cây = ngày được trả công × số cây → ra đúng từng đồng như
 * công thức theo ngày của cả đơn (`computeEarlyReturnRefund`).
 */

/** Một khoảng ngày chăm cây KHÔNG được trả công (hai đầu đều tính; ngày 1 = 24 giờ đầu). */
export interface PlantLaborDeduction {
  plantId: string;
  // ≥ 1.
  fromDay: number;
  // null = tới hết (mất công từ fromDay tới ngày cuối đã chăm).
  toDay: number | null;
}

export interface OrderLaborInput {
  // Công chốt lúc nhận cây (final_total ?? provisional_total), CHƯA gồm add-on và phí.
  finalTotal: bigint;
  durationDays: number;
  careStartedAt: Date | null;
  // Lúc khách bấm lấy sớm / chấm dứt; null = chăm đủ gói → ngày đã chăm = durationDays.
  serviceEndAt: Date | null;
  // Chấm dứt do vườn vi phạm (bỏ báo cáo kỳ): tổng ngày các kỳ bỏ lỡ, trừ cho MỌI cây. null = không phải ca đó.
  faultMissedDays: number | null;
  // Cây vườn nhận chăm (bỏ cây bị từ chối lúc nhận), ≥ 1, không trùng.
  plantIds: readonly string[];
  // Khoản trừ công riêng của từng cây (PR0 luôn []).
  deductions: readonly PlantLaborDeduction[];
  // Khách lấy về trong quyền (PR0 luôn false) → phí lấy cây về khách.
  exitWithinRight: boolean;
}

export interface PlantLaborTerms {
  plantId: string;
  // Số ngày trong HỢP các khoảng trừ của cây, cắt trong 1..usedDays.
  ownUnpaidDays: number;
  // max(0, usedDays − missedDays − ownUnpaidDays).
  paidDays: number;
  // Công đã dùng của RIÊNG cây = floor(finalTotal × paidDays / (durationDays × plantCount)).
  used: bigint;
}

export interface OrderLaborTerms {
  // Đơn dừng trước hạn (có serviceEndAt).
  endedEarly: boolean;
  // Số ngày đã chăm (`countUsedDays`; chăm đủ gói = durationDays).
  usedDays: number;
  // Số ngày bỏ lỡ báo cáo bị trừ cho mọi cây (không phải chấm dứt do vườn vi phạm = 0).
  missedDays: number;
  durationDays: number;
  plantCount: number;
  // Σ paidDays, trong 0 … durationDays × plantCount.
  paidPlantDays: number;
  plants: PlantLaborTerms[];
  // Công đã dùng của cả đơn = floor(finalTotal × paidPlantDays / (durationDays × plantCount)).
  used: bigint;
  // Phần tự hoàn khách (chưa gồm 6%) = finalTotal − used.
  refund: bigint;
  // Phí lấy cây chuyển cho khách (chấm dứt do vườn vi phạm, hoặc lấy về trong quyền).
  pickupFeeToCustomer: boolean;
}

// Số ngày trong HỢP các khoảng [from, to] (đã cắt trong 1..usedDays) — hai khoảng chồng nhau không cộng hai lần.
function unionDayCount(
  ranges: readonly PlantLaborDeduction[],
  usedDays: number,
): number {
  const clipped = ranges
    .map((range) => ({
      from: Math.max(1, range.fromDay),
      to: Math.min(usedDays, range.toDay ?? usedDays),
    }))
    .filter((range) => range.from <= range.to)
    .sort((a, b) => a.from - b.from);
  let total = 0;
  let coveredTo = 0;
  for (const range of clipped) {
    const from = Math.max(range.from, coveredTo + 1);
    if (from <= range.to) {
      total += range.to - from + 1;
    }
    coveredTo = Math.max(coveredTo, range.to);
  }
  return total;
}

/**
 * HÀM GỐC tiền công theo ngày-cây — cho MỌI đơn (kể cả chăm đủ gói), toán thuần.
 * Đơn mẫu 2 cây, công chốt 400.000, gói 30 ngày, nhận 08:00 01/12:
 *   lấy sớm 09:00 08/12, không trừ          → 8 + 8 = 16 ngày-cây · đã dùng 106.666 · tự hoàn 293.334
 *   chăm đủ gói, cây A trừ ngày 4–6         → 27 + 30 = 57       · đã dùng 380.000 · tự hoàn 20.000
 *   lấy về 09:00 08/12, A trừ từ ngày 4     → 3 + 8 = 11         · đã dùng 73.333
 *   cả 2 cây trừ từ ngày 1                  → 0                  · đã dùng 0 · tự hoàn 400.000
 * Ném RangeError khi dữ liệu hỏng: tiền âm, số ngày gói ≤ 0, không có cây / cây trùng, khoản trừ của cây lạ hoặc
 * khoảng ngày sai, đơn dừng sớm thiếu careStartedAt, faultMissedDays âm / không nguyên.
 */
export function orderLaborTerms(input: OrderLaborInput): OrderLaborTerms {
  const { finalTotal, durationDays, plantIds, deductions } = input;
  if (finalTotal < 0n) {
    throw new RangeError('orderLaborTerms chỉ nhận tiền không âm');
  }
  if (!isPositiveInteger(durationDays)) {
    throw new RangeError('orderLaborTerms cần số ngày gói là số nguyên dương');
  }
  const plantSet = new Set(plantIds);
  if (plantIds.length === 0 || plantSet.size !== plantIds.length) {
    throw new RangeError('orderLaborTerms cần ≥ 1 cây đang chăm, không trùng');
  }
  for (const deduction of deductions) {
    if (
      !plantSet.has(deduction.plantId) ||
      !isPositiveInteger(deduction.fromDay) ||
      (deduction.toDay !== null &&
        (!Number.isInteger(deduction.toDay) ||
          deduction.toDay < deduction.fromDay))
    ) {
      throw new RangeError('orderLaborTerms nhận khoản trừ không hợp lệ');
    }
  }
  const endedEarly = input.serviceEndAt !== null;
  let usedDays = durationDays;
  let missedDays = 0;
  let fault: number | null = null;
  if (input.serviceEndAt !== null) {
    if (!input.careStartedAt) {
      throw new RangeError('Đơn trả sớm phải có careStartedAt');
    }
    // Như hàm cũ: chỉ đơn dừng sớm mới đọc faultMissedDays (chấm dứt do vườn vi phạm luôn có serviceEndAt).
    fault = input.faultMissedDays;
    if (fault !== null && (!Number.isInteger(fault) || fault < 0)) {
      throw new RangeError('faultMissedDays phải là số nguyên không âm');
    }
    usedDays = countUsedDays(
      input.careStartedAt,
      input.serviceEndAt,
      durationDays,
    );
    missedDays = fault ?? 0;
  }
  const plantCount = plantIds.length;
  const denominator = BigInt(durationDays) * BigInt(plantCount);
  let paidPlantDays = 0;
  const plants = plantIds.map((plantId): PlantLaborTerms => {
    const ownUnpaidDays = unionDayCount(
      deductions.filter((deduction) => deduction.plantId === plantId),
      usedDays,
    );
    const paidDays = Math.max(0, usedDays - missedDays - ownUnpaidDays);
    paidPlantDays += paidDays;
    return {
      plantId,
      ownUnpaidDays,
      paidDays,
      used: (finalTotal * BigInt(paidDays)) / denominator,
    };
  });
  const used = (finalTotal * BigInt(paidPlantDays)) / denominator;
  return {
    endedEarly,
    usedDays,
    missedDays,
    durationDays,
    plantCount,
    paidPlantDays,
    plants,
    used,
    refund: finalTotal - used,
    pickupFeeToCustomer:
      endedEarly && (fault !== null || input.exitWithinRight),
  };
}

// Phần đọc DB nạp vào hàm gốc (một chỗ đọc duy nhất: `loadLaborFacts` ở payments/settle-order.ts).
export interface OrderLaborFacts {
  plantIds: readonly string[];
  deductions: readonly PlantLaborDeduction[];
  exitWithinRight: boolean;
}

/** Đầu vào hàm gốc từ một đơn + phần đọc DB — cùng cách lấy công chốt / số ngày với lúc chia tiền. */
export function orderLaborInputFor(
  order: EarlyReturnOrder,
  facts: OrderLaborFacts,
): OrderLaborInput {
  return {
    finalTotal: BigInt(order.finalTotal ?? order.provisionalTotal),
    durationDays: order.durationDaysSnapshot,
    careStartedAt: order.careStartedAt,
    serviceEndAt: order.serviceEndAt,
    faultMissedDays: order.faultMissedDays ?? null,
    plantIds: facts.plantIds,
    deductions: facts.deductions,
    exitWithinRight: facts.exitWithinRight,
  };
}

// Mã cây giả cho các hàm bọc cũ không biết danh sách cây: không có khoản trừ thì số cây không đổi tiền cả đơn.
const WHOLE_ORDER = ['WHOLE_ORDER'] as const;

// Phần của đơn mà công thức cần — kiểu cấu trúc để không phụ thuộc entity ServiceOrder.
export interface EarlyReturnOrder {
  // Lúc khách bấm lấy sớm; null = đơn thường.
  serviceEndAt: Date | null;
  careStartedAt: Date | null;
  durationDaysSnapshot: number;
  finalTotal: string | null;
  provisionalTotal: string;
  // Khác null = khách chấm dứt do vườn vi phạm (bỏ báo cáo kỳ): tổng số ngày các kỳ bỏ lỡ, chụp lúc khách bấm.
  // Không có / null = lấy sớm thường (đơn cũ, object test không có cột này).
  faultMissedDays?: number | null;
}

export interface EarlyReturnTerms {
  // Số ngày đã chăm (`countUsedDays`, khối 24 giờ, tối đa số ngày gói).
  usedDays: number;
  // Số ngày các kỳ bỏ lỡ bị trừ (lấy sớm thường = 0).
  missedDays: number;
  // Số ngày được trả công = max(0, usedDays − missedDays).
  paidDays: number;
  durationDays: number;
  // Tiền công trả vườn (chưa gồm add-on) = floor(finalTotal × paidDays / durationDays).
  used: bigint;
  // R = finalTotal − used: hoàn khách (chưa gồm 6%).
  refund: bigint;
  // Chấm dứt do vườn vi phạm: phí lấy cây chuyển cho khách.
  pickupFeeToCustomer: boolean;
}

/**
 * HÀM BỌC MỎNG của `orderLaborTerms` theo cả đơn (không biết danh sách cây, không có khoản trừ riêng) — giữ chữ ký
 * cũ cho spec cũ. Tiền thật (chia tiền, trần, Admin phân xử) dùng `orderLaborTerms` với cây thật qua
 * `loadOrderLabor` (payments/settle-order.ts). Đơn thường (`serviceEndAt` null) → null.
 * Đơn mẫu 400.000 / 30 ngày, nhận 08:00 01/12:
 *   lấy sớm thường 09:00 08/12          → 8 ngày · trừ 0 · trả 8 · đã dùng 106.666 · R 293.334 · phí lấy cây về vườn
 *   do vườn vi phạm 09:00 08/12, trừ 6 → 8 ngày · trừ 6 · trả 2 · đã dùng 26.666  · R 373.334 · phí lấy cây về khách
 *   do vườn vi phạm 09:00 31/12 (sau hạn chăm), trừ 6 → 30 · trừ 6 · trả 24 · đã dùng 320.000 · R 80.000
 * Ném RangeError khi thiếu `careStartedAt` hoặc `faultMissedDays` âm / không nguyên (dữ liệu hỏng).
 */
export function earlyReturnTerms(
  order: EarlyReturnOrder,
): EarlyReturnTerms | null {
  if (!order.serviceEndAt) return null;
  const labor = orderLaborTerms(
    orderLaborInputFor(order, {
      plantIds: WHOLE_ORDER,
      deductions: [],
      exitWithinRight: false,
    }),
  );
  return {
    usedDays: labor.usedDays,
    missedDays: labor.missedDays,
    paidDays: labor.plants[0].paidDays,
    durationDays: labor.durationDays,
    used: labor.used,
    refund: labor.refund,
    pickupFeeToCustomer: labor.pickupFeeToCustomer,
  };
}

/**
 * R của một đơn — `settleOrder` gọi hàm này rồi CỘNG vào `refund` trước khi chia tiền.
 * Đơn thường (`serviceEndAt` null) → 0n. Đơn trả sớm trong 24 giờ cuối của gói → 0n (đã dùng đủ gói).
 * Đơn có `serviceEndAt` mà thiếu `careStartedAt` là dữ liệu hỏng (chỉ bấm được khi IN_CARE) → ném
 * RangeError để transaction chia tiền huỷ, không âm thầm trả đủ cho vườn.
 */
export function earlyReturnRefundForOrder(order: EarlyReturnOrder): bigint {
  return earlyReturnTerms(order)?.refund ?? 0n;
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
  // Chấm dứt do vườn vi phạm: tổng số ngày các kỳ bỏ lỡ (khác null → trừ ngày + phí lấy cây về khách).
  faultMissedDays?: number | null;
  // Kết quả hàm gốc theo cây thật (`orderLaborTerms`, dừng lúc `at`). Có thì dùng thẳng — không có thì tính theo
  // cả đơn như cũ (cùng số khi không có khoản trừ riêng của cây).
  labor?: OrderLaborTerms;
}

// Mọi số tiền là bigint (đồng nguyên) — lớp service đổi sang string khi trả API.
export interface EarlyReturnPreview {
  usedDays: number;
  // Số ngày các kỳ bỏ lỡ bị trừ và số ngày được trả công (lấy sớm thường: 0 và = usedDays).
  missedDays: number;
  paidDays: number;
  durationDays: number;
  // Phí lấy cây khách nhận lại (chấm dứt do vườn vi phạm), đã gồm trong `customerReceives`.
  pickupFeeRefunded: bigint;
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
  // Cùng hàm gốc với lúc chia thật (`orderLaborTerms`), giả định khách bấm lúc `at`.
  const labor =
    input.labor ??
    orderLaborTerms({
      finalTotal: input.finalTotal,
      durationDays: input.durationDays,
      careStartedAt: input.careStartedAt,
      serviceEndAt: input.at,
      faultMissedDays: input.faultMissedDays ?? null,
      plantIds: WHOLE_ORDER,
      deductions: [],
      exitWithinRight: false,
    });
  if (!labor.endedEarly) {
    throw new RangeError('previewEarlyReturn cần thời điểm bấm');
  }
  const terms = {
    usedDays: labor.usedDays,
    missedDays: labor.missedDays,
    // Số ngày được trả công của cả đơn (chưa tính khoản trừ riêng của cây).
    paidDays: Math.max(0, labor.usedDays - labor.missedDays),
    used: labor.used,
    refund: labor.refund,
    pickupFeeToCustomer: labor.pickupFeeToCustomer,
  };
  const settlement = computeDisputeSettlement({
    packagePaid: input.packagePaid,
    packageFeeCollected: input.packageFeeCollected,
    finalTotal: input.finalTotal,
    addons: input.addons,
    pickupFee: input.pickupFee,
    refund: terms.refund,
    pickupFeeToCustomer: terms.pickupFeeToCustomer,
  });
  return {
    usedDays: terms.usedDays,
    missedDays: terms.missedDays,
    paidDays: terms.paidDays,
    durationDays: input.durationDays,
    pickupFeeRefunded: settlement.pickupFeeRefunded,
    usedAmount: terms.used,
    refundAmount: terms.refund,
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
