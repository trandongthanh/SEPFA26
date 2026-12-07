import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  EXPERT_CHAT_PROVIDER_TYPES,
  EXPERT_CHAT_ROLES,
  EXPERT_CONVERSATION_STATUSES,
  EXPERT_MESSAGE_TYPES,
  type ExpertChatProviderType,
  type ExpertChatRole,
  type ExpertConversationStatus,
  type ExpertMessageType,
} from '../expert-chat.constants';

export class ExpertSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Chuyên gia Lan Rừng Minh Anh' })
  displayName!: string;

  @ApiProperty({ enum: EXPERT_CHAT_PROVIDER_TYPES })
  providerType!: ExpertChatProviderType;

  @ApiPropertyOptional({ nullable: true })
  bio!: string | null;

  @ApiPropertyOptional({ nullable: true })
  experience!: string | null;

  @ApiPropertyOptional({ nullable: true })
  specialties!: string | null;

  @ApiPropertyOptional({ nullable: true })
  serviceAreas!: string | null;

  @ApiPropertyOptional({ nullable: true })
  ratingAvg!: string | null;

  @ApiPropertyOptional({ nullable: true })
  address!: string | null;
}

export class ExpertListResponseDto {
  @ApiProperty({ type: [ExpertSummaryDto] })
  data!: ExpertSummaryDto[];

  @ApiProperty({ example: 12 })
  total!: number;

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 10 })
  limit!: number;
}

export class ExpertConversationCustomerDto {
  @ApiProperty({ format: 'uuid' })
  accountId!: string;

  @ApiProperty({ example: 'Nguyễn Văn A' })
  fullName!: string;
}

export class ExpertConversationProviderDto {
  @ApiProperty({ format: 'uuid' })
  providerId!: string;

  @ApiProperty({ format: 'uuid' })
  accountId!: string;

  @ApiProperty({ example: 'Chuyên gia Lan Rừng Minh Anh' })
  displayName!: string;

  @ApiProperty({ enum: EXPERT_CHAT_PROVIDER_TYPES })
  providerType!: ExpertChatProviderType;

  @ApiPropertyOptional({ nullable: true })
  specialties!: string | null;

  @ApiPropertyOptional({ nullable: true })
  ratingAvg!: string | null;
}

export class ExpertConversationResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: EXPERT_CONVERSATION_STATUSES })
  status!: ExpertConversationStatus;

  @ApiPropertyOptional({ nullable: true })
  subject!: string | null;

  @ApiProperty({ type: ExpertConversationCustomerDto })
  customer!: ExpertConversationCustomerDto;

  @ApiProperty({ type: ExpertConversationProviderDto })
  provider!: ExpertConversationProviderDto;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  lastMessageId!: string | null;

  @ApiPropertyOptional({ nullable: true })
  lastMessagePreview!: string | null;

  @ApiPropertyOptional({ type: Date, nullable: true })
  lastMessageAt!: Date | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  lastMessageSenderAccountId!: string | null;

  @ApiProperty({ example: 2 })
  unreadCount!: number;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class ExpertConversationListResponseDto {
  @ApiProperty({ type: [ExpertConversationResponseDto] })
  data!: ExpertConversationResponseDto[];

  @ApiProperty({ example: 8 })
  total!: number;

  @ApiProperty({ example: 3 })
  unreadTotal!: number;

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 20 })
  limit!: number;
}

export class ExpertMessageResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  conversationId!: string;

  @ApiProperty({ format: 'uuid' })
  senderAccountId!: string;

  @ApiProperty({ enum: EXPERT_CHAT_ROLES })
  senderRole!: ExpertChatRole;

  @ApiProperty({ enum: EXPERT_MESSAGE_TYPES })
  messageType!: ExpertMessageType;

  @ApiPropertyOptional({ nullable: true })
  content!: string | null;

  @ApiPropertyOptional({ nullable: true })
  attachmentUrl!: string | null;

  @ApiPropertyOptional({ nullable: true })
  clientMessageId!: string | null;

  @ApiProperty({ example: false })
  isRead!: boolean;

  @ApiPropertyOptional({ type: Date, nullable: true })
  readAt!: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class ExpertMessageListResponseDto {
  @ApiProperty({ type: [ExpertMessageResponseDto] })
  data!: ExpertMessageResponseDto[];

  @ApiProperty({ example: false })
  hasMore!: boolean;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  nextCursor!: string | null;
}

export class ExpertChatUnreadCountResponseDto {
  @ApiProperty({ example: 4 })
  unreadCount!: number;
}

export class MarkExpertConversationReadResponseDto {
  @ApiProperty({ format: 'uuid' })
  conversationId!: string;

  @ApiProperty({ example: 3 })
  markedCount!: number;

  @ApiProperty({ example: 0 })
  unreadCount!: number;

  @ApiProperty({ example: 1 })
  totalUnreadCount!: number;

  @ApiProperty({ type: Date })
  readAt!: Date;
}
