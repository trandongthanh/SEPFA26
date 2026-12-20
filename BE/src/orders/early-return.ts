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

/** Một khoảng ngày KHÔNG được trả công (hai đầu đều tính; ngày 1 = 24 giờ đầu kể từ careStartedAt). */
export interface DayRange {
  // ≥ 1.
  fromDay: number;
  // null = tới hết ngày đã chăm.
  toDay: number | null;
}

/** Khoảng ngày không trả công của RIÊNG một cây (phản ánh báo cáo kỳ thành lỗi vườn). */
export interface PlantDayRange extends DayRange {
  plantId: string;
}

export interface OrderLaborInput {
  // Công chốt lúc nhận cây (final_total ?? provisional_total), CHƯA gồm add-on và phí.
  finalTotal: bigint;
  durationDays: number;
  careStartedAt: Date | null;
  // Lúc khách bấm lấy cây về; null = chăm đủ gói → ngày đã chăm = durationDays.
  serviceEndAt: Date | null;
  // Cây vườn nhận chăm (bỏ cây bị từ chối lúc nhận), ≥ 1, không trùng.
  plantIds: readonly string[];
  // Ô ✗ cho MỌI cây: các kỳ vườn bỏ báo cáo (care_report_misses).
  orderGaps: readonly DayRange[];
  // Ô ✗ cho ĐÚNG cây: dòng phản ánh đang là lỗi vườn (gạch ngắn s..e hoặc gạch dài s..U).
  plantGaps: readonly PlantDayRange[];
  // Lấy cây về qua cửa "vườn có lỗi" (labor-facts.ts) → phí lấy cây về khách.
  faultExit: boolean;
}

export interface PlantLaborTerms {
  plantId: string;
  // Số ô ✗ của cây = số ngày trong HỢP (orderGaps ∪ plantGaps của cây), cắt trong 1..usedDays.
  unpaidDays: number;
  // Số ô ✓ = usedDays − unpaidDays.
  paidDays: number;
  // Công của RIÊNG cây = floor(finalTotal × paidDays / (durationDays × plantCount)).
  used: bigint;
}

export interface OrderLaborTerms {
  // Đơn dừng trước hạn (có serviceEndAt).
  endedEarly: boolean;
  // Số ngày đã chăm (`countUsedDays`; chăm đủ gói = durationDays).
  usedDays: number;
  // Số ngày bị gạch cho MỌI cây = số ngày trong hợp các orderGaps (cắt 1..usedDays). Màn hình: missedDaysDeducted.
  missedDays: number;
  durationDays: number;
  plantCount: number;
  // Σ paidDays (số ô ✓), trong 0 … durationDays × plantCount.
  paidPlantDays: number;
  plants: PlantLaborTerms[];
  // Công đã dùng của cả đơn = floor(finalTotal × paidPlantDays / (durationDays × plantCount)).
  used: bigint;
  // Phần tự hoàn khách (chưa gồm 6%) = finalTotal − used.
  refund: bigint;
  // Phí lấy cây chuyển cho khách = dừng sớm VÀ lấy về qua cửa "vườn có lỗi".
  pickupFeeToCustomer: boolean;
}

// Số ngày trong HỢP các khoảng [from, to] (đã cắt trong 1..usedDays) — một ô bị gạch nhiều lần vẫn là 1 ô.
function unionDayCount(ranges: readonly DayRange[], usedDays: number): number {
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

function isValidRange(range: DayRange): boolean {
  return (
    isPositiveInteger(range.fromDay) &&
    (range.toDay === null ||
      (Number.isInteger(range.toDay) && range.toDay >= range.fromDay))
  );
}

/**
 * HÀM GỐC tiền công theo LỊCH Ô (cây, ngày) — cho MỌI đơn (kể cả chăm đủ gói), toán thuần.
 * Mỗi ô (cây, ngày ≤ U) được trả công trừ khi bị gạch: kỳ bỏ báo cáo gạch mọi cây, phản ánh thành lỗi vườn gạch
 * đúng cây; ô bị gạch nhiều lần vẫn là 1 ô. Tiền công = floor(công chốt × số ô ✓ ÷ (D × n)) — một phép chia.
 * Đơn mẫu 2 cây, công chốt 400.000, gói 30 ngày, nhận 08:00 01/12:
 *   lấy về 09:00 08/12, không gạch          → 8 + 8 = 16 ô · đã dùng 106.666 · tự hoàn 293.334
 *   chăm đủ gói, cây A gạch ngày 4–6         → 27 + 30 = 57 · đã dùng 380.000 · tự hoàn 20.000
 *   lấy về 09:00 08/12, A gạch từ ngày 4     → 3 + 8 = 11   · đã dùng 73.333
 *   lấy về 09:00 14/12, bỏ kỳ 3 + 4 (7–12) + A gạch 4–9 → A 5 + B 8 = 13 (ngày 7–9 của A chỉ tính 1 lần)
 * Ném RangeError khi dữ liệu hỏng: tiền âm, số ngày gói ≤ 0, không có cây / cây trùng, khoảng gạch của cây lạ hoặc
 * khoảng ngày sai (fromDay < 1, toDay < fromDay, không nguyên), đơn dừng sớm thiếu careStartedAt.
 */
export function orderLaborTerms(input: OrderLaborInput): OrderLaborTerms {
  const { finalTotal, durationDays, plantIds, orderGaps, plantGaps } = input;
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
  if (!orderGaps.every(isValidRange)) {
    throw new RangeError(
      'orderLaborTerms nhận khoảng gạch của đơn không hợp lệ',
    );
  }
  for (const gap of plantGaps) {
    if (!plantSet.has(gap.plantId) || !isValidRange(gap)) {
      throw new RangeError(
        'orderLaborTerms nhận khoảng gạch của cây không hợp lệ',
      );
    }
  }
  const endedEarly = input.serviceEndAt !== null;
  let usedDays = durationDays;
  if (input.serviceEndAt !== null) {
    if (!input.careStartedAt) {
      throw new RangeError('Đơn trả sớm phải có careStartedAt');
    }
    usedDays = countUsedDays(
      input.careStartedAt,
      input.serviceEndAt,
      durationDays,
    );
  }
  const plantCount = plantIds.length;
  const denominator = BigInt(durationDays) * BigInt(plantCount);
  let paidPlantDays = 0;
  const plants = plantIds.map((plantId): PlantLaborTerms => {
    const unpaidDays = unionDayCount(
      [...orderGaps, ...plantGaps.filter((gap) => gap.plantId === plantId)],
      usedDays,
    );
    const paidDays = usedDays - unpaidDays;
    paidPlantDays += paidDays;
    return {
      plantId,
      unpaidDays,
      paidDays,
      used: (finalTotal * BigInt(paidDays)) / denominator,
    };
  });
  const used = (finalTotal * BigInt(paidPlantDays)) / denominator;
  return {
    endedEarly,
    usedDays,
    missedDays: unionDayCount(orderGaps, usedDays),
    durationDays,
    plantCount,
    paidPlantDays,
    plants,
    used,
    refund: finalTotal - used,
    pickupFeeToCustomer: endedEarly && input.faultExit,
  };
}

// Phần đọc DB nạp vào hàm gốc (một chỗ đọc duy nhất: `loadLaborFacts` ở payments/settle-order.ts → labor-facts.ts).
export interface OrderLaborFacts {
  plantIds: readonly string[];
  orderGaps: readonly DayRange[];
  plantGaps: readonly PlantDayRange[];
  faultExit: boolean;
}

/**
 * Đầu vào hàm gốc từ một đơn + phần đọc DB — cùng cách lấy công chốt / số ngày với lúc chia tiền.
 * KHÔNG đọc `faultMissedDays` (từ PR2 cột này chỉ là dấu "lúc bấm cửa mở vì bỏ báo cáo", tiền đọc care_report_misses).
 */
export function orderLaborInputFor(
  order: EarlyReturnOrder,
  facts: OrderLaborFacts,
): OrderLaborInput {
  return {
    finalTotal: BigInt(order.finalTotal ?? order.provisionalTotal),
    durationDays: order.durationDaysSnapshot,
    careStartedAt: order.careStartedAt,
    serviceEndAt: order.serviceEndAt,
    plantIds: facts.plantIds,
    orderGaps: facts.orderGaps,
    plantGaps: facts.plantGaps,
    faultExit: facts.faultExit,
  };
}

// Mã cây giả cho các hàm bọc cũ không biết danh sách cây: không có khoảng gạch riêng thì số cây không đổi tiền cả đơn.
const WHOLE_ORDER = ['WHOLE_ORDER'] as const;

// Phần của đơn mà công thức cần — kiểu cấu trúc để không phụ thuộc entity ServiceOrder.
export interface EarlyReturnOrder {
  // Lúc khách bấm lấy sớm; null = đơn thường.
  serviceEndAt: Date | null;
  careStartedAt: Date | null;
  durationDaysSnapshot: number;
  finalTotal: string | null;
  provisionalTotal: string;
  // CHỈ hàm bọc cũ `earlyReturnTerms` đọc (spec cũ): tổng số ngày bỏ lỡ tính từ ngày 1. Tiền thật không đọc trường
  // này (PR2: tiền đọc care_report_misses qua `loadLaborFacts`; cột chỉ còn là dấu "cửa mở vì bỏ báo cáo").
  faultMissedDays?: number | null;
}

/**
 * Đổi "N ngày bỏ lỡ" kiểu cũ (PR #124) sang lịch ô: một khoảng gạch ngày 1..N cho mọi cây + lấy về qua cửa.
 * Hợp các kỳ bỏ lỡ của một đơn không có phản ánh đúng bằng N ngày, nên số cũ không đổi. null → không gạch, không
 * qua cửa. Âm / không nguyên → RangeError (dữ liệu hỏng).
 */
export function legacyMissedDaysFacts(
  missedDays: number | null,
): Pick<OrderLaborFacts, 'orderGaps' | 'faultExit'> {
  if (missedDays === null) {
    return { orderGaps: [], faultExit: false };
  }
  if (!Number.isInteger(missedDays) || missedDays < 0) {
    throw new RangeError('faultMissedDays phải là số nguyên không âm');
  }
  return {
    orderGaps: missedDays === 0 ? [] : [{ fromDay: 1, toDay: missedDays }],
    faultExit: true,
  };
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
 * HÀM BỌC MỎNG của `orderLaborTerms` theo cả đơn — CHỈ còn spec cũ gọi (đã rà PR2: không đường tiền thật nào gọi;
 * chia tiền, trần, Admin phân xử, xem trước đều đi `loadOrderLabor` / `loadLaborFacts`). Giữ để spec cũ chạy
 * nguyên số: `faultMissedDays` đổi thành khoảng gạch ngày 1..N + qua cửa (`legacyMissedDaysFacts`).
 * Đơn thường (`serviceEndAt` null) → null.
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
      plantGaps: [],
      ...legacyMissedDaysFacts(order.faultMissedDays ?? null),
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
 * R của một đơn theo hàm bọc cũ (chỉ spec cũ gọi — `settleOrder` lấy `labor.refund` của `loadSettlementSource`).
 * Đơn thường (`serviceEndAt` null) → 0n. Đơn trả sớm trong 24 giờ cuối của gói → 0n (đã dùng đủ gói).
 * Đơn có `serviceEndAt` mà thiếu `careStartedAt` là dữ liệu hỏng → RangeError.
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
  // Chỉ dùng khi KHÔNG truyền `labor` (spec cũ): N ngày bỏ lỡ kiểu cũ (`legacyMissedDaysFacts`).
  faultMissedDays?: number | null;
  // Kết quả hàm gốc theo lịch ô thật (`orderLaborTerms`, dừng lúc `at`) — màn hình luôn truyền. Không có thì tính
  // theo cả đơn, không có ô gạch riêng của cây.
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
      plantIds: WHOLE_ORDER,
      plantGaps: [],
      ...legacyMissedDaysFacts(input.faultMissedDays ?? null),
    });
  if (!labor.endedEarly) {
    throw new RangeError('previewEarlyReturn cần thời điểm bấm');
  }
  const terms = {
    usedDays: labor.usedDays,
    missedDays: labor.missedDays,
    // Số ngày được trả công của cả đơn (chưa tính ô gạch riêng của cây — số từng cây ở `labor.plants`).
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
