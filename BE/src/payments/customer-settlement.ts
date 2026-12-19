import { EntityManager } from 'typeorm';
import { Dispute } from '../orders/entities/dispute.entity';
import type { ServiceOrder } from '../orders/entities/service-order.entity';
import { Disbursement } from './entities/disbursement.entity';
import { type EscrowBook, EscrowLedger } from './entities/escrow-ledger.entity';
import { PaymentComponent } from './entities/payment-component.entity';
import { loadOrderLabor } from './settle-order';

// Phần tiền của đơn mà KHÁCH được thấy (số là chuỗi đồng).
export interface CustomerSettlement {
  packageAmount: string;
  customerFee: string;
  pickupFee: string;
  // Tổng giá các add-on khách đã trả tiền (chưa gồm 6%; phần 6% nằm chung trong customerFee).
  addonAmount: string;
  customerTotal: string;
  // Tiền hoàn từ sổ đơn (cây bị từ chối lúc nhận, tiền công hoàn sau tranh chấp, đơn huỷ) — đã gồm 6%.
  refundAmount: string;
  // Tiền đền giá trị cây từ sổ bảo đảm (chỉ có sau tranh chấp vườn phải đền) — không dính phí.
  compensationAmount: string;
  // Tiền bảo đảm khai giá khách nộp cùng tiền đơn (đã nằm trong customerTotal); không có → "0".
  declaredDeposit: string;
  // Phần đã trả lại khách / đã chuyển sang vườn (khách khiếu nại sai) — ghi lúc đơn kết thúc, trước đó "0".
  declaredDepositReturned: string;
  declaredDepositForfeited: string;
  // Tiền khách chuyển DƯ (đơn hoặc add-on) đã được thối lại — lệnh chi OVERPAY_RETURN chi ngay; không có → "0".
  overpayReturned: string;
}

// Phần vườn thấy thêm khi đơn đã chia tiền (COMPLETED).
export interface ProviderSettlement extends CustomerSettlement {
  serviceAmount: string;
  providerFee: string;
  providerReceives: string;
  // Phí lấy cây vườn mất cho khách vì khách chấm dứt do vườn vi phạm; đơn khác "0".
  pickupFeeForfeited: string;
  // Tiền bảo đảm khai giá của khách chuyển sang vườn (lệnh chi riêng, không nằm trong providerReceives).
  declaredForfeitReceived: string;
  // Tiền bảo đảm vườn nộp DƯ đã được trả lại ngay lúc tiền về; không có → "0".
  securityOverpayReturned: string;
  payout: {
    status: Disbursement['status'];
    eligibleAt: Date;
    paidAt: Date | null;
    // Ảnh biên lai admin đính lúc bấm "Đã chuyển" (null nếu không đính).
    receiptUrl: string | null;
  } | null;
}

// Tổng tiền RA của một loại bút toán trong một sổ (bút toán ra ghi số âm → đổi dấu).
async function sumLedgerOut(
  manager: EntityManager,
  orderId: string,
  book: EscrowBook,
  type: EscrowLedger['entryType'],
): Promise<bigint> {
  const row = await manager
    .createQueryBuilder(EscrowLedger, 'ledger')
    .select('COALESCE(SUM(ledger.amount), 0)', 'sum')
    .where('ledger.service_order_id = :orderId', { orderId })
    .andWhere('ledger.book = :book', { book })
    .andWhere('ledger.entry_type = :type', { type })
    .getRawOne<{ sum: string }>();
  return -BigInt(row?.sum ?? '0');
}

/**
 * ĐỌC số đã lưu (hoá đơn + sổ ký quỹ), không tính lại — để màn hình khớp tiền thật đã thu,
 * kể cả đơn có cây bị từ chối lúc nhận. Chưa có hoá đơn (chưa đủ 2 chữ ký) → null.
 * Dùng chung cho chi tiết đơn, response khách xác nhận nhận lại cây và response kết thúc tranh chấp:
 * các chỗ luôn cùng một hình dạng và không chỗ nào lộ phần của vườn (phí 12%, số vườn nhận) cho khách.
 * Đơn mẫu 2 cây × 200.000, phí lấy cây 60.000: 400.000 + 24.000 + 60.000 = 484.000.
 * Thêm add-on 100.000 đã trả: addonAmount 100.000, customerFee 30.000, customerTotal 590.000.
 * Sau tranh chấp thoả thuận hoàn công 100.000 + đền 1.000.000: refundAmount 106.000, compensationAmount 1.000.000.
 * Cây A khai 3.000.000: declaredDeposit 300.000, customerTotal 784.000 (= số trên QR); đơn xong không
 * tranh chấp → declaredDepositReturned 300.000.
 */
export async function loadCustomerSettlement(
  manager: EntityManager,
  orderId: string,
): Promise<CustomerSettlement | null> {
  const components = await manager.find(PaymentComponent, {
    where: { serviceOrderId: orderId },
  });
  if (components.length === 0) {
    return null;
  }
  const amountOf = (type: PaymentComponent['componentType']) =>
    BigInt(
      components.find((component) => component.componentType === type)
        ?.amount ?? '0',
    );
  const packageAmount = amountOf('PACKAGE_PRICE');
  const pickupFee = amountOf('PICKUP_FEE');
  // Dòng ADD_ON chỉ sinh khi tiền add-on đã về → có dòng nào là khách đã trả dòng đó.
  const addonAmount = components
    .filter((component) => component.componentType === 'ADD_ON')
    .reduce((sum, component) => sum + BigInt(component.amount), 0n);
  // Cộng mọi dòng hoá đơn (PACKAGE_PRICE và ADD_ON có phí 6%, PICKUP_FEE = 0).
  const customerFee = components.reduce(
    (sum, component) => sum + BigInt(component.customerFee),
    0n,
  );
  // REFUND ghi lúc chia tiền cuối đơn và ĐÃ GỒM 6% tương ứng (1 cây 200.000 bị từ chối → 212.000);
  // trước lúc đó là 0. Chỉ sổ đơn: tiền đền từ sổ bảo đảm là khoản khác, không cộng vào tiền hoàn.
  const refundAmount = await sumLedgerOut(manager, orderId, 'ORDER', 'REFUND');
  // COMPENSATION chỉ có ở sổ bảo đảm, ghi lúc chia tiền sau tranh chấp (cây A mất giá trị → 3.000.000).
  const compensationAmount = await sumLedgerOut(
    manager,
    orderId,
    'SECURITY',
    'COMPENSATION',
  );
  const declaredDeposit = amountOf('DECLARED_DEPOSIT');
  const declaredDepositReturned = await sumLedgerOut(
    manager,
    orderId,
    'DECLARED',
    'DECLARED_RETURN',
  );
  const declaredDepositForfeited = await sumLedgerOut(
    manager,
    orderId,
    'DECLARED',
    'DECLARED_FORFEIT',
  );
  const overpayReturned = await sumLedgerOut(
    manager,
    orderId,
    'ORDER',
    'OVERPAY_RETURN',
  );
  return {
    packageAmount: packageAmount.toString(),
    customerFee: customerFee.toString(),
    pickupFee: pickupFee.toString(),
    addonAmount: addonAmount.toString(),
    customerTotal: (
      packageAmount +
      customerFee +
      pickupFee +
      addonAmount +
      declaredDeposit
    ).toString(),
    refundAmount: refundAmount.toString(),
    compensationAmount: compensationAmount.toString(),
    declaredDeposit: declaredDeposit.toString(),
    declaredDepositReturned: declaredDepositReturned.toString(),
    declaredDepositForfeited: declaredDepositForfeited.toString(),
    overpayReturned: overpayReturned.toString(),
  };
}

/**
 * Phần của VƯỜN sau khi đơn đã chia tiền — cũng chỉ ĐỌC số đã lưu (hoá đơn + lệnh chi PAYOUT).
 * Dùng chung cho chi tiết đơn (vườn xem đơn COMPLETED) và response vườn bấm đồng ý đề nghị tranh chấp.
 * Đơn mẫu: vườn bị trừ 48.000, nhận 412.000. Sau thoả thuận hoàn công 100.000: serviceAmount 300.000, bị trừ 36.000,
 * nhận 324.000.
 * Khách lấy cây về sớm ngày 10/30: serviceAmount 133.333 (chỉ phần công đã dùng — phần chưa dùng 266.667 đã
 * hoàn khách), bị trừ 16.000, nhận 177.333.
 */
export async function loadProviderSettlement(
  manager: EntityManager,
  order: ServiceOrder,
  customerPart: CustomerSettlement,
  // MỘT `now` của yêu cầu (nơi gọi truyền) — đơn đã chia nên lịch ô đứng yên, không tự lấy giờ.
  now: Date,
): Promise<ProviderSettlement> {
  // Tuần tự (không Promise.all): `manager` có thể là transaction — một kết nối chỉ chạy một câu một lúc.
  const components = await manager.find(PaymentComponent, {
    where: { serviceOrderId: order.id },
  });
  const payout = await manager.findOne(Disbursement, {
    where: { serviceOrderId: order.id, type: 'PAYOUT' },
  });
  // Add-on vườn đã trả lại (REFUNDED) không phải việc đã làm → không cộng vào giá dịch vụ của vườn.
  // (Phần khách vẫn tính: khách đã trả rồi được hoàn, refundAmount có khoản đó.)
  const doneAddonAmount = components
    .filter(
      (component) =>
        component.componentType === 'ADD_ON' && component.status !== 'REFUNDED',
    )
    .reduce((sum, component) => sum + BigInt(component.amount), 0n);
  const securityOverpayReturned = await sumLedgerOut(
    manager,
    order.id,
    'SECURITY',
    'OVERPAY_RETURN',
  );
  // Cùng hàm gốc lịch ô với settleOrder → phần tự hoàn khớp số đã chia.
  const { labor } = await loadOrderLabor(manager, order, now);
  // Tiền công đã hoàn qua tranh chấp (thoả thuận / Admin phán) — đã trừ khỏi lệnh chi PAYOUT lúc chia tiền,
  // nên giá dịch vụ của vườn cũng phải trừ (trước đây quên → đơn mẫu hoàn 200.000 vẫn hiện 400.000).
  const disputeRow = await manager
    .createQueryBuilder(Dispute, 'dispute')
    .select('COALESCE(SUM(dispute.refund_amount), 0)', 'sum')
    .where('dispute.service_order_id = :orderId', { orderId: order.id })
    .andWhere("dispute.status = 'RESOLVED'")
    .getRawOne<{ sum: string }>();
  const disputeRefund = BigInt(disputeRow?.sum ?? '0');
  return {
    ...customerPart,
    // Giá dịch vụ đã làm = giá gói chốt + các add-on đã làm; phí 12% cộng từ từng dòng hoá đơn.
    // Trừ phần công tự hoàn (lấy sớm: phần chưa dùng, đã hoàn khách lúc chia tiền) — cùng hàm gốc với
    // settleOrder nên khớp số đã chia; đơn thường phần này = 0. Trừ tiếp tiền công hoàn qua tranh chấp.
    serviceAmount: (
      BigInt(order.finalTotal ?? order.provisionalTotal) -
      labor.refund -
      disputeRefund +
      doneAddonAmount
    ).toString(),
    providerFee: components
      .reduce((sum, component) => sum + BigInt(component.providerFee), 0n)
      .toString(),
    providerReceives: payout?.amount ?? '0',
    // Lấy về qua cửa "vườn có lỗi" / Admin phán cây lỗi ở đơn dừng sớm: phí lấy cây về khách (dòng PICKUP_FEE
    // REFUNDED) → vườn không nhận khoản này.
    // Màn vườn cộng: serviceAmount − providerFee + pickupFee − pickupFeeForfeited = providerReceives.
    pickupFeeForfeited:
      components.find(
        (component) =>
          component.componentType === 'PICKUP_FEE' &&
          component.status === 'REFUNDED',
      )?.amount ?? '0',
    declaredForfeitReceived: customerPart.declaredDepositForfeited,
    securityOverpayReturned: securityOverpayReturned.toString(),
    payout: payout
      ? {
          status: payout.status,
          eligibleAt: payout.eligibleAt,
          paidAt: payout.paidAt,
          receiptUrl: payout.receiptUrl,
        }
      : null,
  };
}
