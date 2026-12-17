import {
  CUSTOMER_FEE_PERCENT,
  type OrderSettlementInput,
  computeDisputeSettlement,
  halfUpPercent,
} from '../payments/settlement';
import {
  type EarlyReturnOrder,
  earlyReturnTerms,
  perPlantUsedPortion,
} from './early-return';

/**
 * Luật tranh chấp — toán thuần (không chạm DB) để unit-test được mọi nhánh.
 * Đơn mẫu dùng xuyên suốt: 2 cây × 200.000 (giá gói), phí lấy cây 60.000; cây A khách khai 3.000.000,
 * cây B không khai (mức đền 2 × 200.000 = 400.000) → tiền bảo đảm 3.400.000.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

// Hai bên có 3 ngày tự thoả thuận kể từ lúc khách mở tranh chấp (không phải 5 ngày: kết quả mặc định
// có lợi cho một bên nên hạn dài chỉ làm chậm tiền).
export const NEGOTIATION_DAYS = 3;
// Hạn MỀM cho admin: quá 5 ngày chỉ nổi lên đầu danh sách kèm nhãn trễ, hệ thống không tự xử.
export const ADMIN_REVIEW_SOFT_DAYS = 5;

export const DISPUTE_STATUSES = [
  'NEGOTIATING',
  'ADMIN_REVIEW',
  'RESOLVED',
] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

// Cách tranh chấp kết thúc: hai bên đồng ý một đề nghị / khách rút / admin phân xử.
export const DISPUTE_OUTCOMES = ['AGREED', 'WITHDRAWN', 'ADJUDICATED'] as const;
export type DisputeOutcome = (typeof DISPUTE_OUTCOMES)[number];

// Kết luận của admin cho TỪNG cây bị khiếu nại:
// NOT_AT_FAULT vườn không lỗi · SERVICE_FAULT vườn lỗi, chỉ hoàn tiền công cây đó ·
// VALUE_LOST vườn lỗi và cây mất giá trị: hoàn tiền công + đền trọn mức đền.
export const DISPUTE_VERDICTS = [
  'NOT_AT_FAULT',
  'SERVICE_FAULT',
  'VALUE_LOST',
] as const;
export type DisputeVerdict = (typeof DISPUTE_VERDICTS)[number];

export const DISPUTE_PARTIES = ['CUSTOMER', 'PROVIDER'] as const;
export type DisputeParty = (typeof DISPUTE_PARTIES)[number];

export const DISPUTE_OFFER_STATUSES = [
  'PENDING',
  'ACCEPTED',
  'SUPERSEDED',
] as const;
export type DisputeOfferStatus = (typeof DISPUTE_OFFER_STATUSES)[number];

// Không có đường tắt NEGOTIATING → ADMIN_REVIEW do người bấm: chỉ bộ quét chuyển khi hết 3 ngày.
export const DISPUTE_TRANSITIONS: Record<
  DisputeStatus,
  readonly DisputeStatus[]
> = {
  NEGOTIATING: ['RESOLVED', 'ADMIN_REVIEW'],
  ADMIN_REVIEW: ['RESOLVED'],
  RESOLVED: [],
};

export function canTransitionDispute(
  from: DisputeStatus,
  to: DisputeStatus,
): boolean {
  return DISPUTE_TRANSITIONS[from].includes(to);
}

// Mở 15/11 16:00 → hạn thương lượng 18/11 16:00.
export function negotiationDueAt(openedAt: Date): Date {
  return new Date(openedAt.getTime() + NEGOTIATION_DAYS * DAY_MS);
}

// Chuyển admin 18/11 16:05 → ngày dự kiến có kết quả 23/11 16:05.
export function adminDueAt(escalatedAt: Date): Date {
  return new Date(escalatedAt.getTime() + ADMIN_REVIEW_SOFT_DAYS * DAY_MS);
}

export interface DisputeCapsInput {
  // Giá công chốt lúc nhận cây = giá gói × số cây vườn nhận.
  finalTotal: bigint;
  // Giá các add-on khách ĐÃ TRẢ (chưa gồm 6%).
  paidAddonAmounts: bigint[];
  // Mức đền (protection_cap) của từng cây BỊ KHIẾU NẠI.
  disputedProtectionCaps: bigint[];
  // Số dư sổ bảo đảm của đơn (tiền vườn đã nộp lúc nhận cây; đơn cũ trước khi có tiền bảo đảm → 0).
  securityBalance: bigint;
  // Đơn khách lấy cây về sớm: phần tiền công CHƯA DÙNG (`earlyReturnRefundForOrder`) — lúc chia tiền
  // `settleOrder` tự hoàn phần này cho khách nên nó không còn để thương lượng. Đơn thường: không truyền = 0.
  earlyReturnRefund?: bigint;
}

export interface DisputeCaps {
  // Trần tiền công hoàn (R).
  refundCap: bigint;
  // Trần tiền đền (C).
  compensationCap: bigint;
}

/**
 * Hai trần của một đề nghị thương lượng.
 *   hoàn công ≤ tiền công đang giữ = final_total + Σ add-on đã trả
 *               (đơn khách lấy cây về sớm: final_total − phần chưa dùng = phần công ĐÃ DÙNG, + Σ add-on đã trả)
 *   đền       ≤ min(Σ mức đền của các cây bị khiếu nại, số dư sổ bảo đảm)
 * Đơn mẫu: hoàn công ≤ 400.000 (có add-on 100.000 đã trả thì ≤ 500.000);
 * đền ≤ 3.000.000 khi chỉ khiếu nại cây A, ≤ 3.400.000 khi khiếu nại cả hai.
 * Đơn mẫu khách lấy sớm ngày 10/30 (chưa dùng 266.667): hoàn công ≤ 133.333 (có add-on 100.000 thì ≤ 233.333).
 * Nhờ vậy (phần chưa dùng + đề nghị) không bao giờ vượt tiền công đang giữ → lúc chia tiền không vỡ sổ.
 * Đơn cũ không có tiền bảo đảm (sổ bảo đảm 0) → đền ≤ 0, chỉ thoả thuận được tiền công.
 * Ném RangeError khi số âm hoặc phần chưa dùng lớn hơn giá công chốt.
 */
export function computeDisputeCaps(input: DisputeCapsInput): DisputeCaps {
  const earlyReturnRefund = input.earlyReturnRefund ?? 0n;
  const amounts = [
    input.finalTotal,
    ...input.paidAddonAmounts,
    ...input.disputedProtectionCaps,
    input.securityBalance,
    earlyReturnRefund,
  ];
  if (amounts.some((amount) => amount < 0n)) {
    throw new RangeError('computeDisputeCaps chỉ nhận số không âm');
  }
  if (earlyReturnRefund > input.finalTotal) {
    throw new RangeError(
      'Phần công chưa dùng không được vượt giá công chốt (finalTotal)',
    );
  }
  const sum = (values: bigint[]) =>
    values.reduce((total, value) => total + value, 0n);
  return {
    refundCap:
      input.finalTotal - earlyReturnRefund + sum(input.paidAddonAmounts),
    compensationCap: capCompensation(
      sum(input.disputedProtectionCaps),
      input.securityBalance,
    ),
  };
}

/**
 * Tiền đền chỉ lấy từ sổ bảo đảm của chính đơn đó nên không bao giờ vượt số dư sổ ấy — nền tảng không
 * bù phần thiếu. Đơn có bảo đảm đầy đủ thì số dư ≥ Σ mức đền nên kết quả không đổi
 * (đền 3.000.000, sổ 3.400.000 → 3.000.000). Đơn cũ không có tiền bảo đảm: đền 3.000.000, sổ 0 → 0.
 */
export function capCompensation(
  compensation: bigint,
  securityBalance: bigint,
): bigint {
  if (compensation < 0n || securityBalance < 0n) {
    throw new RangeError('capCompensation chỉ nhận số không âm');
  }
  return compensation < securityBalance ? compensation : securityBalance;
}

export type OfferCheck =
  | 'OK'
  // Số âm (DTO đã chặn chuỗi không phải số nguyên; đây là chốt thứ hai).
  | 'OFFER_INVALID'
  // Cả hai số cùng bằng 0 — muốn thôi thì khách rút khiếu nại.
  | 'OFFER_EMPTY'
  | 'OFFER_EXCEEDS_CAP';

/**
 * Kiểm một đề nghị: hai số nguyên đồng ≥ 0, không cùng bằng 0, không số nào vượt trần của nó.
 * Đơn mẫu khiếu nại cây A: (100.000 ; 1.000.000) OK · (400.001 ; 0) vượt trần công ·
 * (0 ; 3.000.001) vượt trần đền · (0 ; 0) rỗng.
 */
export function checkOffer(
  refund: bigint,
  compensation: bigint,
  caps: DisputeCaps,
): OfferCheck {
  if (refund < 0n || compensation < 0n) return 'OFFER_INVALID';
  if (refund === 0n && compensation === 0n) return 'OFFER_EMPTY';
  if (refund > caps.refundCap || compensation > caps.compensationCap) {
    return 'OFFER_EXCEEDS_CAP';
  }
  return 'OK';
}

export interface VerdictPlant {
  verdict: DisputeVerdict;
  // Mức đền của cây (plants.protection_cap).
  protectionCap: bigint;
  // Tiền bảo đảm khai giá khách đã nộp cho cây này (plants.declared_deposit). Không truyền = 0.
  declaredDeposit?: bigint;
}

// Phần của đơn khách lấy cây về sớm mà việc phân xử cần.
export interface VerdictEarlyReturn {
  // Tiền công ĐÃ DÙNG của cả đơn (chưa gồm add-on).
  used: bigint;
  // Số cây vườn nhận chăm (không tính cây bị từ chối lúc nhận).
  caredPlantCount: number;
}

export interface VerdictRefundInput {
  // Giá gói của 1 cây (base_price_snapshot).
  basePrice: bigint;
  // Chỉ truyền cho đơn khách lấy cây về sớm.
  earlyReturn?: VerdictEarlyReturn | null;
}

// Tóm tắt "đơn lấy sớm" cho việc phân xử — MỘT nguồn cho cả lúc admin xem hồ sơ lẫn lúc bấm phân xử.
export interface EarlyReturnVerdictBasis extends VerdictEarlyReturn {
  // Lúc khách bấm lấy cây về sớm.
  serviceEndAt: Date;
  usedDays: number;
  // Chấm dứt do vườn vi phạm: số ngày các kỳ bỏ lỡ bị trừ và số ngày được trả công (lấy sớm thường: 0 và = usedDays).
  missedDays: number;
  paidDays: number;
  durationDays: number;
  // Tiền công hoàn cho MỖI cây lỗi = floor(đã dùng / số cây đang chăm).
  refundPerPlant: bigint;
}

/**
 * Đơn thường (`serviceEndAt` null) → null. Đơn khách lấy cây về sớm → số ngày đã chăm, tiền công đã dùng và
 * phần hoàn cho mỗi cây lỗi. Chấm dứt do vườn vi phạm, bấm 09:00 08/12 (trừ 6 ngày): 8 / trả 2 · đã dùng 26.666 ·
 * mỗi cây 13.333. Đơn mẫu bấm ngày 10/30, 2 cây đang chăm: 10/30 · đã dùng 133.333 · mỗi cây 66.666.
 * Ném RangeError khi đơn lấy sớm thiếu `careStartedAt` hoặc số cây đang chăm không phải số nguyên dương
 * (dữ liệu hỏng — cùng cách với `earlyReturnRefundForOrder`).
 */
export function earlyReturnVerdictBasis(
  order: EarlyReturnOrder,
  caredPlantCount: number,
): EarlyReturnVerdictBasis | null {
  // Cùng hàm gốc với lúc chia tiền: đơn chấm dứt do vườn vi phạm thì "đã dùng" là phần ĐÃ TRẢ vườn (đã trừ ngày
  // bỏ lỡ) → hoàn công mỗi cây lỗi không bao giờ đẩy tổng hoàn vượt giá công (không vỡ sổ lúc chia).
  const terms = earlyReturnTerms(order);
  if (!terms || !order.serviceEndAt) return null;
  return {
    serviceEndAt: order.serviceEndAt,
    usedDays: terms.usedDays,
    missedDays: terms.missedDays,
    paidDays: terms.paidDays,
    durationDays: terms.durationDays,
    used: terms.used,
    caredPlantCount,
    refundPerPlant: perPlantUsedPortion(terms.used, caredPlantCount),
  };
}

/**
 * Tiền công hoàn cho MỖI cây vườn có lỗi khi admin phân xử.
 *   Đơn thường                → trọn giá gói của cây (200.000) — như trước giờ.
 *   Đơn khách lấy cây về sớm → phần công ĐÃ DÙNG của cây đó = floor(đã dùng / số cây đang chăm); phần chưa
 *                              dùng đã được `settleOrder` hoàn riêng nên không hoàn lần hai.
 * Đơn mẫu lấy sớm ngày 10/30: 133.333 / 2 = 66.666. Ném RangeError khi số âm / số cây không hợp lệ.
 * Phần lẻ của phép chia (1 đồng ở đơn mẫu) chỉ được hoàn khi MỌI cây đang chăm đều lỗi — `computeVerdictAmounts`.
 */
export function verdictRefundPerPlant(input: VerdictRefundInput): bigint {
  if (input.basePrice < 0n) {
    throw new RangeError('verdictRefundPerPlant chỉ nhận số không âm');
  }
  if (!input.earlyReturn) {
    return input.basePrice;
  }
  return perPlantUsedPortion(
    input.earlyReturn.used,
    input.earlyReturn.caredPlantCount,
  );
}

export interface VerdictAmounts {
  // R — tiền công hoàn = Σ tiền công của các cây vườn có lỗi (SERVICE_FAULT hoặc VALUE_LOST):
  // đơn thường là giá gói của cây, đơn trả sớm là phần công đã dùng của cây (xem verdictRefundPerPlant).
  refund: bigint;
  // C — tiền đền = Σ mức đền của các cây VALUE_LOST.
  compensation: bigint;
  // Mọi cây bị khiếu nại đều không lỗi = khách khiếu nại sai → ghi một lần thua.
  allNotAtFault: boolean;
  // Tiền bảo đảm khai giá của khách chuyển sang vườn = Σ declared_deposit các cây NOT_AT_FAULT
  // (tính theo TỪNG cây, không cần mọi cây đều không lỗi).
  declaredForfeit: bigint;
}

/**
 * Admin chỉ kết luận từng cây, hệ thống tự ra tiền. Add-on không vào phần admin xử.
 * Đơn mẫu, khiếu nại cây A: NOT_AT_FAULT → R 0, C 0 · SERVICE_FAULT → R 200.000, C 0 ·
 * VALUE_LOST → R 200.000, C 3.000.000. Cả hai cây VALUE_LOST → R 400.000, C 3.400.000.
 * Khách đã nộp 300.000 tiền bảo đảm khai giá cho cây A: NOT_AT_FAULT → 300.000 sang vườn;
 * SERVICE_FAULT / VALUE_LOST → 0 (trả đủ cho khách).
 * `refundPerPlant` = tiền công hoàn cho mỗi cây lỗi, lấy từ `verdictRefundPerPlant`: đơn thường là giá gói
 * (200.000), đơn khách lấy sớm ngày 10/30 là 66.666 → cây A VALUE_LOST: R 66.666, C 3.000.000
 * (cộng phần chưa dùng 266.667 lúc chia: khách 353.333 + 3.000.000 · vườn 118.667 + 400.000 · nền tảng 12.000).
 * Đơn khách lấy sớm phải truyền thêm `earlyReturn` (cùng số đã đưa cho `verdictRefundPerPlant`): khi MỌI cây
 * đang chăm đều lỗi thì R = trọn phần công đã dùng chứ không phải số cây × phần mỗi cây — phép chia nguyên
 * làm rơi phần lẻ (2 × 66.666 = 133.332), vườn sẽ giữ 1 đồng tiền công dù không cây nào được chăm đúng.
 * Đơn mẫu ngày 10/30, cả hai cây lỗi: R 133.333 → cộng phần chưa dùng 266.667 = trọn 400.000
 * (khách 424.000 · vườn 60.000 phí lấy cây · nền tảng 0). Chỉ 1/2 cây lỗi vẫn là 66.666 như trên.
 * Ném RangeError khi số âm, hoặc số cây lỗi nhiều hơn số cây đang chăm.
 */
export function computeVerdictAmounts(
  plants: VerdictPlant[],
  refundPerPlant: bigint,
  earlyReturn?: VerdictEarlyReturn | null,
): VerdictAmounts {
  if (
    refundPerPlant < 0n ||
    plants.some(
      (plant) => plant.protectionCap < 0n || (plant.declaredDeposit ?? 0n) < 0n,
    )
  ) {
    throw new RangeError('computeVerdictAmounts chỉ nhận số không âm');
  }
  let faultyCount = 0;
  let compensation = 0n;
  let declaredForfeit = 0n;
  for (const plant of plants) {
    if (plant.verdict === 'NOT_AT_FAULT') {
      declaredForfeit += plant.declaredDeposit ?? 0n;
      continue;
    }
    faultyCount += 1;
    if (plant.verdict === 'VALUE_LOST') {
      compensation += plant.protectionCap;
    }
  }
  let refund = BigInt(faultyCount) * refundPerPlant;
  if (earlyReturn) {
    if (
      earlyReturn.used < 0n ||
      !Number.isInteger(earlyReturn.caredPlantCount) ||
      earlyReturn.caredPlantCount <= 0
    ) {
      throw new RangeError(
        'computeVerdictAmounts nhận đơn lấy sớm không hợp lệ',
      );
    }
    if (faultyCount > earlyReturn.caredPlantCount) {
      throw new RangeError('Số cây lỗi không được vượt số cây đang chăm');
    }
    // Mọi cây đang chăm đều lỗi → hoàn trọn phần công đã dùng (không để phần lẻ của phép chia ở lại vườn).
    if (faultyCount === earlyReturn.caredPlantCount) {
      refund = earlyReturn.used;
    }
  }
  return {
    refund,
    compensation,
    declaredForfeit,
    allNotAtFault:
      plants.length > 0 &&
      plants.every((plant) => plant.verdict === 'NOT_AT_FAULT'),
  };
}

/**
 * Dòng "anh/chị nhận tổng cộng" app hiện cho khách = R + HALF_UP(6% × R) + C.
 * Tiền công hoàn lấy từ sổ đơn kèm 6% tương ứng (nền tảng không thu phí trên phần đó); tiền đền lấy từ
 * sổ bảo đảm, không dính phí. Ví dụ R 100.000, C 1.000.000 → 106.000 + 1.000.000 = 1.106.000.
 * (Chặn "6% hoàn không vượt phí đã thu" do hàm chia tiền lo — settlement.ts; với R ≤ trần thì chỉ lệch
 * tối đa vài đồng làm tròn.)
 * Đơn khách lấy cây về sớm KHÔNG dùng hàm này — xem `customerReceivesOnEarlyReturn`.
 */
export function customerReceives(refund: bigint, compensation: bigint): bigint {
  return refund + halfUpPercent(refund, CUSTOMER_FEE_PERCENT) + compensation;
}

export interface EarlyReturnReceivesInput {
  // Đầu vào chia tiền của đơn — cùng nguồn với `settleOrder` (`loadSettlementSource`).
  settlement: Pick<
    OrderSettlementInput,
    | 'packagePaid'
    | 'packageFeeCollected'
    | 'finalTotal'
    | 'addons'
    | 'pickupFee'
  >;
  // Phần công chưa dùng `settleOrder` tự hoàn (`earlyReturnRefundForOrder`).
  earlyReturnRefund: bigint;
  // R, C của đề nghị / kết quả tranh chấp.
  refund: bigint;
  compensation: bigint;
}

/**
 * Dòng "anh/chị nhận tổng cộng" của một đề nghị / kết quả tranh chấp trên ĐƠN KHÁCH LẤY CÂY VỀ SỚM
 * = phần khách nhận THÊM nhờ tranh chấp, đúng tới từng đồng với bút toán thật.
 * Lúc chia tiền `settleOrder` gộp phần chưa dùng + R của tranh chấp vào MỘT dòng REFUND và làm tròn 6% MỘT lần
 * trên tổng; tính riêng 6% của R rồi cộng (như `customerReceives`) có thể lệch 1 đồng. Nên ở đây chia thử hai
 * lần bằng chính `computeDisputeSettlement` rồi trừ nhau: (có tranh chấp) − (chỉ lấy sớm), cộng tiền đền.
 * Đơn mẫu lấy sớm ngày 10/30 (chưa dùng 266.667 → khách đằng nào cũng nhận 282.667), đề nghị R 100.008:
 *   chia thật 366.675 + 6% (22.000,5 → 22.001) = 388.676 → dòng này = 388.676 − 282.667 = 106.009
 *   (công thức cũ ra 100.008 + 6.000 = 106.008 → cộng với 282.667 thành 388.675, lệch 1 đồng).
 * R 66.666, C 3.000.000 → 70.666 + 3.000.000 = 3.070.666 (không lệch, giống công thức cũ).
 * Ném RangeError như hàm chia tiền (số âm, R vượt tiền công đang giữ…).
 */
export function customerReceivesOnEarlyReturn(
  input: EarlyReturnReceivesInput,
): bigint {
  if (input.compensation < 0n || input.refund < 0n) {
    throw new RangeError('customerReceivesOnEarlyReturn chỉ nhận số không âm');
  }
  const { packagePaid, packageFeeCollected, finalTotal, addons, pickupFee } =
    input.settlement;
  const settle = (refund: bigint) =>
    computeDisputeSettlement({
      packagePaid,
      packageFeeCollected,
      finalTotal,
      addons,
      pickupFee,
      refund,
    }).customerRefund;
  return (
    settle(input.earlyReturnRefund + input.refund) -
    settle(input.earlyReturnRefund) +
    input.compensation
  );
}
