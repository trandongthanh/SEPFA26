import { api } from './api';

/**
 * Khiếu nại phí lấy cây (BE f7c3a95, orders/pickup-fee-complaint.controller.ts).
 * Khách khiếu nại trong 3 ngày khi vườn giữ phí lấy cây (PLANTS_REJECTED / CUSTOMER_ABSENT / CUSTOMER_DECLINED /
 * CONFIRM_TIMEOUT); lệnh chi cho vườn bị giữ tới khi Admin phán.
 */
export type PickupFeeComplaintStatus = 'OPEN' | 'UPHELD' | 'REJECTED';

export interface PickupFeeComplaintListItem {
  id: string;
  orderId: string;
  orderCode: string;
  cancelCode: string | null;
  customerName: string | null;
  providerName: string | null;
  pickupFee: string;
  status: PickupFeeComplaintStatus;
  // Khách đúng mà tiền đã chuyển cho vườn từ trước: Admin thu lại / hoàn khách bằng tay.
  needsManualRefund: boolean;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ComplaintPhoto {
  photoUrl: string;
  caption?: string | null;
  evidenceType?: string | null;
  gpsLat?: string | null;
  gpsLng?: string | null;
  distanceM?: number | null;
  createdAt?: string;
}

export interface PickupFeeComplaintDetail {
  id: string;
  status: PickupFeeComplaintStatus;
  reason: string;
  photoUrls: string[];
  createdAt: string;
  dueAt: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  order: {
    id: string;
    orderCode: string;
    cancelCode: string | null;
    cancelReason: string | null;
    cancelledAt: string | null;
    scheduledPickupAt: string;
    pickupAddress: string;
    pickupGpsLat: string | null;
    pickupGpsLng: string | null;
  };
  customer: { id: string; fullName: string | null };
  provider: { id: string; displayName: string | null; cancelledOrderCount: number };
  payout: {
    id: string;
    amount: string;
    status: 'PENDING' | 'PAID' | 'CANCELLED';
    holdReason: 'PICKUP_FEE_COMPLAINT' | null;
    eligibleAt: string;
    paidAt: string | null;
  } | null;
  handoverStartedAt: string | null;
  cancelPhotos: ComplaintPhoto[];
  plants: {
    plantId: string;
    name: string;
    speciesName: string | null;
    handoverDecision: string | null;
    rejectReason: 'POOR_CONDITION' | 'WRONG_PLANT' | 'CANNOT_CARE' | null;
    riskParts: string[] | null;
    customerPhotos: ComplaintPhoto[];
    assessments: {
      id: string;
      assessedAt: string;
      leafCondition: string | null;
      stemCondition: string | null;
      rootCondition: string | null;
      riskParts: string[] | null;
      rejectReason: string | null;
      note: string | null;
      photos: ComplaintPhoto[];
    }[];
  }[];
}

export const pickupFeeComplaintApi = {
  list: async (params: { status?: PickupFeeComplaintStatus; page?: number; limit?: number }) => {
    const res = await api.get<{ data: PickupFeeComplaintListItem[]; total: number; page: number; limit: number }>(
      '/api/v1/admin/pickup-fee-complaints',
      { params },
    );
    return res.data;
  },
  get: async (id: string) => {
    const res = await api.get<PickupFeeComplaintDetail>(`/api/v1/admin/pickup-fee-complaints/${id}`);
    return res.data;
  },
  resolve: async (id: string, payload: { decision: 'UPHELD' | 'REJECTED'; note: string }) => {
    const res = await api.post<{ id: string; status: string; moneyOutcome: 'REFUNDED' | 'PROVIDER_KEEPS' | 'MANUAL'; amount: string }>(
      `/api/v1/admin/pickup-fee-complaints/${id}/resolve`,
      payload,
    );
    return res.data;
  },
};

export const CANCEL_CODE_LABEL: Record<string, string> = {
  PLANTS_REJECTED: 'Vườn từ chối hết cây',
  CUSTOMER_ABSENT: 'Khách vắng nhà',
  CUSTOMER_DECLINED: 'Khách không giao cây',
  CONFIRM_TIMEOUT: 'Khách không trả lời biên bản',
};
export const REJECT_REASON_LABEL: Record<string, string> = {
  POOR_CONDITION: 'Cây yếu (có bộ phận Xấu)',
  WRONG_PLANT: 'Không đúng cây khách đăng',
  CANNOT_CARE: 'Vườn không chăm được',
};
export const COMPLAINT_STATUS: Record<PickupFeeComplaintStatus, { label: string; color: string }> = {
  OPEN: { label: 'Chờ phán', color: 'gold' },
  UPHELD: { label: 'Khách đúng', color: 'red' },
  REJECTED: { label: 'Vườn đúng', color: 'green' },
};
