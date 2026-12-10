import { EventEmitter } from 'events';
import { NotFoundException } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { Test } from '@nestjs/testing';
import type { Socket } from 'socket.io';
import { AccountsService } from '../accounts/accounts.service';
import { TokenService } from '../auth/token.service';
import { RealtimeEmitter } from '../notifications/realtime-emitter.service';
import { VideoCallsGateway } from '../video-calls/video-calls.gateway';
import { EXPERT_CHAT_WS_EVENTS } from './expert-chat.constants';
import { ExpertChatsGateway } from './expert-chats.gateway';
import { ExpertChatsService } from './expert-chats.service';

const CUS_ACC = '11111111-1111-4111-8111-111111111111';
const PROV_ACC = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '55555555-5555-4555-8555-555555555555';

describe('ExpertChatsGateway', () => {
  let service: {
    sendMessage: jest.Mock;
    markAsRead: jest.Mock;
    authorizeTyping: jest.Mock;
  };
  let realtime: {
    attachServer: jest.Mock;
    emitToAccount: jest.Mock;
  };
  let tokens: { verifyAccess: jest.Mock };
  let accounts: { findAuthenticatableById: jest.Mock };
  let gateway: ExpertChatsGateway;

  beforeEach(() => {
    service = {
      sendMessage: jest.fn(),
      markAsRead: jest.fn(),
      authorizeTyping: jest.fn(),
    };
    realtime = {
      attachServer: jest.fn(),
      emitToAccount: jest.fn(),
    };
    tokens = {
      verifyAccess: jest.fn().mockReturnValue({
        sub: CUS_ACC,
        role: 'CUSTOMER',
        type: 'access',
        jti: 'j1',
      }),
    };
    accounts = {
      findAuthenticatableById: jest.fn().mockResolvedValue({ id: CUS_ACC }),
    };
    gateway = new ExpertChatsGateway(
      service as unknown as ExpertChatsService,
      realtime as unknown as RealtimeEmitter,
      tokens as unknown as TokenService,
      accounts as unknown as AccountsService,
    );
  });

  function makeSocket(opts: {
    accountId?: string;
    token?: string;
    origin?: string;
  }): Socket & { joinMock: jest.Mock; disconnectMock: jest.Mock } {
    const joinMock = jest.fn().mockResolvedValue(undefined);
    const disconnectMock = jest.fn();
    return {
      data: opts.accountId ? { accountId: opts.accountId } : {},
      handshake: {
        auth: opts.token ? { token: opts.token } : {},
        headers: { origin: opts.origin },
      },
      join: joinMock,
      disconnect: disconnectMock,
      joinMock,
      disconnectMock,
    } as unknown as Socket & { joinMock: jest.Mock; disconnectMock: jest.Mock };
  }

  describe('handleConnection', () => {
    it('đã có accountId từ VideoCallsGateway middleware → không xác thực lại', async () => {
      const socket = makeSocket({ accountId: CUS_ACC });
      await gateway.handleConnection(socket);
      expect(tokens.verifyAccess).not.toHaveBeenCalled();
      expect(socket.disconnectMock).not.toHaveBeenCalled();
    });

    it('chạy độc lập + token hợp lệ → join room account:<id>', async () => {
      const socket = makeSocket({ token: 'good-token' });
      await gateway.handleConnection(socket);
      expect(socket.joinMock).toHaveBeenCalledWith(`account:${CUS_ACC}`);
      expect((socket.data as { accountId?: string }).accountId).toBe(CUS_ACC);
      expect(socket.disconnectMock).not.toHaveBeenCalled();
    });

    it('thiếu token → disconnect ngay', async () => {
      const socket = makeSocket({});
      await gateway.handleConnection(socket);
      expect(socket.disconnectMock).toHaveBeenCalledWith(true);
    });
  });

  describe('handleSendMessage', () => {
    it('chưa xác thực → trả lỗi UNAUTHORIZED', async () => {
      const res = await gateway.handleSendMessage(makeSocket({}), {
        conversationId: CONV_ID,
        content: 'Hi',
      });
      expect(res).toEqual({ ok: false, error: 'UNAUTHORIZED' });
    });

    it('conversationId không phải UUID → INVALID_CONVERSATION_ID', async () => {
      const res = await gateway.handleSendMessage(
        makeSocket({ accountId: CUS_ACC }),
        { conversationId: 'not-a-uuid', content: 'Hi' },
      );
      expect(res).toEqual({ ok: false, error: 'INVALID_CONVERSATION_ID' });
    });

    it('gửi tin hợp lệ → gọi service và trả Ack ok: true', async () => {
      const fakeMsg = { id: 'm1', content: 'Chào chuyên gia' };
      service.sendMessage.mockResolvedValue(fakeMsg);

      const res = await gateway.handleSendMessage(
        makeSocket({ accountId: CUS_ACC }),
        {
          conversationId: CONV_ID,
          messageType: 'TEXT',
          content: '  Chào chuyên gia  ',
        },
      );

      expect(service.sendMessage).toHaveBeenCalledWith(
        CUS_ACC,
        CONV_ID,
        expect.objectContaining({
          messageType: 'TEXT',
          content: 'Chào chuyên gia',
        }),
      );
      expect(res).toEqual({ ok: true, data: fakeMsg });
    });

    it('service ném NotFoundException → trả Ack { ok: false, error: CONVERSATION_NOT_FOUND }', async () => {
      service.sendMessage.mockRejectedValue(
        new NotFoundException('CONVERSATION_NOT_FOUND'),
      );
      const res = await gateway.handleSendMessage(
        makeSocket({ accountId: CUS_ACC }),
        { conversationId: CONV_ID, content: 'Hi' },
      );
      expect(res).toEqual({ ok: false, error: 'CONVERSATION_NOT_FOUND' });
    });
  });

  describe('handleMarkRead & handleTyping', () => {
    it('expert_chat.read gọi markAsRead và trả Ack ok', async () => {
      const ack = { conversationId: CONV_ID, markedCount: 2, unreadCount: 0 };
      service.markAsRead.mockResolvedValue(ack);

      const res = await gateway.handleMarkRead(
        makeSocket({ accountId: PROV_ACC }),
        { conversationId: CONV_ID },
      );
      expect(res).toEqual({ ok: true, data: ack });
    });

    it('expert_chat.typing phát sự kiện tới đúng đối phương', async () => {
      service.authorizeTyping.mockResolvedValue({
        role: 'CUSTOMER',
        targetAccountId: PROV_ACC,
      });

      const res = await gateway.handleTyping(
        makeSocket({ accountId: CUS_ACC }),
        { conversationId: CONV_ID, isTyping: true },
      );

      expect(res).toEqual({ ok: true, data: { emitted: true } });
      expect(realtime.emitToAccount).toHaveBeenCalledWith(
        PROV_ACC,
        EXPERT_CHAT_WS_EVENTS.TYPING,
        {
          conversationId: CONV_ID,
          accountId: CUS_ACC,
          role: 'CUSTOMER',
          isTyping: true,
        },
      );
    });

    it('người ngoài gửi typing → CONVERSATION_NOT_FOUND, không phát socket', async () => {
      service.authorizeTyping.mockResolvedValue(null);
      const res = await gateway.handleTyping(
        makeSocket({ accountId: CUS_ACC }),
        { conversationId: CONV_ID, isTyping: true },
      );
      expect(res).toEqual({ ok: false, error: 'CONVERSATION_NOT_FOUND' });
      expect(realtime.emitToAccount).not.toHaveBeenCalled();
    });
  });

  describe('NestJS /ws multi-gateway wiring (VideoCallsGateway + ExpertChatsGateway)', () => {
    it('chia sẻ cùng Namespace /ws, xác thực handshake & xử lý ACK/emit qua IoAdapter', async () => {
      const mockTokens = {
        verifyAccess: jest.fn((tok: string) => {
          if (tok === 'tok-cus') {
            return { sub: CUS_ACC, role: 'CUSTOMER', type: 'access', jti: '1' };
          }
          if (tok === 'tok-prov') {
            return {
              sub: PROV_ACC,
              role: 'PROVIDER',
              type: 'access',
              jti: '2',
            };
          }
          throw new Error('bad token');
        }),
      };
      const mockAccounts = {
        findAuthenticatableById: jest.fn((id: string) =>
          Promise.resolve({ id }),
        ),
      };
      const realEmitter = new RealtimeEmitter();
      const mockChatSvc = {
        sendMessage: jest.fn(
          (accId: string, convId: string, dto: { content?: string }) => {
            const msg = {
              id: '77777777-7777-4777-8777-777777777777',
              conversationId: convId,
              senderAccountId: accId,
              senderRole: 'CUSTOMER' as const,
              messageType: 'TEXT' as const,
              content: dto.content?.trim() ?? null,
              attachmentUrl: null,
              clientMessageId: null,
              isRead: false,
              readAt: null,
              createdAt: new Date(),
            };
            realEmitter.emitToAccount(
              PROV_ACC,
              EXPERT_CHAT_WS_EVENTS.MESSAGE_NEW,
              {
                conversationId: convId,
                message: msg,
              },
            );
            return Promise.resolve(msg);
          },
        ),
        markAsRead: jest.fn(),
        authorizeTyping: jest.fn(() =>
          Promise.resolve({
            role: 'CUSTOMER' as const,
            targetAccountId: PROV_ACC,
          }),
        ),
      };

      const moduleRef = await Test.createTestingModule({
        providers: [
          VideoCallsGateway,
          ExpertChatsGateway,
          { provide: RealtimeEmitter, useValue: realEmitter },
          { provide: TokenService, useValue: mockTokens },
          { provide: AccountsService, useValue: mockAccounts },
          { provide: ExpertChatsService, useValue: mockChatSvc },
        ],
      }).compile();

      const app = moduleRef.createNestApplication();
      app.useWebSocketAdapter(new IoAdapter(app));
      await app.init();

      const socketData: { accountId?: string } = {};
      const joinMock = jest.fn().mockResolvedValue(undefined);
      const disconnectMock = jest.fn();
      const fakeCusSocket = Object.assign(new EventEmitter(), {
        data: socketData,
        handshake: {
          auth: { token: 'tok-cus' },
          headers: {},
        },
        join: joinMock,
        disconnect: disconnectMock,
      });

      try {
        const videoGw = moduleRef.get(VideoCallsGateway);
        const ns = videoGw.server;

        expect(ns).toBeDefined();
        expect(ns.name).toBe('/ws');

        // Chạy middleware JWT gắn trên Namespace /ws (từ VideoCallsGateway.afterInit).
        const middlewares = (
          ns as unknown as {
            _fns: Array<(sock: Socket, next: (err?: Error) => void) => void>;
          }
        )._fns;
        expect(middlewares.length).toBeGreaterThanOrEqual(1);
        for (const fn of middlewares) {
          await new Promise<void>((resolve, reject) =>
            fn(fakeCusSocket as unknown as Socket, (err) =>
              err ? reject(err) : resolve(),
            ),
          );
        }
        expect(fakeCusSocket.data.accountId).toBe(CUS_ACC);
        expect(joinMock).toHaveBeenCalledWith(`account:${CUS_ACC}`);

        // Chặn token sai ở handshake middleware.
        const badSocket = {
          data: {},
          handshake: { auth: { token: 'bad' }, headers: {} },
        } as unknown as Socket;
        const badErr = await new Promise<Error | undefined>((resolve) =>
          middlewares[0](badSocket, resolve),
        );
        expect(badErr?.message).toBe('UNAUTHORIZED');

        // Phát sự kiện Node 'connection' nội bộ trên Namespace /ws (vì Namespace.emit là hàm broadcast Socket.IO)
        // để kích hoạt IoAdapter.bindMessageHandlers cho ExpertChatsGateway.
        EventEmitter.prototype.emit.call(ns, 'connection', fakeCusSocket);
        await Promise.resolve();

        const roomEmitSpy = jest.fn();
        const toSpy = jest.spyOn(ns, 'to').mockReturnValue({
          emit: roomEmitSpy,
        } as unknown as ReturnType<typeof ns.to>);

        const typingAck = await new Promise<Record<string, unknown>>(
          (resolve) =>
            fakeCusSocket.emit(
              EXPERT_CHAT_WS_EVENTS.CLIENT_TYPING,
              { conversationId: CONV_ID, isTyping: true },
              resolve,
            ),
        );
        expect(typingAck).toEqual({ ok: true, data: { emitted: true } });
        expect(toSpy).toHaveBeenCalledWith([`account:${PROV_ACC}`]);
        expect(roomEmitSpy).toHaveBeenCalledWith(EXPERT_CHAT_WS_EVENTS.TYPING, {
          conversationId: CONV_ID,
          accountId: CUS_ACC,
          role: 'CUSTOMER',
          isTyping: true,
        });

        roomEmitSpy.mockClear();
        const sendAck = await new Promise<{
          ok: boolean;
          data: { content: string };
        }>((resolve) =>
          fakeCusSocket.emit(
            EXPERT_CHAT_WS_EVENTS.SEND,
            {
              conversationId: CONV_ID,
              messageType: 'TEXT',
              content: '  Xin tư vấn bón phân lan  ',
            },
            resolve,
          ),
        );
        expect(sendAck.ok).toBe(true);
        expect(sendAck.data.content).toBe('Xin tư vấn bón phân lan');
        const emitCall = roomEmitSpy.mock.calls[0] as [
          string,
          { conversationId: string; message: { content: string } },
        ];
        expect(emitCall[0]).toBe(EXPERT_CHAT_WS_EVENTS.MESSAGE_NEW);
        expect(emitCall[1].conversationId).toBe(CONV_ID);
        expect(emitCall[1].message.content).toBe('Xin tư vấn bón phân lan');
      } finally {
        fakeCusSocket.emit('disconnect');
        await app.close();
      }
    });
  });
});
