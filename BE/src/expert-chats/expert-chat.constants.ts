export const EXPERT_CONVERSATION_STATUSES = ['OPEN', 'CLOSED'] as const;
export type ExpertConversationStatus =
  (typeof EXPERT_CONVERSATION_STATUSES)[number];

export const EXPERT_MESSAGE_TYPES = ['TEXT', 'IMAGE'] as const;
export type ExpertMessageType = (typeof EXPERT_MESSAGE_TYPES)[number];

export const EXPERT_CHAT_ROLES = ['CUSTOMER', 'PROVIDER'] as const;
export type ExpertChatRole = (typeof EXPERT_CHAT_ROLES)[number];

export const EXPERT_CHAT_PROVIDER_TYPES = ['NURSERY', 'EXPERT'] as const;
export type ExpertChatProviderType =
  (typeof EXPERT_CHAT_PROVIDER_TYPES)[number];

export const MAX_EXPERT_MESSAGE_LENGTH = 2000;
export const MAX_EXPERT_SUBJECT_LENGTH = 200;
export const MAX_CLIENT_MESSAGE_ID_LENGTH = 100;
export const MESSAGE_PREVIEW_MAX_LENGTH = 120;
export const DEFAULT_MESSAGES_LIMIT = 30;
export const MAX_MESSAGES_LIMIT = 100;

export const EXPERT_CHAT_WS_EVENTS = {
  // Server -> Client (gửi qua room account:<accountId> trên namespace /ws)
  MESSAGE_NEW: 'expert_chat.message_new',
  READ: 'expert_chat.read',
  CONVERSATION_UPDATED: 'expert_chat.conversation_updated',
  TYPING: 'expert_chat.typing',
  // Client -> Server (emit trên namespace /ws kèm Ack callback)
  SEND: 'expert_chat.send',
  MARK_READ: 'expert_chat.read',
  CLIENT_TYPING: 'expert_chat.typing',
} as const;
