import { apiClient } from '../config/api';

// Phiếu báo đã chuyển tiền: khách chuyển tiền nhưng hệ thống không ghi nhận được vào đơn
// (sai nội dung, thiếu tiền, chuyển trễ, trả 2 lần). Admin đối chiếu ảnh sao kê rồi hoàn khoản đó lại.
export type PaymentClaimStatus = 'OPEN' | 'RESOLVED' | 'REJECTED';

// Luật BE (payment-claim-rules.ts / create-payment-claim.dto.ts)
export const PAYMENT_CLAIM_MAX_PHOTOS = 3;
export const PAYMENT_CLAIM_MAX_OPEN = 3;
export const PAYMENT_CLAIM_NOTE_MAX = 500;
export const PAYMENT_CLAIM_MAX_AMOUNT = 10_000_000_000;

export interface PaymentClaimItem {
  id: string;
  serviceOrderId: string;
  party: 'CUSTOMER' | 'PROVIDER';
  amount: string | number;
  transferredAt: string | null;
  note: string | null;
  status: PaymentClaimStatus;
  rejectReason: string | null;
  createdAt: string;
  handledAt: string | null;
  transactionId: string | null;
  photos: { id: string; photoUrl: string }[];
  // Lệnh chi hoàn tiền tạo ra khi admin chốt phiếu; null khi phiếu chưa được hoàn.
  refund: {
    status: 'PENDING' | 'PAID' | null;
    paidAt: string | null;
    receiptUrl: string | null;
  } | null;
}

export interface CreatePaymentClaimPayload {
  amount: number;
  transferredAt?: string;
  note?: string;
  photos: { photoUrl: string }[];
}

export const paymentClaimService = {
  /** Phiếu của chính mình trên đơn, mới nhất lên đầu (GET /orders/:orderId/payment-claims) */
  async listForOrder(orderId: string): Promise<PaymentClaimItem[]> {
    const res = await apiClient.get<PaymentClaimItem[]>(`/orders/${orderId}/payment-claims`);
    return Array.isArray(res.data) ? res.data : [];
  },

  /** Nộp phiếu kèm 1–3 ảnh sao kê (POST /orders/:orderId/payment-claims) */
  async create(orderId: string, payload: CreatePaymentClaimPayload): Promise<PaymentClaimItem> {
    const res = await apiClient.post<PaymentClaimItem>(`/orders/${orderId}/payment-claims`, payload);
    return res.data;
  },
};
