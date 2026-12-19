import {
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { EntityManager, In } from 'typeorm';
import { CareReport } from '../care-reports/entities/care-report.entity';
import { CareReportFeedbackPlant } from '../care-reports/entities/care-report-feedback-plant.entity';
import { CareReportFeedback } from '../care-reports/entities/care-report-feedback.entity';
import { CareReportMiss } from '../care-reports/entities/care-report-miss.entity';
import { reportPeriodStates } from '../care-reports/report-windows';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { loadCaredPlantIds } from '../orders/cared-plants';
import { type BecameFaultExit, markFaultExit } from '../orders/fault-exit';
import {
  type OrderLaborInput,
  type OrderLaborTerms,
  orderLaborInputFor,
  orderLaborTerms,
} from '../orders/early-return';
import { ServiceOrder } from '../orders/entities/service-order.entity';
import {
  type LaborFactsResult,
  type PendingAs,
  feedbackRowFact,
  laborFactsFrom,
  missesStrikeAlwaysFor,
} from '../orders/labor-facts';
import { providerFaultStatus } from '../orders/provider-fault';
import { hasMonitoringRules } from '../providers/care-plan';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { Disbursement } from './entities/disbursement.entity';
import { type EscrowBook, EscrowLedger } from './entities/escrow-ledger.entity';
import { PaymentComponent } from './entities/payment-component.entity';
import { escrowBalance } from './escrow-balance';
import { returnOverpay } from './overpay';
import { newPayoutCode } from './payout-code';
import {
  computeDisputeSettlement,
  type OrderSettlementInput,
} from './settlement';

// Lệnh chi cho vườn chờ một khoảng để admin đối soát sổ với tài khoản ngân hàng trước khi chuyển
// (env DISBURSE_HOLD_MINUTES, mặc định 4320 phút = 3 ngày; máy demo đặt vài phút hoặc 0).
// KHÔNG phải cửa sổ khiếu nại: khách chỉ khiếu nại được trong 48 giờ sau khi vườn chốt trả cây,
// tức là TRƯỚC khi đơn COMPLETED — tới đây thì không ai mở tranh chấp được nữa.
// Lệnh cho khách luôn chi được ngay, không dùng khoảng chờ này.
export const DEFAULT_DISBURSE_HOLD_MINUTES = 4320;
const MINUTE_MS = 60 * 1000;

/** Khoảng chờ (ms) đọc từ env. Dùng `??` để giá trị 0 (máy demo chi ngay) không bị đổi thành mặc định. */
export function disburseHoldMs(config: ConfigService): number {
  const minutes =
    config.get<number>('DISBURSE_HOLD_MINUTES') ??
    DEFAULT_DISBURSE_HOLD_MINUTES;
  return Number(minutes) * MINUTE_MS;
}

// Việc nơi gọi phải làm sau commit. becameFaultExit khác null = lần chia này vừa ghi lần lấy về thành "qua cửa".
export interface SettleOrderResult {
  becameFaultExit: BecameFaultExit | null;
}

export interface SettleOrderOptions {
  // R — tiền công hoàn cho khách (thoả thuận / admin phân xử). Mặc định 0.
  // Đơn khách lấy cây về sớm: đây là phần hoàn THÊM, `settleOrder` tự cộng phần công chưa dùng vào.
  refund?: bigint;
  // C — tiền đền từ sổ bảo đảm. Mặc định 0.
  compensation?: bigint;
  // Tiền bảo đảm khai giá của khách chuyển sang vườn (admin phán cây đó vườn không lỗi). Mặc định 0
  // = trả đủ cho khách. Vượt số dư sổ khai giá thì lấy bằng số dư (đơn cũ sổ trống → không ghi gì).
  declaredForfeit?: bigint;
  // Admin phán ≥ 1 cây lỗi trong tranh chấp của đơn dừng sớm → phí lấy cây về khách. Gộp OR với cờ của lịch ô
  // (lấy về qua cửa) → 60.000 không bao giờ chuyển 2 lần.
  pickupFeeToCustomer?: boolean;
}

// Nguồn số của một lần chia tiền — đọc MỘT chỗ để màn xem trước (early-return-view.ts) và lần chia thật
// (`settleOrder`) luôn cùng đầu vào.
export interface OrderSettlementSource {
  // Dòng gói (PACKAGE_PRICE); đơn rất cũ có thể không có.
  packageComponent: PaymentComponent | undefined;
  // Các dòng add-on khách đã trả, cùng thứ tự với `input.addons`.
  addonComponents: PaymentComponent[];
  // Đầu vào của `computeDisputeSettlement`, CHƯA có refund / compensation (nơi gọi tự thêm).
  input: OrderSettlementInput & { securityBalance: bigint };
  // Kết quả hàm gốc lịch ô (`orderLaborTerms`) — tự hoàn, cờ phí lấy cây, công từng cây đều lấy ở đây.
  labor: OrderLaborTerms;
  // Đầu vào đã dùng để tính `labor`.
  laborInput: OrderLaborInput;
  // Còn dòng phản ánh chờ phán (pendingAs = 'BLOCK') → chưa chia tiền được.
  laborPending: boolean;
  // Sự việc đã dựng lịch ô (lý do qua cửa, ô gạch theo nguồn, hạn quyền lấy về) — màn hình dựng khối `labor`.
  facts: LaborFacts;
}

// Sự việc của lịch ô + phần đọc DB đi kèm.
export interface LaborFacts extends LaborFactsResult {
  // Đơn có luật giám sát (chỉ đơn này có kỳ bỏ lỡ, phản ánh).
  monitored: boolean;
  // Các kỳ bỏ lỡ đã dùng (care_report_misses + kỳ MISSED tại T giả định khi xem trước).
  missedPeriods: number[];
}

export interface LoadLaborOptions {
  // Xem trước "nếu khách bấm lấy về lúc này" (đơn chưa bấm): T giả định. Đơn đã bấm thì bỏ qua (dùng T thật).
  assumeServiceEndAt?: Date;
  // Dòng phản ánh còn chờ: mặc định 'BLOCK' (chia tiền chặn 409).
  pendingAs?: PendingAs;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * MỘT chỗ đọc DB duy nhất cho hàm gốc lịch ô, rồi gọi `laborFactsFrom` (orders/labor-facts.ts):
 *  - cây đang chăm (`loadCaredPlantIds`); không có cây nào vườn nhận (dữ liệu cũ) → coi cả đơn là 1 cây;
 *  - kỳ bỏ lỡ: care_report_misses của đơn (dòng đã ghi đứng yên — không tính lại theo giờ); đơn IN_CARE chưa bấm
 *    có luật giám sát cộng thêm kỳ MISSED của `reportPeriodStates` (tại T giả định khi xem trước, tại `now` khi
 *    không) — bộ quét có thể chưa kịp ghi;
 *  - cửa vì bỏ báo cáo: đã bấm → `fault_missed_days` khác null (dấu chụp lúc bấm); xem trước →
 *    `providerFaultStatus(T).eligible`; chăm đủ gói → không;
 *  - dòng phản ánh qua `effectiveOutcome(row, feedback, now)` (`feedbackRowFact`);
 *  - kỳ bỏ lỡ luôn gạch hay chỉ gạch khi qua cửa: theo `order.createdAt` so với mốc 19/12 (`missesStrikeAlwaysFor`).
 * Đơn chưa bắt đầu chăm (chưa có careStartedAt) → không có ô gạch.
 */
export async function loadLaborFacts(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
  options: LoadLaborOptions = {},
): Promise<LaborFacts> {
  const cared = await loadCaredPlantIds(manager, order.id);
  const plantIds = cared.length > 0 ? cared : [order.id];
  const monitored = hasMonitoringRules(order.packageSnapshot);
  const careStartedAt = order.careStartedAt;
  if (!careStartedAt) {
    return {
      ...laborFactsFrom({
        durationDays: order.durationDaysSnapshot,
        reportFrequencyDays: order.reportFrequencySnapshot,
        careStartedAt: now,
        careDueAt: now,
        serviceEndAt: null,
        monitored: false,
        plantIds,
        missedPeriods: [],
        missedDoorOpen: false,
        rows: [],
        pendingAs: options.pendingAs ?? 'BLOCK',
        now,
      }),
      monitored,
      missedPeriods: [],
    };
  }
  const pressed = order.serviceEndAt !== null;
  const serviceEndAt = order.serviceEndAt ?? options.assumeServiceEndAt ?? null;
  const previewing = !pressed && serviceEndAt !== null;
  const careDueAt =
    order.careDueAt ??
    new Date(careStartedAt.getTime() + order.durationDaysSnapshot * DAY_MS);

  const misses = await manager.find(CareReportMiss, {
    where: { serviceOrderId: order.id },
  });
  const missedPeriods = new Set(misses.map((miss) => miss.periodIndex));
  // Đơn cũ / object test không có cột → undefined = không mở.
  let missedDoorOpen = pressed && (order.faultMissedDays ?? null) !== null;
  // Đơn còn đang chăm, chưa bấm, có luật giám sát: cộng bù kỳ MISSED bộ quét chưa kịp ghi (tính tại T giả định khi xem
  // trước, tại `now` khi không) — mọi màn đọc tiền (khối `labor` gốc của GET đơn, Admin xét bỏ cây) cùng số với lúc
  // chia thật (đường rời IN_CARE nào cũng ghi kỳ bỏ lỡ trước khi chia: recordClosedMisses). Đơn đã bấm: kỳ đóng
  // trước T đã ghi lúc bấm, kỳ sau T bị huỷ → chỉ đọc care_report_misses. Đơn trước mốc 19/12 cũng cộng bù, nhưng
  // `laborFactsFrom` chỉ gạch khi qua cửa.
  if (monitored && order.status === 'IN_CARE' && !pressed) {
    const at = serviceEndAt ?? now;
    const reports = await manager.find(CareReport, {
      where: { serviceOrderId: order.id },
    });
    const submittedPeriods = reports.map((report) => report.periodIndex);
    for (const period of reportPeriodStates({
      durationDays: order.durationDaysSnapshot,
      reportFrequencyDays: order.reportFrequencySnapshot,
      careStartedAt,
      serviceEndAt: null,
      orderStatus: order.status,
      submittedPeriods,
      now: at,
    })) {
      if (period.state === 'MISSED') missedPeriods.add(period.periodIndex);
    }
    if (previewing) {
      missedDoorOpen = providerFaultStatus({
        durationDays: order.durationDaysSnapshot,
        reportFrequencyDays: order.reportFrequencySnapshot,
        careStartedAt,
        now: at,
        submittedPeriods,
      }).eligible;
    }
  }

  const feedbacks = await manager.find(CareReportFeedback, {
    where: { serviceOrderId: order.id },
  });
  const feedbackById = new Map(feedbacks.map((item) => [item.id, item]));
  const plantRows =
    feedbacks.length > 0
      ? await manager.find(CareReportFeedbackPlant, {
          where: { feedbackId: In([...feedbackById.keys()]) },
        })
      : [];
  const rows = plantRows
    .filter((row) => feedbackById.has(row.feedbackId))
    .map((row) => feedbackRowFact(row, feedbackById.get(row.feedbackId)!, now));

  const result = laborFactsFrom({
    durationDays: order.durationDaysSnapshot,
    reportFrequencyDays: order.reportFrequencySnapshot,
    careStartedAt,
    careDueAt,
    serviceEndAt,
    monitored,
    plantIds,
    missedPeriods: [...missedPeriods],
    missedDoorOpen,
    rows,
    pendingAs: options.pendingAs ?? 'BLOCK',
    // Luật "bỏ 1 kỳ → gạch ô kỳ đó ở mọi đơn" chỉ cho đơn đặt từ mốc 19/12 (labor-facts.ts MISSED_REPORT_STRIKE_FROM):
    // đây là chỗ đọc DB DUY NHẤT nên chia tiền, xem trước, màn tiền vườn, màn Admin, trần tranh chấp cùng một quyết định.
    missesStrikeAlways: missesStrikeAlwaysFor(order.createdAt),
    now,
  });
  // Hạn quyền lấy về chỉ có nghĩa khi khách còn bấm được (đang chăm, chưa bấm, chưa có lần vắng).
  const canStillExit =
    !pressed && order.status === 'IN_CARE' && order.customerAbsentCount === 0;
  return {
    ...result,
    feedbackExitUntil: canStillExit ? result.feedbackExitUntil : null,
    monitored,
    missedPeriods: [...missedPeriods].sort((a, b) => a - b),
  };
}

// Đọc + tính hàm gốc lịch ô của một đơn — dùng chung cho chia tiền, trần, Admin phân xử, màn tiền của vườn.
export async function loadOrderLabor(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
  options: LoadLaborOptions = {},
): Promise<{
  labor: OrderLaborTerms;
  laborInput: OrderLaborInput;
  pending: boolean;
  facts: LaborFacts;
}> {
  const facts = await loadLaborFacts(manager, order, now, options);
  const laborInput = orderLaborInputFor(
    {
      ...order,
      serviceEndAt: order.serviceEndAt ?? options.assumeServiceEndAt ?? null,
    },
    facts,
  );
  return {
    labor: orderLaborTerms(laborInput),
    laborInput,
    pending: facts.pending,
    facts,
  };
}

/**
 * Đọc hoá đơn + số dư sổ bảo đảm của đơn thành đầu vào chia tiền. `statuses` mặc định ['PAID'] (dòng khách
 * đã trả, chưa chia); màn hình đọc lại sau khi đơn đã chia thì truyền thêm 'RELEASED'.
 * Dòng add-on vườn đã trả lại (REFUNDED) không bao giờ vào đây.
 */
export async function loadSettlementSource(
  manager: EntityManager,
  order: ServiceOrder,
  statuses: readonly PaymentComponent['status'][],
  // MỘT `now` cho một yêu cầu (không tự lấy giờ): hai lần đọc sát mốc 48 giờ không được ra hai số.
  now: Date,
  options: LoadLaborOptions = {},
): Promise<OrderSettlementSource> {
  const components = await manager.find(PaymentComponent, {
    where: { serviceOrderId: order.id, status: In([...statuses]) },
  });
  const packageComponent = components.find(
    (component) => component.componentType === 'PACKAGE_PRICE',
  );
  const addonComponents = components.filter(
    (component) => component.componentType === 'ADD_ON',
  );
  const finalTotal = BigInt(order.finalTotal ?? order.provisionalTotal);
  // Số dư sổ bảo đảm = tiền vườn đã nộp lúc nhận cây (đơn cũ chưa có tiền bảo đảm → 0).
  const securityBalance = await escrowBalance(manager, order.id, 'SECURITY');
  const { labor, laborInput, pending, facts } = await loadOrderLabor(
    manager,
    order,
    now,
    options,
  );
  return {
    packageComponent,
    addonComponents,
    labor,
    laborInput,
    laborPending: pending,
    facts,
    input: {
      // Đơn không có dòng gói (dữ liệu rất cũ) → coi như khách trả đúng giá chốt, không có phần chênh.
      packagePaid: packageComponent
        ? BigInt(packageComponent.amount)
        : finalTotal,
      packageFeeCollected: BigInt(packageComponent?.customerFee ?? '0'),
      finalTotal,
      addons: addonComponents.map((component) => ({
        amount: BigInt(component.amount),
        customerFee: BigInt(component.customerFee),
      })),
      pickupFee: BigInt(order.pickupFeeSnapshot),
      securityBalance,
      // Lấy về qua cửa "vườn có lỗi" → phí lấy cây về khách. Đặt ở đây để settleOrder, màn xem trước và
      // dòng "khách nhận tổng cộng" của tranh chấp cùng một nguồn.
      pickupFeeToCustomer: labor.pickupFeeToCustomer,
    },
  };
}

/**
 * Chia tiền khi đơn kết thúc — gọi BÊN TRONG transaction đã khoá dòng đơn
 * (khách xác nhận nhận lại cây; sau này tác vụ tự xác nhận 48 giờ và tranh chấp gọi lại đúng hàm này).
 * Chỉ dùng `manager` (không DI) để chạy cùng transaction với việc đổi trạng thái.
 * Công thức ở `computeDisputeSettlement` (settlement.ts); đơn bình thường là R = 0, C = 0.
 *
 * Đơn mẫu 2 cây × 200.000, phí lấy cây 60.000: sổ 484.000 → PLATFORM_FEE −72.000,
 * PAYOUT −412.000 → 0; hoá đơn RELEASED; 1 lệnh chi PAYOUT 412.000 chờ đối soát (`holdMs`).
 * Có add-on 100.000 đã làm xong: sổ 590.000 → PLATFORM_FEE −90.000, PAYOUT −500.000 → 0.
 * 1 cây bị từ chối lúc nhận: REFUND −212.000 (200.000 + 6%), PLATFORM_FEE −36.000,
 * PAYOUT −236.000 → 0; thêm 1 lệnh chi REFUND 212.000 cho khách, chi được ngay.
 * Sổ bảo đảm (đơn có tiền bảo đảm 3.400.000): không tranh chấp → SECURITY_RETURN −3.400.000 → 0,
 * 1 lệnh chi SECURITY_RETURN cho vườn chờ đối soát. Có đền C = 3.000.000 → COMPENSATION −3.000.000,
 * SECURITY_RETURN −400.000 → 0; lệnh chi COMPENSATION cho khách chi được ngay.
 * Đơn cũ không có tiền bảo đảm: số dư sổ bảo đảm = 0 → không ghi dòng nào ở sổ đó, chia như trước.
 * Sổ bảo đảm khai giá (đơn mẫu khách nộp 300.000 cho cây A): bình thường DECLARED_RETURN −300.000 → 0,
 * lệnh chi DECLARED_RETURN cho khách chi được ngay. Admin phán cây A vườn không lỗi (declaredForfeit
 * 300.000) → DECLARED_FORFEIT −300.000 → 0, lệnh chi DECLARED_FORFEIT cho vườn chờ đối soát.
 * Khách lấy cây về sớm (`order.serviceEndAt` có giá trị): hàm TỰ cộng phần công chưa dùng vào tiền hoàn
 * (early-return.ts) — nơi gọi không truyền gì thêm. Đơn mẫu bấm ngày 10/30: phần chưa dùng 266.667 →
 * REFUND −282.667 (266.667 + 6%), PLATFORM_FEE −24.000, PAYOUT −177.333 → 0. Có thêm tranh chấp thì
 * `opts.refund` cộng lên trên: admin xử cây A lỗi (66.666) → REFUND −353.333, PLATFORM_FEE −12.000,
 * PAYOUT −118.667 → 0. Admin chốt "khách bỏ cây" cũng đi đúng đường này.
 * Sổ không khớp tiền để chia → 500 ESCROW_BALANCE_INSUFFICIENT, cả transaction huỷ.
 * Cố ý KHÔNG trả về số tiền nào: nơi gọi là route của khách, phần của vườn (phí 12%, số vườn nhận)
 * không được lọt vào response — màn hình đọc qua customer-settlement.ts / chi tiết đơn. Chỉ trả `becameFaultExit`
 * (lần chia này vừa ghi fault_exit_at) để nơi gọi gửi `notifyBecameFaultExit` SAU commit.
 */
export async function settleOrder(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
  // Khoảng chờ đối soát của lệnh chi cho vườn — nơi gọi lấy từ `disburseHoldMs(config)`.
  holdMs: number,
  opts: SettleOrderOptions = {},
): Promise<SettleOrderResult> {
  // Mọi dòng hoá đơn khách đã trả. Add-on lúc này đều đã làm xong: còn add-on dở thì vườn chưa
  // bắt đầu trả cây được (đơn trả sớm / bỏ cây: add-on dở đã được hoàn riêng trước khi tới đây).
  const { addonComponents, input, labor, laborPending, facts } =
    await loadSettlementSource(manager, order, ['PAID'], now);
  // Còn dòng phản ánh chờ vườn trả lời / chờ Admin → chưa chia (chưa ghi dòng sổ nào); cả transaction huỷ.
  if (laborPending) {
    throw new ConflictException('CARE_FEEDBACK_PENDING');
  }
  // Lưới an toàn cho dấu "qua cửa": dòng im lặng bộ quét chưa kịp ghi vẫn làm lần lấy về thành qua cửa (tiền đã tính
  // theo effectiveOutcome) → ghi fault_exit_at + vườn +1 bỏ đơn ngay lúc chia (đã ghi rồi thì không làm gì).
  // Ghi được ở đây → trả `becameFaultExit` để nơi gọi báo hai bên sau commit (lượt quét im lặng sau đó thấy
  // fault_exit_at đã có nên không báo nữa — không trả ra thì thông báo mất hẳn).
  let becameFaultExit: BecameFaultExit | null = null;
  if (facts.faultExit && facts.faultExitMoment && !order.faultExitAt) {
    if (await markFaultExit(manager, order, facts.faultExitMoment)) {
      becameFaultExit = {
        faultExitAt: facts.faultExitMoment,
        reasons: facts.reasons,
      };
    }
  }
  const { securityBalance } = input;
  // Tiền công hoàn THỰC = phần nơi gọi yêu cầu (thoả thuận / admin phân xử; đơn thường 0)
  //                     + phần công tự hoàn của hàm gốc ngày-cây (lấy sớm: phần chưa dùng; đơn thường 0).
  // Cộng ở đây để mọi đường kết thúc đơn (khách xác nhận, tự xác nhận 48 giờ, tranh chấp, Admin chốt bỏ cây)
  // đều hoàn phần này mà không nơi gọi nào phải nhớ truyền.
  const earlyReturnRefund = labor.refund;
  const refund = (opts.refund ?? 0n) + earlyReturnRefund;
  const settlement = computeDisputeSettlement({
    ...input,
    refund,
    compensation: opts.compensation,
    pickupFeeToCustomer:
      input.pickupFeeToCustomer === true || opts.pickupFeeToCustomer === true,
  });
  const { customerRefund, platformFee, providerReceives } = settlement;

  // Số dư = SUM mọi bút toán (các dòng ghi cùng transaction có cùng created_at).
  const balance = await escrowBalance(manager, order.id);
  if (settlement.totalPaid > balance) {
    throw new InternalServerErrorException('ESCROW_BALANCE_INSUFFICIENT');
  }

  // Dòng 0đ không ghi (đơn giá dịch vụ 0 thì không có phí nền tảng). Mỗi sổ trừ dần số dư của riêng nó.
  const orderLeftover = await writeLedgerEntries(
    manager,
    order.id,
    'ORDER',
    balance,
    [
      {
        type: 'REFUND',
        amount: customerRefund,
        note: `Hoàn khách đơn ${order.orderCode}: tiền công ${settlement.rejectedAmount + refund}đ${earlyReturnNote(labor, facts)} + phí 6% tương ứng ${settlement.customerFeeRefund}đ${settlement.pickupFeeRefunded > 0n ? ` + phí lấy cây ${settlement.pickupFeeRefunded}đ (vườn có lỗi)` : ''}`,
      },
      {
        type: 'PLATFORM_FEE',
        amount: platformFee,
        note: `Nền tảng giữ phí 6% khách + 12% vườn của đơn ${order.orderCode}${addonComponents.length > 0 ? ' (gồm add-on)' : ''}`,
      },
      {
        type: 'PAYOUT',
        amount: providerReceives,
        note: `Phải trả vườn cho đơn ${order.orderCode}, chờ đối soát trước khi chi`,
      },
    ],
  );
  // Lưới quét: chia đúng số trên hoá đơn xong mà sổ đơn còn thừa (tiền chuyển dư của đơn cũ, trước khi
  // webhook biết thối) → trả nốt cho khách, sổ đơn về đúng 0.
  await returnOverpay(
    manager,
    order,
    'ORDER',
    orderLeftover,
    'CUSTOMER',
    now,
    null,
  );
  // Sổ bảo đảm: đền cho khách C, phần còn lại trả vườn → về 0. Không dính phí nào.
  await writeLedgerEntries(manager, order.id, 'SECURITY', securityBalance, [
    {
      type: 'COMPENSATION',
      amount: settlement.compensation,
      note: `Đền giá trị cây cho khách đơn ${order.orderCode} từ tiền bảo đảm`,
    },
    {
      type: 'SECURITY_RETURN',
      amount: settlement.securityReturn,
      note: `Trả lại tiền bảo đảm cho vườn đơn ${order.orderCode}, chờ đối soát trước khi chi`,
    },
  ]);

  // Sổ bảo đảm khai giá: phần khách khiếu nại sai sang vườn, phần còn lại trả khách → về 0. Không dính phí.
  const declaredBalance = await escrowBalance(manager, order.id, 'DECLARED');
  const requestedForfeit = opts.declaredForfeit ?? 0n;
  if (requestedForfeit < 0n) {
    throw new RangeError('declaredForfeit không được âm');
  }
  const declaredForfeit =
    requestedForfeit > declaredBalance ? declaredBalance : requestedForfeit;
  const declaredReturn = declaredBalance - declaredForfeit;
  await writeLedgerEntries(manager, order.id, 'DECLARED', declaredBalance, [
    {
      type: 'DECLARED_FORFEIT',
      amount: declaredForfeit,
      note: `Tiền bảo đảm khai giá sang vườn đơn ${order.orderCode} (admin phán vườn không lỗi), chờ đối soát trước khi chi`,
    },
    {
      type: 'DECLARED_RETURN',
      amount: declaredReturn,
      note: `Trả lại tiền bảo đảm khai giá cho khách đơn ${order.orderCode}`,
    },
  ]);

  const eligibleAt = new Date(now.getTime() + holdMs);
  await manager.update(
    PaymentComponent,
    { serviceOrderId: order.id, status: 'PAID' },
    { status: 'RELEASED' },
  );
  // Lấy về qua cửa / Admin phán cây lỗi ở đơn dừng sớm: phí lấy cây đã về khách → dòng PICKUP_FEE là REFUNDED.
  if (settlement.pickupFeeRefunded > 0n) {
    await manager.update(
      PaymentComponent,
      { serviceOrderId: order.id, componentType: 'PICKUP_FEE' },
      { status: 'REFUNDED' },
    );
  }
  // Dòng tiền bảo đảm khai giá trả đủ cho khách thì là REFUNDED (không có gì chờ chi cho vườn).
  if (declaredForfeit === 0n) {
    await manager.update(
      PaymentComponent,
      { serviceOrderId: order.id, componentType: 'DECLARED_DEPOSIT' },
      { status: 'REFUNDED' },
    );
  }
  // Phí vườn 12% chỉ tính trên giá dịch vụ → ghi vào dòng PACKAGE_PRICE (dòng gói có cây bị từ chối
  // vẫn RELEASED: phần chênh đã ra khỏi sổ bằng bút toán REFUND ở trên).
  await manager.update(
    PaymentComponent,
    { serviceOrderId: order.id, componentType: 'PACKAGE_PRICE' },
    { providerFee: settlement.packageProviderFee.toString() },
  );
  // Add-on: mỗi dòng ghi phí 12% của riêng nó.
  for (const [index, component] of addonComponents.entries()) {
    await manager.update(PaymentComponent, component.id, {
      providerFee: settlement.addonProviderFees[index].toString(),
    });
  }

  // Mỗi sổ một dòng lệnh chi để đối soát rõ sổ nào ra sổ đó. Khách được chi ngay (không chờ đối soát);
  // vườn chờ `holdMs` để admin đối soát. Dòng 0đ không tạo.
  await createCustomerDisbursement(
    manager,
    order,
    'REFUND',
    customerRefund,
    now,
  );
  await createCustomerDisbursement(
    manager,
    order,
    'COMPENSATION',
    settlement.compensation,
    now,
  );
  await createProviderDisbursement(
    manager,
    order,
    'PAYOUT',
    providerReceives,
    eligibleAt,
  );
  await createProviderDisbursement(
    manager,
    order,
    'SECURITY_RETURN',
    settlement.securityReturn,
    eligibleAt,
  );
  await createCustomerDisbursement(
    manager,
    order,
    'DECLARED_RETURN',
    declaredReturn,
    now,
  );
  await createProviderDisbursement(
    manager,
    order,
    'DECLARED_FORFEIT',
    declaredForfeit,
    eligibleAt,
  );
  return { becameFaultExit };
}

export interface LedgerEntryInput {
  type: EscrowLedger['entryType'];
  // Số tiền RA khỏi sổ (dương) — hàm tự ghi số âm.
  amount: bigint;
  note: string;
}

/**
 * Ghi các bút toán tiền RA của một sổ, trừ dần `balance` để điền balance_after của RIÊNG sổ đó.
 * Dòng 0đ không ghi. Ví dụ sổ đơn 484.000: REFUND 424.000 → 60.000, PAYOUT 60.000 → 0.
 */
export async function writeLedgerEntries(
  manager: EntityManager,
  orderId: string,
  book: EscrowBook,
  balance: bigint,
  entries: LedgerEntryInput[],
): Promise<bigint> {
  let remaining = balance;
  for (const entry of entries) {
    if (entry.amount === 0n) continue;
    remaining -= entry.amount;
    await manager.save(
      manager.create(EscrowLedger, {
        serviceOrderId: orderId,
        transactionId: null,
        book,
        entryType: entry.type,
        amount: (-entry.amount).toString(),
        balanceAfter: remaining.toString(),
        note: entry.note,
      }),
    );
  }
  return remaining;
}

/**
 * Lệnh chi cho KHÁCH (REFUND từ sổ đơn, COMPENSATION từ sổ bảo đảm, DECLARED_RETURN từ sổ khai giá). Chụp tài khoản khách lúc này;
 * chưa khai thì để null, admin thấy thiếu và chờ khách khai — cùng cách đang làm với vườn. 0đ → bỏ qua.
 */
export async function createCustomerDisbursement(
  manager: EntityManager,
  order: ServiceOrder,
  type: 'REFUND' | 'COMPENSATION' | 'DECLARED_RETURN' | 'OVERPAY_RETURN',
  amount: bigint,
  eligibleAt: Date,
): Promise<void> {
  if (amount <= 0n) return;
  const customer = await manager.findOne(CustomerProfile, {
    where: { id: order.customerId },
  });
  await manager.save(
    manager.create(Disbursement, {
      serviceOrderId: order.id,
      customerId: order.customerId,
      providerId: null,
      type,
      amount: amount.toString(),
      eligibleAt,
      payoutCode: await newPayoutCode(manager),
      bankName: customer?.bankName ?? null,
      bankAccount: customer?.bankAccount ?? null,
      bankHolder: customer?.bankHolder ?? null,
      bankBin: customer?.bankBin ?? null,
      status: 'PENDING' as const,
    }),
  );
}

/**
 * Lệnh chi cho VƯỜN (PAYOUT từ sổ đơn, SECURITY_RETURN từ sổ bảo đảm, DECLARED_FORFEIT từ sổ khai giá). Chụp tài khoản nhận tiền lúc này;
 * vườn chưa khai thì để null, admin bổ sung lúc chuyển. 0đ → bỏ qua.
 */
export async function createProviderDisbursement(
  manager: EntityManager,
  order: ServiceOrder,
  type: 'PAYOUT' | 'SECURITY_RETURN' | 'DECLARED_FORFEIT' | 'OVERPAY_RETURN',
  amount: bigint,
  eligibleAt: Date,
): Promise<void> {
  if (amount <= 0n) return;
  const provider = await manager.findOne(ProviderProfile, {
    where: { id: order.providerId },
  });
  await manager.save(
    manager.create(Disbursement, {
      serviceOrderId: order.id,
      customerId: null,
      providerId: order.providerId,
      type,
      amount: amount.toString(),
      eligibleAt,
      payoutCode: await newPayoutCode(manager),
      bankName: provider?.bankName ?? null,
      bankAccount: provider?.bankAccount ?? null,
      bankHolder: provider?.bankHolder ?? null,
      bankBin: provider?.bankBin ?? null,
      status: 'PENDING' as const,
    }),
  );
}

// Đoạn giải thích trong ghi chú dòng REFUND: phần công không trả, nêu số ô theo từng nguồn (cả đơn chăm đủ gói).
// Vd: " (gồm 40.000đ không trả công: bỏ báo cáo kỳ 2 (ngày 4–6, mọi cây))";
//     " (gồm 326.667đ không trả công: 22 ngày chưa chăm do khách lấy cây về; cây 1 ngày 4–8 do phản ánh báo cáo kỳ 2)".
export function earlyReturnNote(
  labor: OrderLaborTerms,
  facts: Pick<LaborFacts, 'orderGaps' | 'plantGaps' | 'plantIds'>,
): string {
  if (labor.refund === 0n) {
    return '';
  }
  const parts: string[] = [];
  if (labor.endedEarly && labor.usedDays < labor.durationDays) {
    parts.push(
      `${labor.durationDays - labor.usedDays} ngày chưa chăm do khách lấy cây về`,
    );
  }
  const clip = (to: number | null) =>
    Math.min(to ?? labor.usedDays, labor.usedDays);
  for (const gap of facts.orderGaps) {
    if (gap.fromDay > labor.usedDays) continue;
    parts.push(
      `bỏ báo cáo kỳ ${gap.periodIndex} (ngày ${gap.fromDay}–${clip(gap.toDay)}, mọi cây)`,
    );
  }
  for (const gap of facts.plantGaps) {
    if (gap.fromDay > labor.usedDays) continue;
    const plantNo = facts.plantIds.indexOf(gap.plantId) + 1;
    parts.push(
      `cây ${plantNo} ngày ${gap.fromDay}–${clip(gap.toDay)} do phản ánh báo cáo kỳ ${gap.periodIndex}`,
    );
  }
  return parts.length > 0
    ? ` (gồm ${labor.refund}đ không trả công: ${parts.join('; ')})`
    : '';
}
