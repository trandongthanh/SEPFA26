import { InternalServerErrorException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { EntityManager, In } from 'typeorm';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import {
  type OrderLaborInput,
  type OrderLaborTerms,
  type PlantLaborDeduction,
  orderLaborInputFor,
  orderLaborTerms,
} from '../orders/early-return';
import { Plant } from '../orders/entities/plant.entity';
import { ServiceOrder } from '../orders/entities/service-order.entity';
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

export interface SettleOrderOptions {
  // R — tiền công hoàn cho khách (thoả thuận / admin phân xử). Mặc định 0.
  // Đơn khách lấy cây về sớm: đây là phần hoàn THÊM, `settleOrder` tự cộng phần công chưa dùng vào.
  refund?: bigint;
  // C — tiền đền từ sổ bảo đảm. Mặc định 0.
  compensation?: bigint;
  // Tiền bảo đảm khai giá của khách chuyển sang vườn (admin phán cây đó vườn không lỗi). Mặc định 0
  // = trả đủ cho khách. Vượt số dư sổ khai giá thì lấy bằng số dư (đơn cũ sổ trống → không ghi gì).
  declaredForfeit?: bigint;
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
  // Kết quả hàm gốc ngày-cây (`orderLaborTerms`) — tự hoàn, cờ phí lấy cây, công từng cây đều lấy ở đây.
  labor: OrderLaborTerms;
  // Đầu vào đã dùng để tính `labor` — màn xem trước đổi `serviceEndAt` giả định rồi tính lại bằng chính nó.
  laborInput: OrderLaborInput;
  // Còn việc chờ phán làm đổi tiền công (PR0 luôn false; PR2: phản ánh chờ Admin).
  laborPending: boolean;
}

// Phần đọc DB của hàm gốc ngày-cây.
export interface LaborFacts {
  plantIds: string[];
  deductions: PlantLaborDeduction[];
  exitWithinRight: boolean;
  pending: boolean;
}

/**
 * MỘT chỗ đọc DB duy nhất cho hàm gốc ngày-cây: danh sách cây vườn nhận chăm (+ sau này khoản trừ từng cây).
 * PR0: deductions luôn [], exitWithinRight false, pending false. `now` giữ chỗ cho PR2 (hạn quyền 48 giờ).
 * Không có cây nào vườn nhận (dữ liệu cũ / object test) → coi cả đơn là một khối: không có khoản trừ thì số cây
 * không đổi tiền công cả đơn, chia tiền như trước.
 */
export async function loadLaborFacts(
  manager: EntityManager,
  order: ServiceOrder,
  _now: Date,
): Promise<LaborFacts> {
  const plants = await manager.find(Plant, {
    where: { serviceOrderId: order.id },
  });
  const cared = plants
    .filter(
      (plant) =>
        plant.handoverDecision === 'ACCEPT' ||
        plant.handoverDecision === 'ACCEPT_HIGH_RISK',
    )
    .map((plant) => plant.id);
  return {
    plantIds: cared.length > 0 ? cared : [order.id],
    deductions: [],
    exitWithinRight: false,
    pending: false,
  };
}

// Đọc + tính hàm gốc ngày-cây của một đơn — dùng chung cho chia tiền, trần, Admin phân xử, màn tiền của vườn.
export async function loadOrderLabor(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
): Promise<{
  labor: OrderLaborTerms;
  laborInput: OrderLaborInput;
  pending: boolean;
}> {
  const facts = await loadLaborFacts(manager, order, now);
  const laborInput = orderLaborInputFor(order, facts);
  return {
    labor: orderLaborTerms(laborInput),
    laborInput,
    pending: facts.pending,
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
  statuses: readonly PaymentComponent['status'][] = ['PAID'],
  now: Date = new Date(),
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
  const { labor, laborInput, pending } = await loadOrderLabor(
    manager,
    order,
    now,
  );
  return {
    packageComponent,
    addonComponents,
    labor,
    laborInput,
    laborPending: pending,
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
      // Khách chấm dứt do vườn vi phạm → phí lấy cây về khách. Đặt ở đây để settleOrder, màn xem trước và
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
 * Cố ý KHÔNG trả về số nào: nơi gọi là route của khách, phần của vườn (phí 12%, số vườn nhận)
 * không được lọt vào response — màn hình đọc qua customer-settlement.ts / chi tiết đơn.
 */
export async function settleOrder(
  manager: EntityManager,
  order: ServiceOrder,
  now: Date,
  // Khoảng chờ đối soát của lệnh chi cho vườn — nơi gọi lấy từ `disburseHoldMs(config)`.
  holdMs: number,
  opts: SettleOrderOptions = {},
): Promise<void> {
  // Mọi dòng hoá đơn khách đã trả. Add-on lúc này đều đã làm xong: còn add-on dở thì vườn chưa
  // bắt đầu trả cây được (đơn trả sớm / bỏ cây: add-on dở đã được hoàn riêng trước khi tới đây).
  const { addonComponents, input, labor } = await loadSettlementSource(
    manager,
    order,
    ['PAID'],
    now,
  );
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
        note: `Hoàn khách đơn ${order.orderCode}: tiền công ${settlement.rejectedAmount + refund}đ${earlyReturnNote(labor)} + phí 6% tương ứng ${settlement.customerFeeRefund}đ${settlement.pickupFeeRefunded > 0n ? ` + phí lấy cây ${settlement.pickupFeeRefunded}đ (vườn vi phạm)` : ''}`,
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
  // Chấm dứt do vườn vi phạm: phí lấy cây đã về khách → dòng PICKUP_FEE là REFUNDED (như huỷ đơn hoàn khách).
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

// Đoạn giải thích trong ghi chú dòng REFUND: phần chưa dùng do lấy sớm, hoặc do vườn vi phạm (trừ ngày bỏ lỡ).
// Chỉ đơn dừng sớm mới có đoạn này (giữ đúng câu chữ cũ); số ngày trả công là của cả đơn (chưa tính khoản trừ riêng của cây).
function earlyReturnNote(labor: OrderLaborTerms): string {
  if (!labor.endedEarly || labor.refund === 0n) {
    return '';
  }
  const paidDays = Math.max(0, labor.usedDays - labor.missedDays);
  return labor.pickupFeeToCustomer
    ? ` (gồm ${labor.refund}đ do khách chấm dứt vì vườn vi phạm: trả công ${paidDays}/${labor.durationDays} ngày, trừ ${labor.missedDays} ngày bỏ lỡ báo cáo)`
    : ` (gồm ${labor.refund}đ phần chưa dùng do khách lấy cây về sớm)`;
}
