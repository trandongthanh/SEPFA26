import { apiClient } from '../config/api';

// Khớp DTO của BE (BE/src/expert-chats/dto/expert-chat-response.dto.ts).
export type ExpertConversationStatus = 'OPEN' | 'CLOSED';
export type ExpertChatRole = 'CUSTOMER' | 'PROVIDER';
export type ExpertMessageType = 'TEXT' | 'IMAGE';

export const MAX_EXPERT_MESSAGE_LENGTH = 2000;

export interface ExpertConversation {
  id: string;
  status: ExpertConversationStatus;
  subject: string | null;
  customer: { accountId: string; fullName: string };
  provider: {
    providerId: string;
    accountId: string;
    displayName: string;
    providerType: 'NURSERY' | 'EXPERT';
    specialties: string | null;
    ratingAvg: string | null;
  };
  lastMessageId: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  lastMessageSenderAccountId: string | null;
  /** Số tin chưa đọc của chính người đang xem. */
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpertConversationList {
  data: ExpertConversation[];
  total: number;
  unreadTotal: number;
  page: number;
  limit: number;
}

export interface ExpertMessage {
  id: string;
  conversationId: string;
  senderAccountId: string;
  senderRole: ExpertChatRole;
  messageType: ExpertMessageType;
  content: string | null;
  attachmentUrl: string | null;
  clientMessageId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface ExpertMessageList {
  /** Thứ tự cũ → mới. */
  data: ExpertMessage[];
  hasMore: boolean;
  /** Truyền vào beforeId để tải trang cũ hơn. */
  nextCursor: string | null;
}

// Sự kiện socket trên namespace /ws (BE/src/expert-chats/expert-chat.constants.ts)
export interface ExpertChatMessageNewPayload {
  conversationId: string;
  message: ExpertMessage;
  conversation: ExpertConversation;
}
export interface ExpertChatReadPayload {
  conversationId: string;
  readerAccountId: string;
  readerRole: ExpertChatRole;
  markedCount: number;
  readAt: string;
}
export interface ExpertChatConversationUpdatedPayload {
  conversation: ExpertConversation;
}
export interface ExpertChatTypingPayload {
  conversationId: string;
  accountId: string;
  role: ExpertChatRole;
  isTyping: boolean;
}

/** Mã lỗi BE → câu hiện cho khách. */
export const expertChatErrorText = (err: any, fallback: string): string => {
  const raw = err?.response?.data?.message;
  const code = Array.isArray(raw) ? raw[0] : raw;
  switch (code) {
    case 'PROVIDER_NOT_AVAILABLE':
    case 'RECIPIENT_UNAVAILABLE':
      return 'Bên kia tạm thời không nhận tin nhắn.';
    case 'PROVIDER_NOT_FOUND':
    case 'CONVERSATION_NOT_FOUND':
      return 'Không tìm thấy cuộc trò chuyện.';
    case 'MESSAGE_CONTENT_TOO_LONG':
      return `Tin nhắn dài tối đa ${MAX_EXPERT_MESSAGE_LENGTH} ký tự.`;
    case 'MESSAGE_CONTENT_REQUIRED':
      return 'Tin nhắn đang trống.';
    default:
      return fallback;
  }
};

export const expertChatService = {
  /** Mở (hoặc lấy lại) cuộc trò chuyện với vườn / chuyên gia. BE tự mở lại nếu đang đóng. */
  async startConversation(providerId: string): Promise<ExpertConversation> {
    const res = await apiClient.post<ExpertConversation>('/expert-chats/conversations', { providerId });
    return res.data;
  },

  async listConversations(params: {
    status?: ExpertConversationStatus;
    page?: number;
    limit?: number;
  }): Promise<ExpertConversationList> {
    const res = await apiClient.get<ExpertConversationList>('/expert-chats/conversations', { params });
    return res.data;
  },

  async getConversation(conversationId: string): Promise<ExpertConversation> {
    const res = await apiClient.get<ExpertConversation>(`/expert-chats/conversations/${conversationId}`);
    return res.data;
  },

  async listMessages(conversationId: string, beforeId?: string, limit = 30): Promise<ExpertMessageList> {
    const res = await apiClient.get<ExpertMessageList>(
      `/expert-chats/conversations/${conversationId}/messages`,
      { params: { beforeId, limit } },
    );
    return res.data;
  },

  async sendText(conversationId: string, content: string, clientMessageId: string): Promise<ExpertMessage> {
    const res = await apiClient.post<ExpertMessage>(`/expert-chats/conversations/${conversationId}/messages`, {
      messageType: 'TEXT',
      content,
      clientMessageId,
    });
    return res.data;
  },

  async markAsRead(conversationId: string): Promise<{ totalUnreadCount: number }> {
    const res = await apiClient.patch<{ totalUnreadCount: number }>(
      `/expert-chats/conversations/${conversationId}/read`,
    );
    return res.data;
  },

  async updateStatus(conversationId: string, status: ExpertConversationStatus): Promise<ExpertConversation> {
    const res = await apiClient.patch<ExpertConversation>(
      `/expert-chats/conversations/${conversationId}/status`,
      { status },
    );
    return res.data;
  },

  async getUnreadCount(): Promise<number> {
    const res = await apiClient.get<{ unreadCount: number }>('/expert-chats/unread-count');
    return res.data.unreadCount ?? 0;
  },
};
