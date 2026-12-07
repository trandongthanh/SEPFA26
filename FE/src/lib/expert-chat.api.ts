import { api, getApiErrorCode } from './api';

// Khớp DTO của BE (BE/src/expert-chats/dto/expert-chat-response.dto.ts).
// Nhà vườn chỉ trả lời / đóng / mở lại; tạo cuộc trò chuyện là việc của khách (POST chỉ cho CUSTOMER).
export type ExpertConversationStatus = 'OPEN' | 'CLOSED';
export type ExpertChatRole = 'CUSTOMER' | 'PROVIDER';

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
  messageType: 'TEXT' | 'IMAGE';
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
  nextCursor: string | null;
}

// Sự kiện socket trên namespace /ws (BE/src/expert-chats/expert-chat.constants.ts)
export const EXPERT_CHAT_EVENTS = {
  MESSAGE_NEW: 'expert_chat.message_new',
  READ: 'expert_chat.read',
  CONVERSATION_UPDATED: 'expert_chat.conversation_updated',
  TYPING: 'expert_chat.typing',
} as const;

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

/** Mã lỗi BE → câu hiện cho nhà vườn. */
export function expertChatErrorText(err: unknown, fallback: string): string {
  switch (getApiErrorCode(err)) {
    case 'RECIPIENT_UNAVAILABLE':
      return 'Khách hiện không nhận được tin nhắn.';
    case 'CONVERSATION_NOT_FOUND':
      return 'Không tìm thấy cuộc trò chuyện.';
    case 'MESSAGE_CONTENT_TOO_LONG':
      return `Tin nhắn dài tối đa ${MAX_EXPERT_MESSAGE_LENGTH} ký tự.`;
    case 'MESSAGE_CONTENT_REQUIRED':
      return 'Tin nhắn đang trống.';
    default:
      return fallback;
  }
}

const BASE = '/api/v1/expert-chats';

export const expertChatApi = {
  async listConversations(params: {
    status?: ExpertConversationStatus;
    keyword?: string;
    page?: number;
    limit?: number;
  }): Promise<ExpertConversationList> {
    const res = await api.get<ExpertConversationList>(`${BASE}/conversations`, {
      params: { ...params, keyword: params.keyword?.trim() || undefined },
    });
    return res.data;
  },

  async getConversation(id: string): Promise<ExpertConversation> {
    const res = await api.get<ExpertConversation>(`${BASE}/conversations/${id}`);
    return res.data;
  },

  async listMessages(id: string, beforeId?: string, limit = 30): Promise<ExpertMessageList> {
    const res = await api.get<ExpertMessageList>(`${BASE}/conversations/${id}/messages`, {
      params: { beforeId, limit },
    });
    return res.data;
  },

  async sendText(id: string, content: string, clientMessageId: string): Promise<ExpertMessage> {
    const res = await api.post<ExpertMessage>(`${BASE}/conversations/${id}/messages`, {
      messageType: 'TEXT',
      content,
      clientMessageId,
    });
    return res.data;
  },

  async markAsRead(id: string): Promise<{ totalUnreadCount: number }> {
    const res = await api.patch<{ totalUnreadCount: number }>(`${BASE}/conversations/${id}/read`);
    return res.data;
  },

  async updateStatus(id: string, status: ExpertConversationStatus): Promise<ExpertConversation> {
    const res = await api.patch<ExpertConversation>(`${BASE}/conversations/${id}/status`, { status });
    return res.data;
  },

  async getUnreadCount(): Promise<number> {
    const res = await api.get<{ unreadCount: number }>(`${BASE}/unread-count`);
    return res.data.unreadCount ?? 0;
  },
};
