import type { App } from 'supertest/types';
import request from 'supertest';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import {
  OrderSeed,
  type DraftOrder,
  type OrderActor,
  type OrderProvider,
} from './orders/order-seed';

const API = '/api/v1';
type Auth = { Authorization: string };

/**
 * Chuyển THIẾU tiền (tiền đơn, tiền bảo đảm, dịch vụ thêm): đơn đứng yên nhưng người chuyển và Admin phải được báo.
 * Đơn mẫu 2 cây × 200.000 → khách phải trả 484.000.
 */
describe('Chuyển thiếu tiền (e2e)', () => {
  let ctx: AuthTestApp;
  let http: App;
  let seed: OrderSeed;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer() as App;
    seed = new OrderSeed(ctx);
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  interface Ctx {
    admin: { accountId: string; auth: Auth };
    customer: OrderActor;
    provider: OrderProvider;
    order: DraftOrder;
  }

  const post = (path: string, auth: Auth, body: object = {}) =>
    request(http).post(`${API}/orders/${path}`).set(auth).send(body);

  const toAwaitingPayment = async (): Promise<Ctx> => {
    const admin = await seed.admin();
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider);
    const id = order.orderId;
    await post(`${id}/submit`, customer.auth).expect(200);
    await post(`${id}/negotiation/respond`, provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
    await post(`${id}/agreement/sign`, customer.auth).expect(200);
    await post(`${id}/agreement/sign`, provider.auth).expect(200);
    return { admin, customer, provider, order };
  };

  const toAwaitingDeposit = async (): Promise<Ctx> => {
    const c = await toAwaitingPayment();
    const id = c.order.orderId;
    await seed.webhook(c.order.orderCode, c.order.amountDue).expect(200);
    await post(`${id}/handover/start`, c.provider.auth).expect(201);
    for (const plantId of c.order.plantIds) {
      await post(`${id}/handover/plants/${plantId}/assess`, c.provider.auth, {
        checklist: { leaf: 'xanh' },
        decision: 'ACCEPT',
        isHighRisk: false,
        photos: [{ photoUrl: 'https://example.com/in.jpg' }],
      }).expect(201);
    }
    await post(`${id}/handover/complete`, c.provider.auth).expect(200);
    await post(`${id}/handover/confirm`, c.customer.auth).expect(200);
    return c;
  };

  // Thông báo chuyển thiếu, xếp theo người nhận.
  const notices = async (c: Ctx) => {
    const rows = (await ctx.dataSource.query(
      `SELECT account_id, body, metadata FROM notifications
        WHERE metadata->>'event' = 'PAYMENT_INSUFFICIENT'`,
    )) as {
      account_id: string;
      body: string;
      metadata: Record<string, string>;
    }[];
    const of = (accountId: string) =>
      rows.filter((row) => row.account_id === accountId);
    return {
      customer: of(c.customer.accountId),
      provider: of(c.provider.accountId),
      admin: of(c.admin.accountId),
    };
  };

  it('tiền đơn: cần 484.000, chuyển 460.000 → báo khách + Admin, không báo vườn; SePay gửi lại không báo lần 2', async () => {
    const c = await toAwaitingPayment();
    await seed.webhook(c.order.orderCode, '460000', 880001).expect(200);
    await seed.webhook(c.order.orderCode, '460000', 880001).expect(200);

    const sent = await notices(c);
    expect(sent.customer).toHaveLength(1);
    expect(sent.customer[0].body).toContain('460.000đ');
    expect(sent.customer[0].body).toContain('đủ 484.000đ');
    expect(sent.customer[0].metadata).toMatchObject({
      orderId: c.order.orderId,
      orderCode: c.order.orderCode,
      received: '460000',
      due: '484000',
    });
    expect(sent.admin).toHaveLength(1);
    expect(sent.provider).toHaveLength(0);
  });

  it('chuyển thiếu rồi chuyển đủ → đơn PAID, khoản thiếu vẫn chờ Admin hoàn', async () => {
    const c = await toAwaitingPayment();
    await seed.webhook(c.order.orderCode, '460000', 880011).expect(200);
    const full = await seed
      .webhook(c.order.orderCode, c.order.amountDue, 880012)
      .expect(200);
    expect(full.body.status).toBe('PAID');
    expect(
      await ctx.dataSource.query(
        `SELECT amount, unmatched_reason FROM transactions
          WHERE service_order_id = $1 AND status = 'PENDING'`,
        [c.order.orderId],
      ),
    ).toEqual([{ amount: '460000', unmatched_reason: 'INSUFFICIENT_AMOUNT' }]);
    expect((await notices(c)).customer).toHaveLength(1);
  });

  it('tiền về SAU hạn thanh toán, dù thiếu → không bảo khách "chuyển lại đủ" vì đơn không nhận tiền nữa', async () => {
    const c = await toAwaitingPayment();
    await ctx.dataSource.query(
      `UPDATE service_orders SET payment_due_at = now() - interval '1 minute' WHERE id = $1`,
      [c.order.orderId],
    );
    const late = await seed.webhook(c.order.orderCode, '460000').expect(200);
    expect(late.body.ignored).toBe('PAYMENT_DEADLINE_PASSED');
    const sent = await notices(c);
    expect([sent.customer, sent.provider, sent.admin]).toEqual([[], [], []]);
  });

  it('chuyển đủ → không có thông báo chuyển thiếu', async () => {
    const c = await toAwaitingPayment();
    await seed.webhook(c.order.orderCode, c.order.amountDue).expect(200);
    const sent = await notices(c);
    expect([sent.customer, sent.provider, sent.admin]).toEqual([[], [], []]);
  });

  it('tiền bảo đảm: vườn chuyển thiếu 1 đồng → báo vườn + Admin, không báo khách (khách không được biết số này)', async () => {
    const c = await toAwaitingDeposit();
    const deposit = await seed.pendingSecurityDeposit(c.order.orderId);
    const short = String(BigInt(deposit.amount) - 1n);
    await seed.webhook(deposit.deposit_code, short, 880021).expect(200);
    await seed.webhook(deposit.deposit_code, short, 880021).expect(200);

    const sent = await notices(c);
    expect(sent.provider).toHaveLength(1);
    expect(sent.provider[0].metadata).toMatchObject({
      received: short,
      due: String(deposit.amount),
    });
    expect(sent.admin).toHaveLength(1);
    expect(sent.customer).toHaveLength(0);
  });

  it('dịch vụ thêm 100.000: khách chuyển 100.000 thay vì 106.000 → báo khách + Admin', async () => {
    const c = await toAwaitingDeposit();
    const id = c.order.orderId;
    await seed.paySecurityDeposit(id);
    const addon = (
      await post(`${id}/addons`, c.provider.auth, {
        title: 'Thay giá thể',
        reason: 'Giá thể đã mục, rễ bắt đầu úng',
        price: '100000',
        photoUrls: ['https://example.com/re-ung.jpg'],
      }).expect(201)
    ).body as { id: string; addonCode: string };
    await post(`${id}/addons/${addon.id}/respond`, c.customer.auth, {
      decision: 'ACCEPT',
    }).expect(200);
    await seed.webhook(addon.addonCode, '100000', 880031).expect(200);
    await seed.webhook(addon.addonCode, '100000', 880031).expect(200);

    const sent = await notices(c);
    expect(sent.customer).toHaveLength(1);
    expect(sent.customer[0].metadata).toMatchObject({
      received: '100000',
      due: '106000',
    });
    expect(sent.admin).toHaveLength(1);
    expect(sent.provider).toHaveLength(0);
  });
});
