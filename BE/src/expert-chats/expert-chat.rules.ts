import { BadRequestException } from '@nestjs/common';
import {
  MAX_EXPERT_MESSAGE_LENGTH,
  MESSAGE_PREVIEW_MAX_LENGTH,
  type ExpertChatRole,
  type ExpertMessageType,
} from './expert-chat.constants';

export interface ValidatedMessagePayload {
  messageType: ExpertMessageType;
  content: string | null;
  attachmentUrl: string | null;
}

/**
 * Xác định vai trò của caller trong hội thoại (CUSTOMER hoặc PROVIDER);
 * trả null nếu caller không phải một trong hai bên (chống IDOR).
 */
export function resolveParticipantRole(
  accountId: string,
  conversation: { customerAccountId: string; providerAccountId: string },
): ExpertChatRole | null {
  if (accountId === conversation.customerAccountId) {
    return 'CUSTOMER';
  }
  if (accountId === conversation.providerAccountId) {
    return 'PROVIDER';
  }
  return null;
}

/** Account ID của đối phương trong hội thoại 1-1. */
export function counterpartAccountId(
  role: ExpertChatRole,
  conversation: { customerAccountId: string; providerAccountId: string },
): string {
  return role === 'CUSTOMER'
    ? conversation.providerAccountId
    : conversation.customerAccountId;
}

/**
 * Chuẩn hoá và kiểm tra nội dung tin nhắn:
 * - TEXT: bắt buộc có `content` không rỗng sau trim (1..2000 ký tự).
 * - IMAGE: bắt buộc có `attachmentUrl`; `content` là chú thích tuỳ chọn.
 */
export function validateMessagePayload(input: {
  messageType?: ExpertMessageType;
  content?: string | null;
  attachmentUrl?: string | null;
}): ValidatedMessagePayload {
  const messageType: ExpertMessageType = input.messageType ?? 'TEXT';
  const trimmedContent =
    typeof input.content === 'string' ? input.content.trim() : '';
  const content = trimmedContent.length > 0 ? trimmedContent : null;
  const trimmedUrl =
    typeof input.attachmentUrl === 'string' ? input.attachmentUrl.trim() : '';
  const attachmentUrl = trimmedUrl.length > 0 ? trimmedUrl : null;

  if (content && content.length > MAX_EXPERT_MESSAGE_LENGTH) {
    throw new BadRequestException('MESSAGE_CONTENT_TOO_LONG');
  }

  if (messageType === 'TEXT') {
    if (!content) {
      throw new BadRequestException('MESSAGE_CONTENT_REQUIRED');
    }
    return { messageType, content, attachmentUrl: null };
  }

  if (!attachmentUrl) {
    throw new BadRequestException('ATTACHMENT_URL_REQUIRED');
  }
  return { messageType, content, attachmentUrl };
}

/** Đoạn xem trước ngắn cho danh sách hội thoại (tối đa 120 ký tự). */
export function buildMessagePreview(
  messageType: ExpertMessageType,
  content: string | null,
): string {
  if (content && content.length > 0) {
    if (content.length <= MESSAGE_PREVIEW_MAX_LENGTH) {
      return content;
    }
    return `${content.slice(0, MESSAGE_PREVIEW_MAX_LENGTH - 3)}...`;
  }
  return messageType === 'IMAGE' ? '[Hình ảnh]' : '';
}
