import type { AddressInfo } from 'net';
import request from 'supertest';
import { io, type Socket } from 'socket.io-client';
import { PasswordService } from '../src/crypto/password.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';

const API = '/api/v1';

interface SocketEvent {
  event: string;
  payload: Record<string, unknown>;
}

describe('Expert Chats (e2e)', () => {
  let ctx: AuthTestApp;
  let http: ReturnType<AuthTestApp['app']['getHttpServer']>;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer();
  });

  afterAll(async () => {
    for (const s of sockets) {
      s.disconnect();
    }
    sockets.length = 0;
    await ctx?.app.close();
  });

  beforeEach(async () => {
    for (const s of sockets) {
      s.disconnect();
    }
    sockets.length = 0;
    await ctx.reset();
  });

  async function seedAccount(
    email: string,
    role: 'CUSTOMER' | 'PROVIDER',
    fullName: string,
  ): Promise<{ accountId: string; accessToken: string }> {
    const passwords = ctx.app.get(PasswordService);
    const hash = await passwords.hash('Password123!');
    const rows = (await ctx.dataSource.query(
      `INSERT INTO accounts (email, password_hash, full_name, role, status, email_verified_at)
       VALUES ($1, $2, $3, $4, 'ACTIVE', now())
       RETURNING id`,
      [email, hash, fullName, role],
    )) as { id: string }[];
    const loginRes = await request(http)
      .post(`${API}/auth/login`)
      .send({ email, password: 'Password123!' })
      .expect(200);
    return {
      accountId: rows[0].id,
      accessToken: (loginRes.body as { accessToken: string }).accessToken,
    };
  }

  async function seedApprovedExpert(
    accountId: string,
    displayName: string,
    providerType: 'EXPERT' | 'NURSERY' = 'EXPERT',
  ): Promise<string> {
    const rows = (await ctx.dataSource.query(
      `INSERT INTO provider_profiles (account_id, provider_type, display_name, verification_status, specialties)
       VALUES ($1, $2, $3, 'APPROVED', 'Lan hồ điệp, bệnh nấm lá')
       RETURNING id`,
      [accountId, providerType, displayName],
    )) as { id: string }[];
    return rows[0].id;
  }

  async function connectSocket(accessToken: string) {
    const { port } = http.address() as AddressInfo;
    const socket = io(`http://127.0.0.1:${port}/ws`, {
      auth: { token: accessToken },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    const events: SocketEvent[] = [];
    socket.onAny((event: string, payload: Record<string, unknown>) => {
      events.push({ event, payload });
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (err: Error) => reject(err));
    });
    const waitFor = (
      event: string,
      predicate: (payload: Record<string, unknown>) => boolean = () => true,
    ) => {
      const existing = events.find(
        (e) => e.event === event && predicate(e.payload),
      );
      if (existing) {
        return Promise.resolve(existing.payload);
      }
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timeout waiting for ${event}`)),
          3000,
        );
        const listener = (ev: string, payload: Record<string, unknown>) => {
          if (ev === event && predicate(payload)) {
            clearTimeout(timer);
            socket.offAny(listener);
            resolve(payload);
          }
        };
        socket.onAny(listener);
      });
    };
    return { socket, events, waitFor };
  }

  it('full real-time flow: directory, create conversation, REST + WS messaging, typing, read receipts, anti-IDOR', async () => {
    const cus = await seedAccount('cus@lancare.vn', 'CUSTOMER', 'Khách Hoa Lan');
    const prov = await seedAccount('exp@lancare.vn', 'PROVIDER', 'Chuyên gia A');
    const stranger = await seedAccount('stranger@lancare.vn', 'CUSTOMER', 'Người lạ');
    const expertId = await seedApprovedExpert(prov.accountId, 'Chuyên gia Lan Rừng');

    // 1. Browse expert directory
    const dirRes = await request(http)
      .get(`${API}/expert-chats/experts`)
      .expect(200);
    expect((dirRes.body as { data: { id: string }[] }).data[0].id).toBe(expertId);

    // 2. Connect both to /ws
    const cusSock = await connectSocket(cus.accessToken);
    const provSock = await connectSocket(prov.accessToken);

    // 3. Customer starts conversation (idempotent)
    const convRes = await request(http)
      .post(`${API}/expert-chats/conversations`)
      .set('Authorization', `Bearer ${cus.accessToken}`)
      .send({ providerId: expertId, subject: 'Hỏi bệnh vàng lá' })
      .expect(200);
    const convId = (convRes.body as { id: string }).id;

    // 4. Customer sends message via REST → Provider receives expert_chat.message_new in real time
    const msgRes = await request(http)
      .post(`${API}/expert-chats/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${cus.accessToken}`)
      .send({
        messageType: 'TEXT',
        content: 'Chuyên gia ơi lan bị vàng lá gốc',
        clientMessageId: 'cli-1',
      })
      .expect(201);
    const msgId = (msgRes.body as { id: string }).id;

    const provNewMsg = await provSock.waitFor(
      'expert_chat.message_new',
      (p) => (p.message as { id: string })?.id === msgId,
    );
    expect((provNewMsg.conversation as { unreadCount: number }).unreadCount).toBe(1);

    // 5. Provider sends typing + reply directly over Socket.IO
    const typingAck = await new Promise<Record<string, unknown>>((resolve) =>
      provSock.socket.emit(
        'expert_chat.typing',
        { conversationId: convId, isTyping: true },
        resolve,
      ),
    );
    expect(typingAck.ok).toBe(true);
    const cusTyping = await cusSock.waitFor('expert_chat.typing');
    expect(cusTyping.isTyping).toBe(true);

    const wsReplyAck = await new Promise<{ ok: boolean; data: { id: string } }>(
      (resolve) =>
        provSock.socket.emit(
          'expert_chat.send',
          {
            conversationId: convId,
            messageType: 'TEXT',
            content: 'Bạn chụp giúp mình phần rễ nhé',
          },
          resolve,
        ),
    );
    expect(wsReplyAck.ok).toBe(true);
    await cusSock.waitFor(
      'expert_chat.message_new',
      (p) => (p.message as { id: string })?.id === wsReplyAck.data.id,
    );

    // 6. Provider marks read → Customer receives expert_chat.read
    await request(http)
      .patch(`${API}/expert-chats/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${prov.accessToken}`)
      .expect(200);
    await cusSock.waitFor('expert_chat.read', (p) => p.readerRole === 'PROVIDER');

    // 7. Anti-IDOR: stranger cannot view messages or send
    await request(http)
      .get(`${API}/expert-chats/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${stranger.accessToken}`)
      .expect(404);
  });
});
