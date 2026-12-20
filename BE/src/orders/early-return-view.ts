import type { EntityManager } from 'typeorm';
import { CareReport } from '../care-reports/entities/care-report.entity';
import type { PaymentComponent } from '../payments/entities/payment-component.entity';
import { escrowBalance } from '../payments/escrow-balance';
import {
  type LaborFacts,
  loadOrderLabor,
  loadSettlementSource,
} from '../payments/settle-order';
import { computeDisputeSettlement } from '../payments/settlement';
import { hasMonitoringRules } from '../providers/care-plan';
import { type OrderLaborTerms, previewEarlyReturn } from './early-return';
import { AddonProposal } from './entities/addon-proposal.entity';
import type { ServiceOrder } from './entities/service-order.entity';
import type { ExitReason, GapReason, PendingAs } from './labor-facts';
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

// Một khoảng ô không trả công của một cây (đã cắt trong 1..usedDays).
export interface LaborGapView {
  fromDay: number;
  toDay: number;
  // MISSED_REPORT = vườn bỏ báo cáo kỳ (mọi cây) · CARE_FEEDBACK_FAULT = phản ánh báo cáo kỳ thành lỗi vườn (đúng cây).
  reason: GapReason;
  periodIndex: number;
  // Phản ánh gây ra khoảng này (MISSED_REPORT → null).
  feedbackId: string | null;
}

export interface LaborPlantView {
  plantId: string;
  paidDays: number;
  unpaidDays: number;
  // Công của riêng cây — Admin phán cây này lỗi thì hoàn đúng số này.
  usedAmount: string;
  gaps: LaborGapView[];
}

// Khối `labor` — lịch ô (cây, ngày) của đơn: ở gốc GET /orders/:orderId (từ lúc đang chăm), 2 khối xem trước,
// khối `earlyReturn`, và `order.labor` của màn Admin tranh chấp.
export interface LaborView {
  usedDays: number;
  durationDays: number;
  plantCount: number;
  // Số ô ✓.
  paidPlantDays: number;
  // durationDays × plantCount.
  totalPlantDays: number;
  // Tiền công vườn được trả.
  usedAmount: string;
  // Công chốt − usedAmount (tự hoàn khách).
  autoRefund: string;
  pickupFeeToCustomer: boolean;
  plants: LaborPlantView[];
}

/** Kết quả hàm gốc + sự việc → khối `labor` (khoảng gạch cắt theo ngày đã chăm, theo thứ tự ngày). */
export function toLaborView(
  labor: OrderLaborTerms,
  facts: Pick<LaborFacts, 'orderGaps' | 'plantGaps'>,
): LaborView {
  const clip = (
    fromDay: number,
    toDay: number | null,
  ): { fromDay: number; toDay: number } | null => {
    const to = Math.min(toDay ?? labor.usedDays, labor.usedDays);
    return fromDay > to ? null : { fromDay, toDay: to };
  };
  return {
    usedDays: labor.usedDays,
    durationDays: labor.durationDays,
    plantCount: labor.plantCount,
    paidPlantDays: labor.paidPlantDays,
    totalPlantDays: labor.durationDays * labor.plantCount,
    usedAmount: labor.used.toString(),
    autoRefund: labor.refund.toString(),
    pickupFeeToCustomer: labor.pickupFeeToCustomer,
    plants: labor.plants.map((plant) => {
      const gaps: LaborGapView[] = [];
      for (const gap of facts.orderGaps) {
        const range = clip(gap.fromDay, gap.toDay);
        if (range) {
          gaps.push({
            ...range,
            reason: 'MISSED_REPORT',
            periodIndex: gap.periodIndex,
            feedbackId: null,
          });
        }
      }
      for (const gap of facts.plantGaps) {
        const range =
          gap.plantId === plant.plantId && clip(gap.fromDay, gap.toDay);
        if (range) {
          gaps.push({
            ...range,
            reason: 'CARE_FEEDBACK_FAULT',
            periodIndex: gap.periodIndex,
            feedbackId: gap.feedbackId,
          });
        }
      }
      gaps.sort((a, b) => a.fromDay - b.fromDay || a.toDay - b.toDay);
      return {
        plantId: plant.plantId,
        paidDays: plant.paidDays,
        unpaidDays: plant.unpaidDays,
        usedAmount: plant.used.toString(),
        gaps,
      };
    }),
  };
}

// Phần số tiền "nếu dòng phản ánh đang chờ thành lỗi vườn" (cùng hình dạng số của khối chính).
export interface IfFaultAmountsView {
  usedAmount: string;
  refundAmount: string;
  feeRefund: string;
  pickupFeeRefunded: string;
  customerReceives: string;
  customerTotalRefund: string;
}

// Các số dùng chung cho khối xem trước và khối đã bấm.
// Luôn đúng: refundAmount + feeRefund + pickupFeeRefunded = customerReceives.
export interface EarlyReturnAmountsView {
  // CUSTOMER_EARLY = lấy về thường; PROVIDER_FAULT = lấy về qua cửa "vườn có lỗi" (bỏ báo cáo / phản ánh).
  reason: 'CUSTOMER_EARLY' | 'PROVIDER_FAULT';
  // Lý do cửa mở (rỗng = lấy về thường), thứ tự cố định: MISSED_REPORTS trước.
  reasons: ExitReason[];
  // Số ngày đã chăm U (khối 24 giờ từ lúc bắt đầu chăm, phần lẻ tính 1 ngày).
  usedDays: number;
  // Số ngày bị gạch cho MỌI cây (kỳ bỏ lỡ — đơn đặt từ mốc 19/12 thì cả lấy về thường, đơn trước mốc chỉ khi qua
  // cửa) và usedDays − missedDaysDeducted (chưa trừ ô gạch riêng từng cây — số đúng từng cây ở `labor.plants`).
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
  // Tổng khách nhận lại từ tiền đơn nếu đơn kết thúc với sự việc hiện tại (gồm phần cây bị từ chối lúc nhận).
  customerTotalRefund: string;
  // Còn dòng phản ánh chờ vườn trả lời / chờ Admin → số chính tính như "không lỗi", `ifFault` = nếu là lỗi.
  pendingFeedback: boolean;
  ifFault: IfFaultAmountsView | null;
  labor: LaborView;
}

// Khối `earlyReturnPreview` của GET /orders/:orderId (chỉ khách, chỉ khi bấm được).
export interface EarlyReturnPreviewView extends EarlyReturnAmountsView {
  // Hạn muộn nhất còn lấy về vì phản ánh (min(F + 48 giờ, hạn chăm)); không có → null.
  feedbackExitUntil: Date | null;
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
  // Lúc lần lấy về được tính là qua cửa "vườn có lỗi" (service_orders.fault_exit_at); lấy về thường → null.
  faultExitAt: Date | null;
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
  // Còn dòng phản ánh chờ phán → Admin chốt bỏ cây sẽ bị 409 CARE_FEEDBACK_PENDING; số trên tính như "không lỗi".
  pendingFeedback: boolean;
}

interface AmountsOptions {
  // Trạng thái dòng hoá đơn được đọc: trước khi chia tiền là PAID, đơn đã chia thì dòng đã sang RELEASED.
  statuses: readonly PaymentComponent['status'][];
  // Add-on khách đã trả mà vườn chưa làm — không tính là việc đã làm (khách sẽ chọn giữ / huỷ).
  excludeAddonIds: ReadonlySet<string>;
  // MỘT `now` cho một yêu cầu (dòng im lặng quá hạn, hạn Admin).
  now: Date;
}

interface ComputedAmounts {
  amounts: Omit<
    EarlyReturnAmountsView,
    'pendingFeedback' | 'ifFault' | 'labor'
  >;
  labor: LaborView;
  facts: LaborFacts;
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
  // Lúc lấy về: đã bấm = serviceEndAt; xem trước = T giả định (bây giờ).
  at: Date,
  options: AmountsOptions,
): Promise<EarlyReturnAmountsView> {
  // Số chính: dòng chờ coi như KHÔNG lỗi; còn dòng chờ thì thêm khối "nếu là lỗi".
  const main = await computeAmounts(
    manager,
    order,
    careStartedAt,
    at,
    options,
    'NOT_FAULT',
  );
  const pendingFeedback = main.facts.hasPendingRows;
  let ifFault: IfFaultAmountsView | null = null;
  if (pendingFeedback) {
    const fault = await computeAmounts(
      manager,
      order,
      careStartedAt,
      at,
      options,
      'FAULT',
    );
    ifFault = {
      usedAmount: fault.amounts.usedAmount,
      refundAmount: fault.amounts.refundAmount,
      feeRefund: fault.amounts.feeRefund,
      pickupFeeRefunded: fault.amounts.pickupFeeRefunded,
      customerReceives: fault.amounts.customerReceives,
      customerTotalRefund: fault.amounts.customerTotalRefund,
    };
  }
  return { ...main.amounts, pendingFeedback, ifFault, labor: main.labor };
}

async function computeAmounts(
  manager: EntityManager,
  order: ServiceOrder,
  careStartedAt: Date,
  at: Date,
  options: AmountsOptions,
  pendingAs: PendingAs,
): Promise<ComputedAmounts> {
  // Lịch ô với cây thật của đơn, giả định dừng lúc `at` (đã bấm: at = serviceEndAt → đúng số chia thật).
  const source = await loadSettlementSource(
    manager,
    order,
    options.statuses,
    options.now,
    { assumeServiceEndAt: at, pendingAs },
  );
  const addons = source.addonComponents
    .filter(
      (component) =>
        !component.addonId || !options.excludeAddonIds.has(component.addonId),
    )
    .map((component) => ({
      amount: BigInt(component.amount),
      customerFee: BigInt(component.customerFee),
    }));
  const preview = previewEarlyReturn({
    packagePaid: source.input.packagePaid,
    packageFeeCollected: source.input.packageFeeCollected,
    finalTotal: source.input.finalTotal,
    addons,
    pickupFee: source.input.pickupFee,
    careStartedAt,
    at,
    durationDays: order.durationDaysSnapshot,
    labor: source.labor,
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
    amounts: {
      reason: source.facts.faultExit ? 'PROVIDER_FAULT' : 'CUSTOMER_EARLY',
      reasons: source.facts.reasons,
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
      customerTotalRefund: preview.customerReceives.toString(),
    },
    labor: toLaborView(source.labor, source.facts),
    facts: source.facts,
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

// Khối `providerFaultPreview` của GET /orders/:orderId (chỉ khách, chỉ khi cửa "vườn có lỗi" đang mở).
export interface ProviderFaultPreviewView extends EarlyReturnPreviewView {
  // Số ngày của chuỗi kỳ bỏ lỡ liên tiếp hiện tại — có thể < 6 (kể cả 0) khi cửa mở vì phản ánh.
  missedRunDays: number;
}

// Xem trước chung của 2 thẻ: MỘT phép tính "nếu khách bấm lúc `now`" (cùng định nghĩa cửa với lúc bấm thật).
async function buildExitPreview(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<{ preview: EarlyReturnPreviewView; faultExit: boolean } | null> {
  if (
    order.status !== 'IN_CARE' ||
    order.serviceEndAt !== null ||
    order.customerAbsentCount > 0 ||
    !order.careStartedAt ||
    !order.careDueAt
  ) {
    return null;
  }
  // Tới hạn chăm: cửa vì phản ánh đã đóng; chỉ đơn có luật giám sát mới còn cửa vì bỏ báo cáo → khác thì khỏi đọc DB.
  if (
    now.getTime() >= order.careDueAt.getTime() &&
    !hasMonitoringRules(order.packageSnapshot)
  ) {
    return null;
  }
  const undone = await loadUndoneAddons(manager, order.id);
  // T giả định = max(now, careStartedAt), đúng như lúc bấm thật (EarlyReturnService.exit): máy chủ lệch vài ms ngay
  // lúc nhận cây thì vẫn tính 1 ngày, không ném RangeError rồi bị nuốt thành "không có thẻ".
  const at = new Date(Math.max(now.getTime(), order.careStartedAt.getTime()));
  const amounts = await loadEarlyReturnAmounts(
    manager,
    order,
    order.careStartedAt,
    at,
    {
      statuses: ['PAID'],
      excludeAddonIds: new Set(undone.map((proposal) => proposal.id)),
      now,
    },
  );
  const faultExit = amounts.reason === 'PROVIDER_FAULT';
  // Tới hạn chăm: chỉ còn bấm được khi cửa mở vì bỏ báo cáo (cửa vì phản ánh đóng ở hạn chăm).
  if (!faultExit && now.getTime() >= order.careDueAt.getTime()) {
    return null;
  }
  // Hạn quyền lấy về vì phản ánh tính tại `now` (cùng sự việc, dòng chờ coi như không lỗi).
  const { facts } = await loadOrderLabor(manager, order, now, {
    pendingAs: 'NOT_FAULT',
  });
  const declaredBalance = await escrowBalance(manager, order.id, 'DECLARED');
  return {
    faultExit,
    preview: {
      ...amounts,
      feedbackExitUntil: facts.feedbackExitUntil,
      declaredDepositReturned: declaredBalance.toString(),
      returnDueAt: new Date(now.getTime() + EARLY_RETURN_DUE_MS),
      paidAddons: undone.map((proposal) => ({
        addonId: proposal.id,
        title: proposal.title,
        amount: (
          BigInt(proposal.price) + BigInt(proposal.customerFee)
        ).toString(),
      })),
    },
  };
}

/**
 * "Bấm lấy cây về BÂY GIỜ thì nhận lại bao nhiêu" cho màn chi tiết đơn của KHÁCH (nút thường).
 * Trả null khi khách không bấm được (đúng các điều kiện của POST /orders/:orderId/early-return): đơn không
 * IN_CARE, đã bấm rồi, đã có lần vườn báo vắng, đã tới hạn chăm mà cửa "vườn có lỗi" không mở; hoặc không tính
 * được (sổ / dữ liệu lệch) — không làm hỏng cả màn chi tiết (cùng cách với previewCancel).
 * Cửa "vườn có lỗi" đang mở → bấm nút thường cũng tự tính theo cửa → khối này CÙNG SỐ với `providerFaultPreview`
 * (reason PROVIDER_FAULT); FE chỉ hiện thẻ đỏ.
 * Add-on đã trả mà vườn chưa làm KHÔNG tính vào số xem trước: liệt kê ở `paidAddons` để khách chọn Giữ / Huỷ.
 * Đơn mẫu mở màn 14:00 10/12: 10/30 ngày · đã dùng 133.333 · chưa dùng 266.667 · phí hoàn 16.000 ·
 * khách nhận 282.667 · khai giá trả lại 300.000 · hạn vườn trả 14:00 11/12.
 * Mở màn 09:00 30/12 (24 giờ cuối): 30/30 ngày, refundAmount "0" — vẫn trả khối này (vẫn cho bấm).
 * Số tính tại `now`; khách bấm muộn hơn mà sang khối 24 giờ kế thì số ngày tăng 1.
 * Màn chi tiết đơn cần cả 2 thẻ → gọi `buildExitPreviews` (tính 1 lần); hàm này chỉ là lối tắt lấy thẻ thường.
 */
export async function buildEarlyReturnPreview(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<EarlyReturnPreviewView | null> {
  return (await buildExitPreviews(manager, order, now)).earlyReturnPreview;
}

/**
 * "Bấm lấy cây về vì vườn có lỗi BÂY GIỜ thì nhận lại bao nhiêu" — khác null khi cửa mở vì BẤT KỲ lý do
 * (bỏ báo cáo liên tiếp ≥ 6 ngày — vẫn mở sau hạn chăm; hoặc phản ánh thành lỗi vườn còn trong 48 giờ, trước hạn chăm).
 * Cùng số với `earlyReturnPreview` (một phép tính).
 * Đơn mẫu mở màn 09:00 08/12 (bỏ kỳ 1 + 2): 8 ngày · trừ 6 · trả 2 · đã dùng 26.666 · chưa dùng 373.334 ·
 * phí hoàn 22.400 · phí lấy cây 60.000 · khách nhận 455.734 · hạn vườn trả 09:00 09/12.
 * Màn chi tiết đơn gọi `buildExitPreviews`; hàm này chỉ là lối tắt lấy thẻ "vườn có lỗi".
 */
export async function buildProviderFaultPreview(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<ProviderFaultPreviewView | null> {
  return (await buildExitPreviews(manager, order, now)).providerFaultPreview;
}

export interface ExitPreviewsView {
  earlyReturnPreview: EarlyReturnPreviewView | null;
  providerFaultPreview: ProviderFaultPreviewView | null;
}

/**
 * Hai thẻ xem trước của màn chi tiết đơn (khách) từ MỘT lần tính `buildExitPreview` — trước đây mỗi thẻ tự tính
 * lại (đọc hoá đơn, sổ, lịch ô, phản ánh 2 lần cho một yêu cầu). Kết quả giữ nguyên như gọi riêng từng hàm:
 *  - tính chung lỗi (sổ / dữ liệu lệch) → cả 2 thẻ null;
 *  - khách không bấm được → cả 2 null; bấm được mà cửa "vườn có lỗi" đóng → chỉ thẻ thường;
 *  - cửa mở → 2 thẻ cùng số, thẻ "vườn có lỗi" thêm `missedRunDays` (đọc lỗi riêng phần này → chỉ thẻ đó null).
 */
export async function buildExitPreviews(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<ExitPreviewsView> {
  let result: Awaited<ReturnType<typeof buildExitPreview>>;
  try {
    result = await buildExitPreview(manager, order, now);
  } catch {
    return { earlyReturnPreview: null, providerFaultPreview: null };
  }
  if (!result) {
    return { earlyReturnPreview: null, providerFaultPreview: null };
  }
  return {
    earlyReturnPreview: result.preview,
    providerFaultPreview: result.faultExit
      ? await withMissedRunDays(manager, order, now, result.preview)
      : null,
  };
}

// Thẻ "vườn có lỗi" = thẻ thường + số ngày của chuỗi kỳ bỏ lỡ liên tiếp hiện tại. Đọc lỗi → null (như trước).
async function withMissedRunDays(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
  preview: EarlyReturnPreviewView,
): Promise<ProviderFaultPreviewView | null> {
  try {
    let missedRunDays = 0;
    if (hasMonitoringRules(order.packageSnapshot) && order.careStartedAt) {
      const submitted = await manager.find(CareReport, {
        where: { serviceOrderId: order.id },
        select: { periodIndex: true },
      });
      missedRunDays = providerFaultStatus({
        durationDays: order.durationDaysSnapshot,
        reportFrequencyDays: order.reportFrequencySnapshot,
        careStartedAt: order.careStartedAt,
        now,
        submittedPeriods: submitted.map((report) => report.periodIndex),
      }).missedRunDays;
    }
    return { ...preview, missedRunDays };
  } catch {
    return null;
  }
}

/**
 * Khối `earlyReturn` — khách ĐÃ bấm lấy về (cả hai bên xem được). Chưa bấm (`serviceEndAt` null) → null.
 * Số tính tại đúng mốc khách bấm (U, kỳ bỏ lỡ đã ghi, dòng phản ánh) nên đứng yên tới sau khi đơn đã chia tiền
 * (đọc cả dòng hoá đơn RELEASED). Ngoại lệ có chủ đích: khách bấm trước, vườn thành lỗi sau (≤ 48 giờ sau lúc bấm)
 * → `reason` đổi sang PROVIDER_FAULT. Đây là phần hoàn THEO LỊCH Ô; tranh chấp hoàn thêm nằm ở khối tranh chấp.
 * Đơn mẫu bấm 14:00 10/12: requestedAt 14:00 10/12 · 10/30 · 133.333 · 266.667 · 16.000 · 282.667.
 * Không tính được (dữ liệu lệch, vd thiếu careStartedAt) → null, không làm hỏng màn chi tiết.
 */
export async function buildEarlyReturnView(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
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
      {
        statuses: ['PAID', 'RELEASED'],
        excludeAddonIds: new Set(),
        now,
      },
    );
    return {
      requestedAt: order.serviceEndAt,
      faultExitAt: order.faultExitAt ?? null,
      ...amounts,
    };
  } catch {
    return null;
  }
}

/**
 * Khối `labor` ở gốc GET /orders/:orderId — lịch ô của đơn từ lúc đang chăm (đơn chăm đủ gói cũng có ô ✗ mà
 * không có khối `earlyReturn`). Chưa bấm → tính như chăm đủ gói (U = số ngày gói); dòng chờ coi như không lỗi.
 * Chưa bắt đầu chăm / không tính được → null.
 */
export async function buildLaborView(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<LaborView | null> {
  if (!order.careStartedAt) {
    return null;
  }
  try {
    const { labor, facts } = await loadOrderLabor(manager, order, now, {
      pendingAs: 'NOT_FAULT',
    });
    return toLaborView(labor, facts);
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
 * tính được. Còn dòng phản ánh chờ phán → `pendingFeedback` true, số tính như "không lỗi" (Admin chốt sẽ bị 409).
 * `now` = lúc xem (dòng im lặng quá hạn tính là lỗi vườn, cùng cách lúc chia thật).
 */
export async function buildSettlementPreview(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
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
    const source = await loadSettlementSource(manager, order, ['PAID'], now, {
      pendingAs: 'NOT_FAULT',
    });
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
      pendingFeedback: source.facts.hasPendingRows,
    };
  } catch {
    return null;
  }
}
