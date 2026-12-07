import type {
  ExpertConversationResponseDto,
  ExpertMessageResponseDto,
  ExpertSummaryDto,
} from './dto/expert-chat-response.dto';
import type { ExpertConversation } from './entities/expert-conversation.entity';
import type { ExpertMessage } from './entities/expert-message.entity';
import type { ExpertChatRole } from './expert-chat.constants';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';

export function toExpertSummary(profile: ProviderProfile): ExpertSummaryDto {
  return {
    id: profile.id,
    displayName: profile.displayName,
    providerType: profile.providerType,
    bio: profile.bio ?? null,
    experience: profile.experience ?? null,
    specialties: profile.specialties ?? null,
    serviceAreas: profile.serviceAreas ?? null,
    ratingAvg: profile.ratingAvg ?? null,
    address: profile.address ?? null,
  };
}

export function toExpertConversationView(
  conversation: ExpertConversation,
  viewerRole: ExpertChatRole,
): ExpertConversationResponseDto {
  const unreadCount =
    viewerRole === 'CUSTOMER'
      ? conversation.customerUnreadCount
      : conversation.providerUnreadCount;

  return {
    id: conversation.id,
    status: conversation.status,
    subject: conversation.subject ?? null,
    customer: {
      accountId: conversation.customerAccountId,
      fullName: conversation.customerAccount?.fullName ?? 'Khách hàng',
    },
    provider: {
      providerId: conversation.providerId,
      accountId: conversation.providerAccountId,
      displayName: conversation.provider?.displayName ?? 'Chuyên gia',
      providerType: conversation.provider?.providerType ?? 'EXPERT',
      specialties: conversation.provider?.specialties ?? null,
      ratingAvg: conversation.provider?.ratingAvg ?? null,
    },
    lastMessageId: conversation.lastMessageId ?? null,
    lastMessagePreview: conversation.lastMessagePreview ?? null,
    lastMessageAt: conversation.lastMessageAt ?? null,
    lastMessageSenderAccountId: conversation.lastMessageSenderAccountId ?? null,
    unreadCount,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
  };
}

export function toExpertMessageView(
  message: ExpertMessage,
): ExpertMessageResponseDto {
  return {
    id: message.id,
    conversationId: message.conversationId,
    senderAccountId: message.senderAccountId,
    senderRole: message.senderRole,
    messageType: message.messageType,
    content: message.content ?? null,
    attachmentUrl: message.attachmentUrl ?? null,
    clientMessageId: message.clientMessageId ?? null,
    isRead: message.isRead,
    readAt: message.readAt ?? null,
    createdAt: message.createdAt,
  };
}
