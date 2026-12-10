import { EntityManager } from 'typeorm';
import type { ServiceOrder } from '../orders/entities/service-order.entity';
import { Disbursement } from './entities/disbursement.entity';

// Một lệnh chi của đơn mà người xem là NGƯỜI NHẬN (khách hoặc vườn) — chỉ trạng thái,
// không lộ tài khoản / mã giao dịch / ghi chú admin.
export interface DisbursementStatusView {
  id: string;
  type: Disbursement['type'];
  // Số là chuỗi đồng.
  amount: string;
  status: Disbursement['status'];
  // Lúc được chi (tiền của khách thường chi ngay = lúc tạo lệnh; tiền của vườn chờ đối soát).
  eligibleAt: Date;
  // Lúc admin bấm "Đã chuyển" (hoặc ngân hàng báo tiền ra); chưa chuyển → null.
  paidAt: Date | null;
  // Ảnh biên lai admin đính lúc bấm "Đã chuyển" (null nếu chưa chuyển hoặc không đính).
  receiptUrl: string | null;
}

// Tên cũ — giữ để code phía khách không phải đổi.
export type CustomerDisbursementView = DisbursementStatusView;

// Đọc lệnh chi của một đơn theo đúng MỘT người nhận, xếp theo lúc tạo rồi id (thứ tự cố định giữa các lần gọi).
async function loadRecipientDisbursements(
  manager: EntityManager,
  orderId: string,
  recipient: { customerId: string } | { providerId: string },
): Promise<DisbursementStatusView[]> {
  const rows = await manager.find(Disbursement, {
    where: { serviceOrderId: orderId, ...recipient },
    order: { createdAt: 'ASC', id: 'ASC' },
  });
  // Chép từng field — không spread entity (lộ bankName/bankAccount/transferCode/note/paidByAccountId).
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    amount: row.amount,
    status: row.status,
    eligibleAt: row.eligibleAt,
    paidAt: row.paidAt,
    receiptUrl: row.receiptUrl,
  }));
}

/**
 * ĐỌC các lệnh chi của đơn mà người nhận là KHÁCH của đơn — để khách biết tiền hoàn đã chuyển chưa.
 * Chỉ đọc bảng `disbursements`, không tính lại tiền, không ghi gì.
 * Lọc theo `customer_id` (không lọc theo loại): cùng một đơn còn có lệnh chi của VƯỜN (PAYOUT,
 * SECURITY_RETURN, DECLARED_FORFEIT, OVERPAY_RETURN của vườn) — khách không được thấy các dòng đó.
 * Đơn mẫu: khách huỷ sớm đơn 484.000 có cây khai giá (tiền bảo đảm khai giá 300.000) → 2 dòng PENDING:
 * REFUND 484.000 và DECLARED_RETURN 300.000, paidAt / receiptUrl null. Admin bấm "Đã chuyển" dòng
 * REFUND → dòng đó PAID, có paidAt + receiptUrl; dòng kia vẫn PENDING.
 * Không có lệnh chi nào (đơn chưa thanh toán, đơn đang chăm) → [].
 */
export function loadCustomerDisbursements(
  manager: EntityManager,
  order: Pick<ServiceOrder, 'id' | 'customerId'>,
): Promise<DisbursementStatusView[]> {
  return loadRecipientDisbursements(manager, order.id, {
    customerId: order.customerId,
  });
}

/**
 * ĐỌC các lệnh chi của đơn mà người nhận là VƯỜN của đơn — để vườn biết từng khoản đã chuyển chưa:
 * PAYOUT (tiền công), SECURITY_RETURN (trả lại tiền bảo đảm), DECLARED_FORFEIT (tiền khai giá của khách
 * chuyển cho vườn), OVERPAY_RETURN (vườn chuyển dư tiền bảo đảm). Lọc theo `provider_id` → không thấy
 * dòng của khách (REFUND, COMPENSATION...). Không lọc trạng thái đơn: OVERPAY_RETURN và PAYOUT khi khách
 * huỷ muộn có thể sinh trước lúc đơn COMPLETED.
 * Đơn mẫu: vườn nộp 300.000 tiền bảo đảm, tranh chấp phải đền khách 250.000 → 1 dòng SECURITY_RETURN
 * 50.000 PENDING (chờ đối soát); admin chuyển xong → PAID + paidAt + receiptUrl. Đền hết 300.000 → không
 * có dòng SECURITY_RETURN (DB chặn amount > 0).
 */
export function loadProviderDisbursements(
  manager: EntityManager,
  order: Pick<ServiceOrder, 'id' | 'providerId'>,
): Promise<DisbursementStatusView[]> {
  return loadRecipientDisbursements(manager, order.id, {
    providerId: order.providerId,
  });
}
