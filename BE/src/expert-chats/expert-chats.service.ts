import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Not, Repository } from 'typeorm';
import { Account } from '../accounts/entities/account.entity';
import { likePattern, unaccentSql } from '../common/search';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeEmitter } from '../notifications/realtime-emitter.service';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { CreateExpertConversationDto } from './dto/create-expert-conversation.dto';
import type {
  ExpertChatUnreadCountResponseDto,
  ExpertConversationListResponseDto,
  ExpertConversationResponseDto,
  ExpertListResponseDto,
  ExpertMessageListResponseDto,
  ExpertMessageResponseDto,
  MarkExpertConversationReadResponseDto,
} from './dto/expert-chat-response.dto';
import { QueryExpertConversationsDto } from './dto/query-expert-conversations.dto';
import { QueryExpertMessagesDto } from './dto/query-expert-messages.dto';
import { QueryExpertsDto } from './dto/query-experts.dto';
import { SendExpertMessageDto } from './dto/send-expert-message.dto';
import { UpdateConversationStatusDto } from './dto/update-conversation-status.dto';
import { ExpertConversation } from './entities/expert-conversation.entity';
import { ExpertMessage } from './entities/expert-message.entity';
import {
  EXPERT_CHAT_WS_EVENTS,
  type ExpertChatRole,
} from './expert-chat.constants';
import {
  toExpertConversationView,
  toExpertMessageView,
  toExpertSummary,
} from './expert-chat.mapper';
import {
  buildMessagePreview,
  counterpartAccountId,
  resolveParticipantRole,
  validateMessagePayload,
} from './expert-chat.rules';

const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class ExpertChatsService {
  constructor(
    @InjectRepository(ExpertConversation)
    private readonly conversationRepo: Repository<ExpertConversation>,
    @InjectRepository(ExpertMessage)
    private readonly messageRepo: Repository<ExpertMessage>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    @InjectRepository(Account)
    private readonly accountRepo: Repository<Account>,
    private readonly dataSource: DataSource,
    private readonly realtime: RealtimeEmitter,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * Danh bạ chuyên gia / nhà vườn đã duyệt cho phần Hỗ trợ chuyên gia.
   * Mặc định lọc EXPERT; dùng type=ALL để xem cả NURSERY. Không lộ accountId hay thông tin nhạy cảm.
   */
  async listExperts(query: QueryExpertsDto): Promise<ExpertListResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;

    const qb = this.providerRepo
      .createQueryBuilder('p')
      .innerJoin('p.account', 'a')
      .where('p.verification_status = :status', { status: 'APPROVED' })
      .andWhere('a.status <> :suspended', { suspended: 'SUSPENDED' });

    if (query.type !== 'ALL') {
      qb.andWhere('p.provider_type = :type', { type: query.type });
    }

    const kwPattern = likePattern(query.keyword);
    if (kwPattern) {
      qb.andWhere(
        `(${unaccentSql('p.display_name')} LIKE :kw ESCAPE '\\' OR ${unaccentSql("COALESCE(p.specialties, '')")} LIKE :kw ESCAPE '\\' OR ${unaccentSql("COALESCE(p.bio, '')")} LIKE :kw ESCAPE '\\')`,
        { kw: kwPattern },
      );
    }

    qb.orderBy('p.rating_avg', 'DESC', 'NULLS LAST')
      .addOrderBy('p.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [rows, total] = await qb.getManyAndCount();
    return {
      data: rows.map(toExpertSummary),
      total,
      page,
      limit,
    };
  }

  /**
   * POST /expert-chats/conversations — Customer mở (hoặc lấy lại) hội thoại 1-1 với chuyên gia/nhà vườn.
   * Idempotent theo cặp (customerAccountId, providerId); nếu hội thoại đang CLOSED thì tự mở lại OPEN.
   */
  async startOrGetConversation(
    customerAccountId: string,
    dto: CreateExpertConversationDto,
  ): Promise<ExpertConversationResponseDto> {
    const provider = await this.providerRepo.findOne({
      where: { id: dto.providerId },
      relations: { account: true },
    });
    if (!provider) {
      throw new NotFoundException('PROVIDER_NOT_FOUND');
    }
    if (
      provider.verificationStatus !== 'APPROVED' ||
      !provider.account ||
      provider.account.status === 'SUSPENDED'
    ) {
      throw new ConflictException('PROVIDER_NOT_AVAILABLE');
    }
    if (provider.accountId === customerAccountId) {
      throw new BadRequestException('CANNOT_CHAT_WITH_SELF');
    }

    const trimmedSubject =
      dto.subject && dto.subject.trim().length > 0 ? dto.subject.trim() : null;

    let shouldEmitUpdate = false;
    const saved = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ExpertConversation);
      const existedBefore = await repo.exists({
        where: { customerAccountId, providerId: provider.id },
      });

      if (!existedBefore) {
        await repo
          .createQueryBuilder()
          .insert()
          .into(ExpertConversation)
          .values({
            customerAccountId,
            providerId: provider.id,
            providerAccountId: provider.accountId,
            status: 'OPEN',
            subject: trimmedSubject,
          })
          .orIgnore()
          .execute();
      }

      const conv = await repo.findOneOrFail({
        where: { customerAccountId, providerId: provider.id },
        lock: { mode: 'pessimistic_write' },
      });

      let dirty = false;

      if (conv.status === 'CLOSED') {
        conv.status = 'OPEN';
        dirty = true;
      }
      if (trimmedSubject !== null && conv.subject !== trimmedSubject) {
        conv.subject = trimmedSubject;
        dirty = true;
      }

      if (dirty) {
        await repo.save(conv);
      }
      shouldEmitUpdate = !existedBefore || dirty;
      return this.loadConversationWithParticipants(manager, conv.id);
    });

    if (shouldEmitUpdate) {
      this.emitConversationUpdated(saved);
    }
    return toExpertConversationView(saved, 'CUSTOMER');
  }

  /**
   * GET /expert-chats/conversations — Danh sách hội thoại của Customer hoặc Provider hiện tại.
   */
  async listConversations(
    accountId: string,
    query: QueryExpertConversationsDto,
  ): Promise<ExpertConversationListResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.conversationRepo
      .createQueryBuilder('c')
      .leftJoinAndSelect('c.customerAccount', 'ca')
      .leftJoinAndSelect('c.provider', 'p')
      .where(
        '(c.customer_account_id = :accountId OR c.provider_account_id = :accountId)',
        {
          accountId,
        },
      );

    if (query.status) {
      qb.andWhere('c.status = :status', { status: query.status });
    }
    if (query.providerType) {
      qb.andWhere('p.provider_type = :providerType', {
        providerType: query.providerType,
      });
    }

    const kwPattern = likePattern(query.keyword);
    if (kwPattern) {
      qb.andWhere(
        `(${unaccentSql("COALESCE(p.display_name, '')")} LIKE :kw ESCAPE '\\' OR ${unaccentSql("COALESCE(ca.full_name, '')")} LIKE :kw ESCAPE '\\' OR ${unaccentSql("COALESCE(c.subject, '')")} LIKE :kw ESCAPE '\\' OR ${unaccentSql("COALESCE(c.last_message_preview, '')")} LIKE :kw ESCAPE '\\')`,
        { kw: kwPattern },
      );
    }

    qb.addSelect('COALESCE(c.last_message_at, c.created_at)', 'sort_at')
      .orderBy('sort_at', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit);

    const [[rows, total], { unreadCount: unreadTotal }] = await Promise.all([
      qb.getManyAndCount(),
      this.getUnreadCount(accountId),
    ]);

    return {
      data: rows.map((row) => {
        const role = resolveParticipantRole(accountId, row) ?? 'CUSTOMER';
        return toExpertConversationView(row, role);
      }),
      total,
      unreadTotal,
      page,
      limit,
    };
  }

  async getUnreadCount(
    accountId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<ExpertChatUnreadCountResponseDto> {
    const raw = await manager
      .getRepository(ExpertConversation)
      .createQueryBuilder('c')
      .select(
        'COALESCE(SUM(CASE WHEN c.customer_account_id = :accountId THEN c.customer_unread_count ELSE c.provider_unread_count END), 0)',
        'unreadTotal',
      )
      .where(
        '(c.customer_account_id = :accountId OR c.provider_account_id = :accountId)',
        { accountId },
      )
      .getRawOne<{ unreadTotal: string }>();

    return { unreadCount: Number(raw?.unreadTotal ?? 0) };
  }

  async getConversation(
    accountId: string,
    conversationId: string,
  ): Promise<ExpertConversationResponseDto> {
    const conv = await this.loadConversationWithParticipants(
      this.dataSource.manager,
      conversationId,
    );
    const role = resolveParticipantRole(accountId, conv);
    if (!role) {
      throw new NotFoundException('CONVERSATION_NOT_FOUND');
    }
    return toExpertConversationView(conv, role);
  }

  /**
   * GET /expert-chats/conversations/:conversationId/messages — Cursor pagination theo beforeId.
   * Trả thứ tự tăng dần theo thời gian (cũ → mới) để UI chat render trực tiếp.
   */
  async listMessages(
    accountId: string,
    conversationId: string,
    query: QueryExpertMessagesDto,
  ): Promise<ExpertMessageListResponseDto> {
    const conv = await this.conversationRepo.findOne({
      where: { id: conversationId },
    });
    if (!conv || !resolveParticipantRole(accountId, conv)) {
      throw new NotFoundException('CONVERSATION_NOT_FOUND');
    }

    const limit = query.limit ?? 30;
    const qb = this.messageRepo
      .createQueryBuilder('m')
      .where('m.conversation_id = :conversationId', { conversationId });

    if (query.beforeId) {
      const anchor = await this.messageRepo.findOne({
        where: { id: query.beforeId, conversationId },
      });
      if (!anchor) {
        throw new NotFoundException('MESSAGE_NOT_FOUND');
      }
      qb.andWhere(
        '(m.created_at < :anchorCreatedAt OR (m.created_at = :anchorCreatedAt AND m.id < :anchorId))',
        {
          anchorCreatedAt: anchor.createdAt,
          anchorId: anchor.id,
        },
      );
    }

    qb.orderBy('m.created_at', 'DESC')
      .addOrderBy('m.id', 'DESC')
      .take(limit + 1);

    const rows = await qb.getMany();
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const chronological = [...pageRows].reverse();
    const nextCursor =
      hasMore && chronological.length > 0 ? chronological[0].id : null;

    return {
      data: chronological.map(toExpertMessageView),
      hasMore,
      nextCursor,
    };
  }

  /**
   * Gửi tin nhắn (dùng chung cho cả REST POST và Socket.IO `expert_chat.send`).
   * Ghi DB + cập nhật unread trong 1 transaction có khóa bi quan; phát socket + notification SAU commit.
   */
  async sendMessage(
    accountId: string,
    conversationId: string,
    dto: SendExpertMessageDto,
  ): Promise<ExpertMessageResponseDto> {
    const payload = validateMessagePayload(dto);
    const clientMessageId =
      dto.clientMessageId && dto.clientMessageId.trim().length > 0
        ? dto.clientMessageId.trim()
        : null;

    let outcome: {
      message: ExpertMessage;
      conv: ExpertConversation;
      senderName: string;
      senderRole: ExpertChatRole;
      recipientAccountId: string;
      duplicate: boolean;
    };

    try {
      outcome = await this.runSendMessageTx(
        accountId,
        conversationId,
        payload,
        clientMessageId,
      );
    } catch (err) {
      const pgCode = (err as { code?: string }).code;
      if (pgCode === PG_UNIQUE_VIOLATION && clientMessageId) {
        const existing = await this.messageRepo.findOne({
          where: {
            conversationId,
            senderAccountId: accountId,
            clientMessageId,
          },
        });
        if (existing) {
          return toExpertMessageView(existing);
        }
      }
      throw err;
    }

    const messageView = toExpertMessageView(outcome.message);
    if (!outcome.duplicate) {
      this.emitNewMessage(outcome.conv, messageView);
      const bodyPreview = buildMessagePreview(
        outcome.message.messageType,
        outcome.message.content,
      );
      await this.notifications?.sendSafe({
        accountId: outcome.recipientAccountId,
        type: 'EXPERT_CHAT_MESSAGE',
        title:
          outcome.senderRole === 'CUSTOMER'
            ? `Tin nhắn hỗ trợ mới từ ${outcome.senderName}`
            : `Phản hồi từ chuyên gia ${outcome.conv.provider?.displayName ?? outcome.senderName}`,
        body: bodyPreview,
        refEntity: 'EXPERT_CHAT',
        refId: outcome.conv.id,
        metadata: {
          conversationId: outcome.conv.id,
          messageId: outcome.message.id,
          senderAccountId: accountId,
          senderRole: outcome.senderRole,
          providerId: outcome.conv.providerId,
        },
      });
    }

    return messageView;
  }

  private async runSendMessageTx(
    accountId: string,
    conversationId: string,
    payload: ReturnType<typeof validateMessagePayload>,
    clientMessageId: string | null,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(ExpertConversation, {
        where: { id: conversationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new NotFoundException('CONVERSATION_NOT_FOUND');
      }

      const senderRole = resolveParticipantRole(accountId, locked);
      if (!senderRole) {
        throw new NotFoundException('CONVERSATION_NOT_FOUND');
      }

      const recipientId = counterpartAccountId(senderRole, locked);
      const [senderAccount, recipientAccount, provider] = await Promise.all([
        manager.findOne(Account, { where: { id: accountId } }),
        manager.findOne(Account, { where: { id: recipientId } }),
        manager.findOne(ProviderProfile, { where: { id: locked.providerId } }),
      ]);

      if (
        !recipientAccount ||
        recipientAccount.status === 'SUSPENDED' ||
        !provider ||
        provider.verificationStatus !== 'APPROVED'
      ) {
        throw new ConflictException('RECIPIENT_UNAVAILABLE');
      }

      if (clientMessageId) {
        const existing = await manager.findOne(ExpertMessage, {
          where: {
            conversationId: locked.id,
            senderAccountId: accountId,
            clientMessageId,
          },
        });
        if (existing) {
          const fullConv = await this.loadConversationWithParticipants(
            manager,
            locked.id,
          );
          return {
            message: existing,
            conv: fullConv,
            senderName: senderAccount?.fullName ?? 'Người dùng',
            senderRole,
            recipientAccountId: recipientId,
            duplicate: true,
          };
        }
      }

      const savedMessage = await manager.save(
        manager.create(ExpertMessage, {
          conversationId: locked.id,
          senderAccountId: accountId,
          senderRole,
          messageType: payload.messageType,
          content: payload.content,
          attachmentUrl: payload.attachmentUrl,
          clientMessageId,
          isRead: false,
          readAt: null,
        }),
      );

      locked.status = 'OPEN';
      locked.lastMessageId = savedMessage.id;
      locked.lastMessagePreview = buildMessagePreview(
        payload.messageType,
        payload.content,
      );
      locked.lastMessageAt = savedMessage.createdAt;
      locked.lastMessageSenderAccountId = accountId;
      if (senderRole === 'CUSTOMER') {
        locked.providerUnreadCount += 1;
      } else {
        locked.customerUnreadCount += 1;
      }
      await manager.save(locked);

      const fullConv = await this.loadConversationWithParticipants(
        manager,
        locked.id,
      );
      return {
        message: savedMessage,
        conv: fullConv,
        senderName: senderAccount?.fullName ?? 'Người dùng',
        senderRole,
        recipientAccountId: recipientId,
        duplicate: false,
      };
    });
  }

  /**
   * Đánh dấu toàn bộ tin nhắn chưa đọc từ đối phương là đã đọc (REST PATCH & WS `expert_chat.read`).
   */
  async markAsRead(
    accountId: string,
    conversationId: string,
  ): Promise<MarkExpertConversationReadResponseDto> {
    const now = new Date();

    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(ExpertConversation, {
        where: { id: conversationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new NotFoundException('CONVERSATION_NOT_FOUND');
      }

      const readerRole = resolveParticipantRole(accountId, locked);
      if (!readerRole) {
        throw new NotFoundException('CONVERSATION_NOT_FOUND');
      }

      const updateRes = await manager.update(
        ExpertMessage,
        {
          conversationId,
          senderAccountId: Not(accountId),
          isRead: false,
        },
        {
          isRead: true,
          readAt: now,
        },
      );
      const markedCount = updateRes.affected ?? 0;

      const hadUnread =
        readerRole === 'CUSTOMER'
          ? locked.customerUnreadCount > 0
          : locked.providerUnreadCount > 0;

      if (readerRole === 'CUSTOMER') {
        locked.customerUnreadCount = 0;
      } else {
        locked.providerUnreadCount = 0;
      }
      if (hadUnread) {
        await manager.save(locked);
      }

      const { unreadCount: totalUnreadCount } = await this.getUnreadCount(
        accountId,
        manager,
      );

      return {
        conv: locked,
        readerRole,
        markedCount,
        hadUnread,
        totalUnreadCount,
      };
    });

    if (result.markedCount > 0 || result.hadUnread) {
      this.realtime.emitToAccounts(
        [result.conv.customerAccountId, result.conv.providerAccountId],
        EXPERT_CHAT_WS_EVENTS.READ,
        {
          conversationId,
          readerAccountId: accountId,
          readerRole: result.readerRole,
          markedCount: result.markedCount,
          readAt: now.toISOString(),
        },
      );
    }

    return {
      conversationId,
      markedCount: result.markedCount,
      unreadCount: 0,
      totalUnreadCount: result.totalUnreadCount,
      readAt: now,
    };
  }

  /** Đóng hoặc mở lại phiên hỗ trợ chuyên gia (OPEN / CLOSED). */
  async updateStatus(
    accountId: string,
    conversationId: string,
    dto: UpdateConversationStatusDto,
  ): Promise<ExpertConversationResponseDto> {
    let changed = false;
    let viewerRole: ExpertChatRole = 'CUSTOMER';

    const updated = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(ExpertConversation, {
        where: { id: conversationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new NotFoundException('CONVERSATION_NOT_FOUND');
      }
      const role = resolveParticipantRole(accountId, locked);
      if (!role) {
        throw new NotFoundException('CONVERSATION_NOT_FOUND');
      }
      viewerRole = role;

      if (locked.status !== dto.status) {
        locked.status = dto.status;
        await manager.save(locked);
        changed = true;
      }
      return this.loadConversationWithParticipants(manager, locked.id);
    });

    if (changed) {
      this.emitConversationUpdated(updated);
    }
    return toExpertConversationView(updated, viewerRole);
  }

  /** Kiểm tra quyền gửi typing indicator qua WebSocket (không ghi DB). */
  async authorizeTyping(
    accountId: string,
    conversationId: string,
  ): Promise<{ role: ExpertChatRole; targetAccountId: string } | null> {
    const conv = await this.conversationRepo.findOne({
      where: { id: conversationId },
    });
    if (!conv) {
      return null;
    }
    const role = resolveParticipantRole(accountId, conv);
    if (!role) {
      return null;
    }
    return {
      role,
      targetAccountId: counterpartAccountId(role, conv),
    };
  }

  private async loadConversationWithParticipants(
    manager: EntityManager,
    conversationId: string,
  ): Promise<ExpertConversation> {
    const conv = await manager.findOne(ExpertConversation, {
      where: { id: conversationId },
      relations: {
        customerAccount: true,
        provider: true,
      },
    });
    if (!conv) {
      throw new NotFoundException('CONVERSATION_NOT_FOUND');
    }
    return conv;
  }

  private emitNewMessage(
    conv: ExpertConversation,
    message: ExpertMessageResponseDto,
  ): void {
    this.realtime.emitToAccount(
      conv.customerAccountId,
      EXPERT_CHAT_WS_EVENTS.MESSAGE_NEW,
      {
        conversationId: conv.id,
        message,
        conversation: toExpertConversationView(conv, 'CUSTOMER'),
      },
    );
    this.realtime.emitToAccount(
      conv.providerAccountId,
      EXPERT_CHAT_WS_EVENTS.MESSAGE_NEW,
      {
        conversationId: conv.id,
        message,
        conversation: toExpertConversationView(conv, 'PROVIDER'),
      },
    );
  }

  private emitConversationUpdated(conv: ExpertConversation): void {
    this.realtime.emitToAccount(
      conv.customerAccountId,
      EXPERT_CHAT_WS_EVENTS.CONVERSATION_UPDATED,
      {
        conversation: toExpertConversationView(conv, 'CUSTOMER'),
      },
    );
    this.realtime.emitToAccount(
      conv.providerAccountId,
      EXPERT_CHAT_WS_EVENTS.CONVERSATION_UPDATED,
      {
        conversation: toExpertConversationView(conv, 'PROVIDER'),
      },
    );
  }
}
