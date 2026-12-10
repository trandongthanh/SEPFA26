import { HttpException, Logger, Optional } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { plainToInstance } from 'class-transformer';
import { isUUID, validate } from 'class-validator';
import type { Namespace, Socket } from 'socket.io';
import { AccountsService } from '../accounts/accounts.service';
import { TokenService } from '../auth/token.service';
import { RealtimeEmitter } from '../notifications/realtime-emitter.service';
import {
  isOriginAllowed,
  parseAllowedOrigins,
} from '../video-calls/video-call-origin';
import {
  accountRoom,
  socketCorsOrigin,
} from '../video-calls/video-calls.gateway';
import { SendExpertMessageDto } from './dto/send-expert-message.dto';
import { EXPERT_CHAT_WS_EVENTS } from './expert-chat.constants';
import { ExpertChatsService } from './expert-chats.service';

export interface WsSendExpertMessagePayload {
  conversationId: string;
  messageType?: 'TEXT' | 'IMAGE';
  content?: string;
  attachmentUrl?: string;
  clientMessageId?: string;
}

export interface WsConversationPayload {
  conversationId: string;
}

export interface WsTypingPayload {
  conversationId: string;
  isTyping: boolean;
}

export type WsAckResult<T = unknown> =
  { ok: true; data: T } | { ok: false; error: string };

/**
 * Kênh Socket.IO hai chiều cho Hỗ trợ chuyên gia trên namespace `/ws` (dùng chung kết nối với
 * VideoCallsGateway & Notifications).
 * - Server -> Client: `expert_chat.message_new`, `expert_chat.read`, `expert_chat.conversation_updated`, `expert_chat.typing`
 * - Client -> Server: `expert_chat.send`, `expert_chat.read`, `expert_chat.typing`
 */
@WebSocketGateway({
  namespace: '/ws',
  cors: { origin: socketCorsOrigin, credentials: true },
})
export class ExpertChatsGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly logger = new Logger(ExpertChatsGateway.name);

  constructor(
    private readonly expertChats: ExpertChatsService,
    private readonly realtime: RealtimeEmitter,
    @Optional() private readonly tokens?: TokenService,
    @Optional() private readonly accounts?: AccountsService,
  ) {}

  afterInit(server: Namespace): void {
    this.realtime.attachServer(server);
  }

  /**
   * Khi chạy chung với VideoCallsGateway, middleware đã xác thực và gán `socket.data.accountId`.
   * Nếu module chạy độc lập (vd test riêng ExpertChatsModule), fallback xác thực tại đây.
   */
  async handleConnection(socket: Socket): Promise<void> {
    const existingAccountId = (socket.data as { accountId?: string }).accountId;
    if (existingAccountId) {
      return;
    }
    const ok = await this.fallbackAuthenticate(socket);
    if (!ok) {
      socket.disconnect(true);
    }
  }

  @SubscribeMessage(EXPERT_CHAT_WS_EVENTS.SEND)
  async handleSendMessage(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<WsAckResult> {
    const accountId = this.getAccountId(socket);
    if (!accountId) {
      return { ok: false, error: 'UNAUTHORIZED' };
    }
    const payload = isRecord(body) ? body : {};
    const conversationId =
      typeof payload.conversationId === 'string' ? payload.conversationId : '';
    if (!isUUID(conversationId)) {
      return { ok: false, error: 'INVALID_CONVERSATION_ID' };
    }

    const dto = plainToInstance(SendExpertMessageDto, {
      messageType: payload.messageType,
      content: payload.content,
      attachmentUrl: payload.attachmentUrl,
      clientMessageId: payload.clientMessageId,
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (errors.length > 0) {
      return { ok: false, error: 'INVALID_MESSAGE_PAYLOAD' };
    }

    try {
      const message = await this.expertChats.sendMessage(
        accountId,
        conversationId,
        dto,
      );
      return { ok: true, data: message };
    } catch (err) {
      return { ok: false, error: extractErrorCode(err) };
    }
  }

  @SubscribeMessage(EXPERT_CHAT_WS_EVENTS.MARK_READ)
  async handleMarkRead(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<WsAckResult> {
    const accountId = this.getAccountId(socket);
    if (!accountId) {
      return { ok: false, error: 'UNAUTHORIZED' };
    }
    const payload = isRecord(body) ? body : {};
    const conversationId =
      typeof payload.conversationId === 'string' ? payload.conversationId : '';
    if (!isUUID(conversationId)) {
      return { ok: false, error: 'INVALID_CONVERSATION_ID' };
    }

    try {
      const res = await this.expertChats.markAsRead(accountId, conversationId);
      return { ok: true, data: res };
    } catch (err) {
      return { ok: false, error: extractErrorCode(err) };
    }
  }

  @SubscribeMessage(EXPERT_CHAT_WS_EVENTS.CLIENT_TYPING)
  async handleTyping(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<WsAckResult<{ emitted: boolean }>> {
    const accountId = this.getAccountId(socket);
    if (!accountId) {
      return { ok: false, error: 'UNAUTHORIZED' };
    }
    const payload = isRecord(body) ? body : {};
    const conversationId =
      typeof payload.conversationId === 'string' ? payload.conversationId : '';
    if (!isUUID(conversationId) || typeof payload.isTyping !== 'boolean') {
      return { ok: false, error: 'INVALID_TYPING_PAYLOAD' };
    }

    const authz = await this.expertChats.authorizeTyping(
      accountId,
      conversationId,
    );
    if (!authz) {
      return { ok: false, error: 'CONVERSATION_NOT_FOUND' };
    }

    this.realtime.emitToAccount(
      authz.targetAccountId,
      EXPERT_CHAT_WS_EVENTS.TYPING,
      {
        conversationId,
        accountId,
        role: authz.role,
        isTyping: payload.isTyping,
      },
    );
    return { ok: true, data: { emitted: true } };
  }

  private getAccountId(socket: Socket): string | null {
    const id = (socket.data as { accountId?: unknown } | undefined)?.accountId;
    return typeof id === 'string' && id.length > 0 ? id : null;
  }

  private async fallbackAuthenticate(socket: Socket): Promise<boolean> {
    if (!this.tokens || !this.accounts) {
      return false;
    }
    try {
      const allowed = parseAllowedOrigins(process.env.CORS_ORIGIN);
      if (!isOriginAllowed(socket.handshake.headers.origin, allowed)) {
        return false;
      }
      const auth = socket.handshake.auth as Record<string, unknown> | undefined;
      const fromAuth = typeof auth?.token === 'string' ? auth.token : '';
      const header = socket.handshake.headers.authorization ?? '';
      const token = (fromAuth || header).replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return false;
      }
      const payload = this.tokens.verifyAccess(token);
      if (payload.type !== 'access') {
        return false;
      }
      const account = await this.accounts.findAuthenticatableById(payload.sub);
      if (!account) {
        return false;
      }
      (socket.data as { accountId?: string }).accountId = account.id;
      await socket.join(accountRoom(account.id));
      return true;
    } catch (err) {
      this.logger.warn(`Fallback socket auth error: ${String(err)}`);
      return false;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractErrorCode(err: unknown): string {
  if (err instanceof HttpException) {
    const resp = err.getResponse();
    if (typeof resp === 'string') {
      return resp;
    }
    if (isRecord(resp) && typeof resp.message === 'string') {
      return resp.message;
    }
    return err.message;
  }
  return 'INTERNAL_ERROR';
}
