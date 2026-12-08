import { ConflictException, NotFoundException } from '@nestjs/common';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import type { Account } from '../accounts/entities/account.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeEmitter } from '../notifications/realtime-emitter.service';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import type { ExpertConversation } from './entities/expert-conversation.entity';
import type { ExpertMessage } from './entities/expert-message.entity';
import { EXPERT_CHAT_WS_EVENTS } from './expert-chat.constants';
import { ExpertChatsService } from './expert-chats.service';

const CUS_ACC = '11111111-1111-4111-8111-111111111111';
const PROV_ACC = '22222222-2222-4222-8222-222222222222';
const OTHER_ACC = '33333333-3333-4333-8333-333333333333';
const PROV_ID = '44444444-4444-4444-8444-444444444444';
const CONV_ID = '55555555-5555-4555-8555-555555555555';
const MSG_ID = '66666666-6666-4666-8666-666666666666';

function makeConv(
  overrides: Partial<ExpertConversation> = {},
): ExpertConversation {
  const now = new Date('2026-12-07T10:00:00.000Z');
  return {
    id: CONV_ID,
    customerAccountId: CUS_ACC,
    customerAccount: { id: CUS_ACC, fullName: 'Nguyễn Khách' } as Account,
    providerId: PROV_ID,
    provider: {
      id: PROV_ID,
      accountId: PROV_ACC,
      displayName: 'Chuyên gia Lan',
      providerType: 'EXPERT',
      specialties: 'Hồ điệp',
      ratingAvg: '4.90',
      verificationStatus: 'APPROVED',
    } as ProviderProfile,
    providerAccountId: PROV_ACC,
    providerAccount: { id: PROV_ACC, fullName: 'Chuyên gia Lan' } as Account,
    status: 'OPEN',
    subject: 'Tư vấn bệnh lá',
    lastMessageId: null,
    lastMessagePreview: null,
    lastMessageAt: null,
    lastMessageSenderAccountId: null,
    customerUnreadCount: 0,
    providerUnreadCount: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    ...overrides,
  };
}

describe('ExpertChatsService', () => {
  let conversationRepo: { findOne: jest.Mock };
  let messageRepo: { findOne: jest.Mock };
  let providerRepo: { findOne: jest.Mock };
  let accountRepo: Record<string, jest.Mock>;
  let realtime: { emitToAccount: jest.Mock; emitToAccounts: jest.Mock };
  let notifications: { sendSafe: jest.Mock };
  let manager: {
    getRepository: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let dataSource: { transaction: jest.Mock; manager: unknown };
  let service: ExpertChatsService;

  beforeEach(() => {
    conversationRepo = {
      findOne: jest.fn(),
    };
    messageRepo = {
      findOne: jest.fn(),
    };
    providerRepo = {
      findOne: jest.fn(),
    };
    accountRepo = {};
    realtime = {
      emitToAccount: jest.fn(),
      emitToAccounts: jest.fn(),
    };
    notifications = {
      sendSafe: jest.fn().mockResolvedValue(undefined),
    };
    manager = {
      getRepository: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn(
        (
          _entity: unknown,
          data: Record<string, unknown>,
        ): Record<string, unknown> => ({
          id: MSG_ID,
          createdAt: new Date('2026-12-07T10:05:00.000Z'),
          ...data,
        }),
      ),
      save: jest.fn((entity: unknown) => Promise.resolve(entity)),
      update: jest.fn().mockResolvedValue({ affected: 0 }),
    };
    dataSource = {
      transaction: jest.fn((cb: (m: EntityManager) => Promise<unknown>) =>
        cb(manager as unknown as EntityManager),
      ),
      manager,
    };

    service = new ExpertChatsService(
      conversationRepo as unknown as Repository<ExpertConversation>,
      messageRepo as unknown as Repository<ExpertMessage>,
      providerRepo as unknown as Repository<ProviderProfile>,
      accountRepo as unknown as Repository<Account>,
      dataSource as unknown as DataSource,
      realtime as unknown as RealtimeEmitter,
      notifications as unknown as NotificationsService,
    );
  });

  describe('startOrGetConversation', () => {
    it('không tìm thấy provider → 404 PROVIDER_NOT_FOUND', async () => {
      providerRepo.findOne.mockResolvedValue(null);
      await expect(
        service.startOrGetConversation(CUS_ACC, { providerId: PROV_ID }),
      ).rejects.toThrow(new NotFoundException('PROVIDER_NOT_FOUND'));
    });

    it('provider chưa APPROVED hoặc bị SUSPENDED → 409 PROVIDER_NOT_AVAILABLE', async () => {
      providerRepo.findOne.mockResolvedValue({
        id: PROV_ID,
        accountId: PROV_ACC,
        verificationStatus: 'PENDING',
        account: { id: PROV_ACC, status: 'PENDING' },
      });
      await expect(
        service.startOrGetConversation(CUS_ACC, { providerId: PROV_ID }),
      ).rejects.toThrow(new ConflictException('PROVIDER_NOT_AVAILABLE'));
    });

    it('tạo mới hội thoại và phát expert_chat.conversation_updated cho cả 2 phía', async () => {
      providerRepo.findOne.mockResolvedValue({
        id: PROV_ID,
        accountId: PROV_ACC,
        verificationStatus: 'APPROVED',
        account: { id: PROV_ACC, status: 'ACTIVE' },
      });

      const conv = makeConv();
      const txConvRepo = {
        exists: jest.fn().mockResolvedValue(false),
        createQueryBuilder: jest.fn().mockReturnValue({
          insert: jest.fn().mockReturnThis(),
          into: jest.fn().mockReturnThis(),
          values: jest.fn().mockReturnThis(),
          orIgnore: jest.fn().mockReturnThis(),
          execute: jest.fn().mockResolvedValue(undefined),
        }),
        findOneOrFail: jest.fn().mockResolvedValue(conv),
        save: jest.fn(),
      };
      manager.getRepository.mockReturnValue(txConvRepo);
      manager.findOne.mockResolvedValue(conv);

      const res = await service.startOrGetConversation(CUS_ACC, {
        providerId: PROV_ID,
        subject: '  Tư vấn bệnh lá  ',
      });

      expect(res.id).toBe(CONV_ID);
      expect(res.status).toBe('OPEN');
      expect(realtime.emitToAccount).toHaveBeenCalledTimes(2);
      expect(realtime.emitToAccount).toHaveBeenCalledWith(
        CUS_ACC,
        EXPERT_CHAT_WS_EVENTS.CONVERSATION_UPDATED,
        expect.any(Object),
      );
      expect(realtime.emitToAccount).toHaveBeenCalledWith(
        PROV_ACC,
        EXPERT_CHAT_WS_EVENTS.CONVERSATION_UPDATED,
        expect.any(Object),
      );
    });
  });

  describe('sendMessage', () => {
    it('người ngoài hội thoại → 404 CONVERSATION_NOT_FOUND (anti-IDOR)', async () => {
      manager.findOne.mockResolvedValueOnce(makeConv());
      await expect(
        service.sendMessage(OTHER_ACC, CONV_ID, {
          messageType: 'TEXT',
          content: 'Xin chào',
        }),
      ).rejects.toThrow(new NotFoundException('CONVERSATION_NOT_FOUND'));
      expect(realtime.emitToAccount).not.toHaveBeenCalled();
    });

    it('đối phương bị SUSPENDED → 409 RECIPIENT_UNAVAILABLE', async () => {
      const conv = makeConv();
      manager.findOne
        .mockResolvedValueOnce(conv)
        .mockResolvedValueOnce({
          id: CUS_ACC,
          fullName: 'Khách',
          status: 'ACTIVE',
        })
        .mockResolvedValueOnce({ id: PROV_ACC, status: 'SUSPENDED' })
        .mockResolvedValueOnce(conv.provider);

      await expect(
        service.sendMessage(CUS_ACC, CONV_ID, {
          messageType: 'TEXT',
          content: 'Alo chuyên gia',
        }),
      ).rejects.toThrow(new ConflictException('RECIPIENT_UNAVAILABLE'));
    });

    it('Customer gửi TEXT hợp lệ → mở lại CLOSED, tăng providerUnreadCount, phát WS và thông báo', async () => {
      const closedConv = makeConv({ status: 'CLOSED', providerUnreadCount: 1 });
      const reloadedConv = makeConv({
        status: 'OPEN',
        providerUnreadCount: 2,
        lastMessageId: MSG_ID,
        lastMessagePreview: 'Cây bị nấm lá ạ',
      });

      manager.findOne
        .mockResolvedValueOnce(closedConv) // lock conv
        .mockResolvedValueOnce({
          id: CUS_ACC,
          fullName: 'Nguyễn Khách',
          status: 'ACTIVE',
        }) // sender
        .mockResolvedValueOnce({ id: PROV_ACC, status: 'ACTIVE' }) // recipient
        .mockResolvedValueOnce(closedConv.provider) // provider
        .mockResolvedValueOnce(reloadedConv); // loadConversationWithParticipants

      const res = await service.sendMessage(CUS_ACC, CONV_ID, {
        messageType: 'TEXT',
        content: 'Cây bị nấm lá ạ',
      });

      expect(res.senderRole).toBe('CUSTOMER');
      expect(res.content).toBe('Cây bị nấm lá ạ');
      expect(closedConv.status).toBe('OPEN');
      expect(closedConv.providerUnreadCount).toBe(2);
      const emitCalls = realtime.emitToAccount.mock.calls as Array<
        [
          string,
          string,
          { conversationId: string; conversation: { unreadCount: number } },
        ]
      >;
      expect(emitCalls[0]?.[0]).toBe(CUS_ACC);
      expect(emitCalls[0]?.[1]).toBe(EXPERT_CHAT_WS_EVENTS.MESSAGE_NEW);
      expect(emitCalls[0]?.[2]?.conversationId).toBe(CONV_ID);
      expect(emitCalls[0]?.[2]?.conversation?.unreadCount).toBe(0);
      expect(emitCalls[1]?.[0]).toBe(PROV_ACC);
      expect(emitCalls[1]?.[1]).toBe(EXPERT_CHAT_WS_EVENTS.MESSAGE_NEW);
      expect(emitCalls[1]?.[2]?.conversationId).toBe(CONV_ID);
      expect(emitCalls[1]?.[2]?.conversation?.unreadCount).toBe(2);
      expect(notifications.sendSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: PROV_ACC,
          type: 'EXPERT_CHAT_MESSAGE',
          refEntity: 'EXPERT_CHAT',
          refId: CONV_ID,
        }),
      );
    });

    it('clientMessageId trùng → trả tin cũ idempotent, không tăng unread hay phát socket lần 2', async () => {
      const conv = makeConv({ providerUnreadCount: 1 });
      const existingMsg = {
        id: MSG_ID,
        conversationId: CONV_ID,
        senderAccountId: CUS_ACC,
        senderRole: 'CUSTOMER',
        messageType: 'TEXT',
        content: 'Tin gửi lại',
        attachmentUrl: null,
        clientMessageId: 'cid-1',
        isRead: false,
        readAt: null,
        createdAt: new Date('2026-12-07T10:02:00.000Z'),
      } as ExpertMessage;

      manager.findOne
        .mockResolvedValueOnce(conv)
        .mockResolvedValueOnce({
          id: CUS_ACC,
          fullName: 'Khách',
          status: 'ACTIVE',
        })
        .mockResolvedValueOnce({ id: PROV_ACC, status: 'ACTIVE' })
        .mockResolvedValueOnce(conv.provider)
        .mockResolvedValueOnce(existingMsg)
        .mockResolvedValueOnce(conv);

      const res = await service.sendMessage(CUS_ACC, CONV_ID, {
        messageType: 'TEXT',
        content: 'Tin gửi lại',
        clientMessageId: 'cid-1',
      });

      expect(res.id).toBe(MSG_ID);
      expect(manager.save).not.toHaveBeenCalled();
      expect(realtime.emitToAccount).not.toHaveBeenCalled();
      expect(notifications.sendSafe).not.toHaveBeenCalled();
    });
  });

  describe('markAsRead', () => {
    it('đánh dấu đã đọc tin của đối phương, reset unreadCount và phát expert_chat.read', async () => {
      const conv = makeConv({ providerUnreadCount: 3 });
      manager.findOne.mockResolvedValueOnce(conv);
      manager.update.mockResolvedValueOnce({ affected: 3 });
      manager.getRepository.mockReturnValue({
        createQueryBuilder: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getRawOne: jest.fn().mockResolvedValue({ unreadTotal: '0' }),
        }),
      });

      const res = await service.markAsRead(PROV_ACC, CONV_ID);

      expect(res.markedCount).toBe(3);
      expect(res.unreadCount).toBe(0);
      expect(conv.providerUnreadCount).toBe(0);
      expect(realtime.emitToAccounts).toHaveBeenCalledWith(
        [CUS_ACC, PROV_ACC],
        EXPERT_CHAT_WS_EVENTS.READ,
        expect.objectContaining({
          conversationId: CONV_ID,
          readerAccountId: PROV_ACC,
          readerRole: 'PROVIDER',
          markedCount: 3,
        }),
      );
    });
  });

  describe('updateStatus', () => {
    it('đóng hội thoại và phát expert_chat.conversation_updated', async () => {
      const conv = makeConv({ status: 'OPEN' });
      const closed = makeConv({ status: 'CLOSED' });
      manager.findOne.mockResolvedValueOnce(conv).mockResolvedValueOnce(closed);

      const res = await service.updateStatus(PROV_ACC, CONV_ID, {
        status: 'CLOSED',
      });

      expect(res.status).toBe('CLOSED');
      expect(realtime.emitToAccount).toHaveBeenCalledTimes(2);
    });
  });
});
