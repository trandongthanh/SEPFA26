import { apiClient } from '../config/api';

export type NotificationType =
  | 'ORDER_SUBMITTED'
  | 'ORDER_ACCEPTED'
  | 'ORDER_REJECTED'
  | 'ORDER_EXPIRED'
  | 'AGREEMENT_SIGNED_BY_PARTNER'
  | 'AGREEMENT_COMPLETED'
  | 'ORDER_PAID'
  | 'HANDOVER_STARTED'
  | 'HANDOVER_AWAITING_CONFIRM'
  | 'HANDOVER_CONFIRMED'
  | 'SECURITY_DEPOSIT_PAID'
  | 'ORDER_CANCELLED'
  | 'RETURN_STARTED'
  | 'RETURN_AWAITING_CONFIRM'
  | 'RETURN_CANCELLED'
  | 'ORDER_COMPLETED'
  | 'CARE_REPORT_SUBMITTED'
  | 'ADDON_PROPOSED'
  | 'ADDON_ACCEPTED'
  | 'ADDON_REJECTED'
  | 'ADDON_PAID'
  | 'ADDON_COMPLETED'
  | 'DISPUTE_OPENED'
  | 'DISPUTE_EVIDENCE_ADDED'
  | 'DISPUTE_OFFER_CREATED'
  | 'DISPUTE_OFFER_ACCEPTED'
  | 'DISPUTE_WITHDRAWN'
  | 'DISPUTE_ESCALATED'
  | 'DISPUTE_RESOLVED'
  | 'DISBURSEMENT_PAID'
  | 'PROVIDER_VERIFIED'
  | 'CUSTOMER_VERIFIED'
  | 'PACKAGE_VERIFIED'
  | 'PROFILE_SUBMITTED_FOR_REVIEW'
  | 'VIDEO_CALL_MISSED'
  | 'EXPERT_CHAT_MESSAGE'
  | 'SYSTEM_ANNOUNCEMENT';

export type NotificationRefEntity =
  | 'ORDER'
  | 'DISPUTE'
  | 'ADDON'
  | 'CARE_REPORT'
  | 'DISBURSEMENT'
  | 'PROVIDER_PROFILE'
  | 'CUSTOMER_PROFILE'
  | 'SERVICE_PACKAGE'
  | 'VIDEO_CALL'
  | 'EXPERT_CHAT'
  | 'SYSTEM';

export interface NotificationItem {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  refEntity?: NotificationRefEntity | null;
  refId?: string | null;
  metadata?: Record<string, any> | null;
  isRead: boolean;
  readAt?: string | null;
  createdAt: string;
}

export interface NotificationListResponse {
  data: NotificationItem[];
  total: number;
  unreadCount: number;
  page: number;
  limit: number;
}

export interface QueryNotificationsParams {
  page?: number;
  limit?: number;
  unreadOnly?: boolean;
}

/**
 * Mã đơn mà thông báo trỏ tới. BE để orderId trong metadata với khiếu nại, add-on, tiền hoàn,
 * cuộc gọi nhỡ; báo cáo chăm sóc dùng serviceOrderId; thông báo loại ORDER thì refId chính là mã đơn.
 */
export const getNotificationOrderId = (item: NotificationItem): string | null => {
  const meta = item.metadata ?? {};
  if (typeof meta.orderId === 'string' && meta.orderId) return meta.orderId;
  if (typeof meta.serviceOrderId === 'string' && meta.serviceOrderId) return meta.serviceOrderId;
  if (item.refEntity === 'ORDER' && item.refId) return item.refId;
  return null;
};

export const notificationService = {
  /**
   * Đếm số lượng thông báo chưa đọc của tài khoản
   */
  async getUnreadCount(): Promise<number> {
    const res = await apiClient.get<{ unreadCount: number }>('/notifications/unread-count');
    return res.data.unreadCount;
  },

  /**
   * Lấy danh sách thông báo (phân trang, lọc chưa đọc)
   */
  async getNotifications(params?: QueryNotificationsParams): Promise<NotificationListResponse> {
    const queryParams: Record<string, any> = {
      page: params?.page ?? 1,
      limit: params?.limit ?? 20,
    };
    if (params?.unreadOnly) {
      queryParams.isRead = false;
    }
    const res = await apiClient.get<NotificationListResponse>('/notifications', { params: queryParams });
    return res.data;
  },

  /**
   * Đánh dấu 1 thông báo là đã đọc
   */
  async markAsRead(id: string): Promise<void> {
    await apiClient.patch(`/notifications/${id}/read`);
  },

  /**
   * Đánh dấu tất cả thông báo là đã đọc
   */
  async markAllAsRead(): Promise<{ updatedCount: number }> {
    const res = await apiClient.patch<{ updatedCount: number }>('/notifications/read-all');
    return res.data;
  },

  /**
   * Xóa 1 thông báo
   */
  async deleteNotification(id: string): Promise<void> {
    await apiClient.delete(`/notifications/${id}`);
  },
};

