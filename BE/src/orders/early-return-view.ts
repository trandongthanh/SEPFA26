import type { EntityManager } from 'typeorm';
import { CareReport } from '../care-reports/entities/care-report.entity';
import type { PaymentComponent } from '../payments/entities/payment-component.entity';
import { escrowBalance } from '../payments/escrow-balance';
import { loadSettlementSource } from '../payments/settle-order';
import { computeDisputeSettlement } from '../payments/settlement';
import { hasMonitoringRules } from '../providers/care-plan';
import { orderLaborTerms, previewEarlyReturn } from './early-return';
import { AddonProposal } from './entities/addon-proposal.entity';
import type { ServiceOrder } from './entities/service-order.entity';
import type { OrderStatus } from './order-status';
import { providerFaultStatus } from './provider-fault';
import { EARLY_RETURN_DUE_MS } from './return-deadlines';

/**
 * Các khối TIỀN cho màn hình của luồng "khách lấy cây về sớm" / "khách bỏ cây" — chỉ ĐỌC và tính thử, không ghi gì.
 * Mọi số đi qua đúng hàm chia tiền thật (`computeDisputeSettlement`) với đúng nguồn `settleOrder` đọc
 * (`loadSettlementSource`: dòng hoá đơn khách đã trả + sổ ký quỹ) nên số xem trước khớp số chia thật.
 * Chỉ nhận `manager` (không DI) để gọi được cả ngoài lẫn trong transaction. Tiền trả ra là chuỗi đồng.
 *
 * Đơn mẫu 2 cây × 200.000, gói 30 ngày, phí 6% đã thu 24.000, phí lấy cây 60.000 (sổ đơn 484.000),
 * cây A khai giá (sổ khai giá 300.000), tiền bảo đảm của vườn 3.400.000, bắt đầu chăm 08:00 01/12.
 */

// Các số dùng chung cho khối xem trước và khối đã bấm.
// Luôn đúng: refundAmount + feeRefund + pickupFeeRefunded = customerReceives.
export interface EarlyReturnAmountsView {
  // CUSTOMER_EARLY = khách lấy cây về sớm; PROVIDER_FAULT = khách chấm dứt do vườn bỏ báo cáo kỳ.
  reason: 'CUSTOMER_EARLY' | 'PROVIDER_FAULT';
  // Số ngày đã chăm (khối 24 giờ từ lúc bắt đầu chăm, phần lẻ tính 1 ngày).
  usedDays: number;
  // Số ngày các kỳ bỏ lỡ bị trừ (lấy sớm thường: 0) và số ngày vườn được trả công = max(0, usedDays − missedDays).
  missedDaysDeducted: number;
  paidDays: number;
  durationDays: number;
  // Tiền công phần vườn được trả (chưa gồm add-on).
  usedAmount: string;
  // Tiền công phần chưa dùng — hoàn khách lúc đơn hoàn tất.
  refundAmount: string;
  // Phí dịch vụ 6% hoàn kèm phần chưa dùng.
  feeRefund: string;
  // Phí lấy cây khách nhận lại (chỉ PROVIDER_FAULT, lấy sớm thường "0").
  pickupFeeRefunded: string;
  // Khách nhận thêm NHỜ lấy sớm / chấm dứt = refundAmount + feeRefund + pickupFeeRefunded.
  customerReceives: string;
}

// Khối `earlyReturnPreview` của GET /orders/:orderId (chỉ khách, chỉ khi bấm được).
export interface EarlyReturnPreviewView extends EarlyReturnAmountsView {
  // Tiền bảo đảm khai giá sẽ trả lại khách khi đơn xong (không khai giá → "0").
  declaredDepositReturned: string;
  // Hạn vườn chốt biên bản trả NẾU khách bấm ngay bây giờ (bây giờ + 24 giờ).
  returnDueAt: Date;
  // Add-on khách đã trả tiền mà vườn chưa báo xong — khách phải chọn Giữ / Huỷ cho từng cái.
  paidAddons: EarlyReturnPaidAddonView[];
}

export interface EarlyReturnPaidAddonView {
  addonId: string;
  title: string;
  // Số khách đã trả cho add-on = giá + phí 6% (chọn Huỷ thì nhận lại đúng số này).
  amount: string;
}

// Khối `earlyReturn` của GET /orders/:orderId (cả hai bên, sau khi khách đã bấm).
export interface EarlyReturnView extends EarlyReturnAmountsView {
  // Lúc khách bấm = service_end_at.
  requestedAt: Date;
}

// Khối `settlementPreview` của hồ sơ Admin xét bỏ cây: mỗi bên nhận bao nhiêu nếu đơn kết thúc ngay bây giờ.
export interface SettlementPreviewView {
  // Sổ đơn → khách: phần công chưa dùng (đơn trả sớm) + phần cây bị từ chối lúc nhận, kèm 6% tương ứng,
  // + trọn tiền các add-on đã trả mà vườn chưa làm (giá + 6%).
  customerReceives: string;
  // Sổ đơn → vườn: tiền công còn lại − 12% + phí lấy cây.
  providerReceives: string;
  platformFee: string;
  // Sổ khai giá → khách (trả đủ).
  declaredDepositReturned: string;
  // Sổ bảo đảm → vườn (trả đủ, không có đền).
  securityDepositReturned: string;
}

interface AmountsOptions {
  // Trạng thái dòng hoá đơn được đọc: trước khi chia tiền là PAID, đơn đã chia thì dòng đã sang RELEASED.
  statuses: readonly PaymentComponent['status'][];
  // Add-on khách đã trả mà vườn chưa làm — không tính là việc đã làm (khách sẽ chọn giữ / huỷ).
  excludeAddonIds: ReadonlySet<string>;
}

/**
 * Số của việc lấy sớm tại mốc `at`. `feeRefund` / `customerReceives` là phần CHÊNH so với không lấy sớm
 * (chia thử hai lần bằng cùng công thức rồi trừ nhau) — đơn có cây bị từ chối lúc nhận thì khoản hoàn của
 * cây đó (đằng nào khách cũng nhận) không lẫn vào đây, và ba số luôn cộng khớp nhau.
 *
 * Đơn KHÔNG có dòng PACKAGE_PRICE trong `statuses`: `loadSettlementSource` coi phí 6% đã thu của gói = 0 nên
 * `feeRefund` ra "0" (chặn "6% hoàn không vượt phí đã thu"). Đã rà: chỉ gặp ở dữ liệu rất cũ (đơn tạo trước khi
 * có bảng hoá đơn) — đơn tới được IN_CARE luôn có dòng gói PAID; `settleOrder` chuyển nó sang RELEASED và khối
 * đã bấm đọc cả RELEASED; dòng gói chỉ thành REFUNDED / CANCELLED ở đơn huỷ TRƯỚC kỳ chăm (không bao giờ có
 * `serviceEndAt`). Với đơn cũ đó "0" vẫn là số đúng: `settleOrder` đọc cùng nguồn nên bút toán thật cũng không
 * hoàn đồng phí nào → cố ý không vá ở đây.
 */
async function loadEarlyReturnAmounts(
  manager: EntityManager,
  order: ServiceOrder,
  careStartedAt: Date,
  at: Date,
  options: AmountsOptions,
  // Khác null = chấm dứt do vườn vi phạm: tổng ngày các kỳ bỏ lỡ (trừ khỏi ngày trả công + phí lấy cây về khách).
  faultMissedDays: number | null,
): Promise<EarlyReturnAmountsView> {
  const source = await loadSettlementSource(manager, order, options.statuses);
  const addons = source.addonComponents
    .filter(
      (component) =>
        !component.addonId || !options.excludeAddonIds.has(component.addonId),
    )
    .map((component) => ({
      amount: BigInt(component.amount),
      customerFee: BigInt(component.customerFee),
    }));
  // Hàm gốc ngày-cây với cây thật của đơn, giả định dừng lúc `at` (đã bấm: at = serviceEndAt → đúng số chia thật).
  const labor = orderLaborTerms({
    ...source.laborInput,
    careStartedAt,
    serviceEndAt: at,
    faultMissedDays,
  });
  const preview = previewEarlyReturn({
    packagePaid: source.input.packagePaid,
    packageFeeCollected: source.input.packageFeeCollected,
    finalTotal: source.input.finalTotal,
    addons,
    pickupFee: source.input.pickupFee,
    careStartedAt,
    at,
    durationDays: order.durationDaysSnapshot,
    faultMissedDays,
    labor,
  });
  // Cùng đơn nhưng KHÔNG lấy sớm (R = 0, phí lấy cây về vườn): phần khách đằng nào cũng nhận (cây bị từ chối lúc nhận + 6%).
  const baseline = computeDisputeSettlement({
    packagePaid: source.input.packagePaid,
    packageFeeCollected: source.input.packageFeeCollected,
    finalTotal: source.input.finalTotal,
    addons,
    pickupFee: source.input.pickupFee,
  });
  return {
    reason: faultMissedDays === null ? 'CUSTOMER_EARLY' : 'PROVIDER_FAULT',
    usedDays: preview.usedDays,
    missedDaysDeducted: preview.missedDays,
    paidDays: preview.paidDays,
    durationDays: preview.durationDays,
    usedAmount: preview.usedAmount.toString(),
    refundAmount: preview.refundAmount.toString(),
    feeRefund: (preview.feeRefund - baseline.customerFeeRefund).toString(),
    pickupFeeRefunded: preview.pickupFeeRefunded.toString(),
    customerReceives: (
      preview.customerReceives - baseline.customerRefund
    ).toString(),
  };
}

// Add-on khách đã trả tiền mà vườn chưa báo xong (PAID; báo xong là DONE) — cũ nhất trước.
function loadUndoneAddons(
  manager: EntityManager,
  orderId: string,
): Promise<AddonProposal[]> {
  return manager.find(AddonProposal, {
    where: { serviceOrderId: orderId, status: 'PAID' },
    order: { createdAt: 'ASC' },
  });
}

/**
 * "Bấm lấy cây về sớm BÂY GIỜ thì nhận lại bao nhiêu" cho màn chi tiết đơn của KHÁCH.
 * Trả null khi khách không bấm được (đúng các điều kiện của POST /orders/:orderId/early-return): đơn không
 * IN_CARE, đã bấm rồi, đã tới hạn chăm, đã có lần vườn báo vắng; hoặc không tính được (sổ / dữ liệu lệch) —
 * không làm hỏng cả màn chi tiết (cùng cách với previewCancel).
 * Add-on đã trả mà vườn chưa làm KHÔNG tính vào số xem trước: liệt kê ở `paidAddons` để khách chọn Giữ / Huỷ.
 * Đơn mẫu mở màn 14:00 10/12: 10/30 ngày · đã dùng 133.333 · chưa dùng 266.667 · phí hoàn 16.000 ·
 * khách nhận 282.667 · khai giá trả lại 300.000 · hạn vườn trả 14:00 11/12.
 * Mở màn 09:00 30/12 (24 giờ cuối): 30/30 ngày, refundAmount "0" — vẫn trả khối này (vẫn cho bấm).
 * Số tính tại `now`; khách bấm muộn hơn mà sang khối 24 giờ kế thì số ngày tăng 1.
 */
export async function buildEarlyReturnPreview(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<EarlyReturnPreviewView | null> {
  if (
    order.status !== 'IN_CARE' ||
    order.serviceEndAt !== null ||
    order.customerAbsentCount > 0 ||
    !order.careStartedAt ||
    !order.careDueAt ||
    now.getTime() >= order.careDueAt.getTime()
  ) {
    return null;
  }
  try {
    const undone = await loadUndoneAddons(manager, order.id);
    const amounts = await loadEarlyReturnAmounts(
      manager,
      order,
      order.careStartedAt,
      now,
      {
        statuses: ['PAID'],
        excludeAddonIds: new Set(undone.map((proposal) => proposal.id)),
      },
      null,
    );
    const declaredBalance = await escrowBalance(manager, order.id, 'DECLARED');
    return {
      ...amounts,
      declaredDepositReturned: declaredBalance.toString(),
      returnDueAt: new Date(now.getTime() + EARLY_RETURN_DUE_MS),
      paidAddons: undone.map((proposal) => ({
        addonId: proposal.id,
        title: proposal.title,
        amount: (
          BigInt(proposal.price) + BigInt(proposal.customerFee)
        ).toString(),
      })),
    };
  } catch {
    return null;
  }
}

// Khối `providerFaultPreview` của GET /orders/:orderId (chỉ khách, chỉ khi bấm "chấm dứt do vườn vi phạm" được).
export interface ProviderFaultPreviewView extends EarlyReturnPreviewView {
  // Số ngày của chuỗi kỳ bỏ lỡ liên tiếp hiện tại (≥ 6 mới có khối này).
  missedRunDays: number;
}

/**
 * "Bấm chấm dứt do vườn vi phạm BÂY GIỜ thì nhận lại bao nhiêu" — cùng điều kiện với
 * POST /orders/:orderId/provider-fault-termination (đơn IN_CARE có luật giám sát, chưa lấy sớm, chưa có lần vắng,
 * chuỗi kỳ bỏ lỡ liên tiếp ≥ 6 ngày — KHÔNG chặn hạn chăm). Không đủ / không tính được → null.
 * Đơn mẫu mở màn 09:00 08/12 (bỏ kỳ 1 + 2): 8 ngày · trừ 6 · trả 2 · đã dùng 26.666 · chưa dùng 373.334 ·
 * phí hoàn 22.400 · phí lấy cây 60.000 · khách nhận 455.734 · hạn vườn trả 09:00 09/12.
 * Khối `earlyReturnPreview` (lấy sớm thường) có thể cùng khác null: FE nên ưu tiên nút này — bấm lấy sớm thường
 * trước thì mất quyền chấm dứt do vườn.
 */
export async function buildProviderFaultPreview(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<ProviderFaultPreviewView | null> {
  const careStartedAt = order.careStartedAt;
  if (
    order.status !== 'IN_CARE' ||
    order.serviceEndAt !== null ||
    order.customerAbsentCount > 0 ||
    !careStartedAt ||
    !hasMonitoringRules(order.packageSnapshot)
  ) {
    return null;
  }
  try {
    const submitted = await manager.find(CareReport, {
      where: { serviceOrderId: order.id },
      select: { periodIndex: true },
    });
    const status = providerFaultStatus({
      durationDays: order.durationDaysSnapshot,
      reportFrequencyDays: order.reportFrequencySnapshot,
      careStartedAt,
      now,
      submittedPeriods: submitted.map((report) => report.periodIndex),
    });
    if (!status.eligible) {
      return null;
    }
    const undone = await loadUndoneAddons(manager, order.id);
    const amounts = await loadEarlyReturnAmounts(
      manager,
      order,
      careStartedAt,
      now,
      {
        statuses: ['PAID'],
        excludeAddonIds: new Set(undone.map((proposal) => proposal.id)),
      },
      status.missedDaysTotal,
    );
    const declaredBalance = await escrowBalance(manager, order.id, 'DECLARED');
    return {
      ...amounts,
      missedRunDays: status.missedRunDays,
      declaredDepositReturned: declaredBalance.toString(),
      returnDueAt: new Date(now.getTime() + EARLY_RETURN_DUE_MS),
      paidAddons: undone.map((proposal) => ({
        addonId: proposal.id,
        title: proposal.title,
        amount: (
          BigInt(proposal.price) + BigInt(proposal.customerFee)
        ).toString(),
      })),
    };
  } catch {
    return null;
  }
}

/**
 * Khối `earlyReturn` — khách ĐÃ bấm lấy sớm (cả hai bên xem được). Chưa bấm (`serviceEndAt` null) → null.
 * Số tính tại đúng mốc khách bấm nên đứng yên từ lúc bấm tới sau khi đơn đã chia tiền (đọc cả dòng hoá đơn
 * RELEASED). Đây là phần hoàn THEO CÔNG THỨC lấy sớm; nếu sau đó có tranh chấp thì tiền hoàn thêm nằm ở
 * khối tranh chấp / `settlement.refundAmount`, không cộng vào đây.
 * Đơn mẫu bấm 14:00 10/12: requestedAt 14:00 10/12 · 10/30 · 133.333 · 266.667 · 16.000 · 282.667.
 * Không tính được (dữ liệu lệch, vd thiếu careStartedAt) → null, không làm hỏng màn chi tiết.
 */
export async function buildEarlyReturnView(
  manager: EntityManager,
  order: ServiceOrder,
): Promise<EarlyReturnView | null> {
  if (!order.serviceEndAt || !order.careStartedAt) {
    return null;
  }
  try {
    const amounts = await loadEarlyReturnAmounts(
      manager,
      order,
      order.careStartedAt,
      order.serviceEndAt,
      { statuses: ['PAID', 'RELEASED'], excludeAddonIds: new Set() },
      order.faultMissedDays ?? null,
    );
    return { requestedAt: order.serviceEndAt, ...amounts };
  } catch {
    return null;
  }
}

// Các trạng thái đơn còn tiền chờ chia (đã vào kỳ chăm, chưa COMPLETED).
const SETTLEABLE_STATUSES: readonly OrderStatus[] = [
  'IN_CARE',
  'RETURN_IN_PROGRESS',
  'RETURN_AWAITING_CONFIRM',
  'DISPUTED',
];

/**
 * "Đơn kết thúc NGAY BÂY GIỜ thì mỗi bên nhận bao nhiêu" — cho hồ sơ Admin xét "khách bỏ cây", dùng được cho cả
 * đơn thường lẫn đơn khách đã bấm lấy sớm. Tính đúng như lúc Admin bấm thật: add-on đã trả mà vườn chưa làm
 * được hoàn trọn cho khách (giá + 6%), phần còn lại chia bằng công thức của `settleOrder` (đơn trả sớm tự cộng
 * phần công chưa dùng; không có hoàn / đền của tranh chấp).
 * Đơn mẫu, khách đã bấm lấy sớm ngày 10/30: khách 282.667 · vườn 177.333 · nền tảng 24.000 ·
 * khai giá trả khách 300.000 · bảo đảm trả vườn 3.400.000.
 * Đơn mẫu thường (không lấy sớm): khách 0 · vườn 412.000 · nền tảng 72.000.
 * Thêm add-on 100.000 đã trả chưa làm: khách +106.000, vườn và nền tảng không đổi.
 * Trả null khi đơn không còn tiền chờ chia (chưa vào kỳ chăm / đã COMPLETED / đã huỷ) hoặc sổ lệch không
 * tính được. `_now` giữ chỗ cho chữ ký chung: phần hoàn của đơn trả sớm tính tới lúc khách bấm, không phải
 * lúc xem.
 */
export async function buildSettlementPreview(
  manager: EntityManager,
  order: ServiceOrder,
  _now: Date,
): Promise<SettlementPreviewView | null> {
  if (!SETTLEABLE_STATUSES.includes(order.status)) {
    return null;
  }
  try {
    const undone = await loadUndoneAddons(manager, order.id);
    const undoneIds = new Set(undone.map((proposal) => proposal.id));
    const undoneRefund = undone.reduce(
      (sum, proposal) =>
        sum + BigInt(proposal.price) + BigInt(proposal.customerFee),
      0n,
    );
    const source = await loadSettlementSource(manager, order);
    const settlement = computeDisputeSettlement({
      ...source.input,
      addons: source.addonComponents
        .filter(
          (component) =>
            !component.addonId || !undoneIds.has(component.addonId),
        )
        .map((component) => ({
          amount: BigInt(component.amount),
          customerFee: BigInt(component.customerFee),
        })),
      refund: source.labor.refund,
    });
    // Cùng chốt với settleOrder (ESCROW_BALANCE_INSUFFICIENT): sổ đơn không đủ tiền để chia → không đưa số ảo.
    const orderBalance = await escrowBalance(manager, order.id, 'ORDER');
    if (settlement.totalPaid + undoneRefund > orderBalance) {
      return null;
    }
    const declaredBalance = await escrowBalance(manager, order.id, 'DECLARED');
    return {
      customerReceives: (settlement.customerRefund + undoneRefund).toString(),
      providerReceives: settlement.providerReceives.toString(),
      platformFee: settlement.platformFee.toString(),
      declaredDepositReturned: declaredBalance.toString(),
      securityDepositReturned: settlement.securityReturn.toString(),
    };
  } catch {
    return null;
  }
}
