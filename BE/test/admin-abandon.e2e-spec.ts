import request from 'supertest';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrderSeed } from './orders/order-seed';
import {
  DAY_MS,
  ReturnFlow,
  msOff,
  type Auth,
  type ReturnCtx,
} from './orders/return-helpers';

const API = '/api/v1';
const NOTE = 'Đã gọi khách 3 lần lúc 19:05, 19:15, 19:25 không nghe máy';

/**
 * Admin chốt "khách bỏ cây" + vườn ghi "khách đã lấy cây", trên Postgres thật.
 * Đơn mẫu: sổ đơn 484.000, khai giá cây A 300.000 (khách), bảo đảm 3.400.000 (vườn).
 *   đơn thường bỏ cây            → vườn 412.000 · nền tảng 72.000 · khách 0 (sổ đơn)
 *   đơn lấy sớm ngày 10/30 bỏ cây → khách 282.667 · vườn 177.333 · nền tảng 24.000
 *   cả hai: khai giá 300.000 trả khách, bảo đảm 3.400.000 trả vườn → ba sổ về 0; vườn giữ cây 14 ngày.
 */
describe('Admin chốt khách bỏ cây (e2e)', () => {
  let ctx: AuthTestApp;
  let flow: ReturnFlow;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    flow = new ReturnFlow(ctx, new OrderSeed(ctx));
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  const adminPost = (orderId: string, auth: Auth, body: object) =>
    request(flow.http)
      .post(`${API}/admin/orders/${orderId}/abandon`)
      .set(auth)
      .send(body);

  const review = (orderId: string, auth: Auth) =>
    request(flow.http)
      .get(`${API}/admin/orders/${orderId}/abandon-review`)
      .set(auth);

  // Vắng 1 lần rồi lùi lúc báo vắng quá 48 giờ (khách không chọn giờ) → đủ điều kiện bỏ cây.
  const makeAbandonable = async (c: ReturnCtx) => {
    await flow.startAndReportAbsent(c);
    await flow.sql(
      `UPDATE service_orders SET absent_reported_at = now() - interval '48 hours 1 minute' WHERE id = $1`,
      [c.order.orderId],
    );
  };

  // Đơn thường đã hết hạn chăm.
  const toCareDue = async () => {
    const c = await flow.toInCare();
    await flow.makeCareDue(c.order.orderId);
    return c;
  };

  it('chặn: mới vắng 1 lần trong 48 giờ → ABANDON_NOT_ALLOWED; ghi chú < 10 ký tự → 400; khách / vườn gọi → 403; đơn chưa vắng → ABANDON_NOT_ALLOWED', async () => {
    const admin = await flow.seed.admin();
    const c = await toCareDue();
    const id = c.order.orderId;

    const never = await adminPost(id, admin.auth, { note: NOTE }).expect(409);
    expect(never.body.message).toBe('ABANDON_NOT_ALLOWED');

    await flow.startAndReportAbsent(c);
    const tooSoon = await adminPost(id, admin.auth, { note: NOTE }).expect(409);
    expect(tooSoon.body.message).toBe('ABANDON_NOT_ALLOWED');
    const r = await review(id, admin.auth).expect(200);
    expect(r.body.canAbandon).toBe(false);

    await adminPost(id, admin.auth, { note: 'ngắn quá' }).expect(400);
    await adminPost(id, admin.auth, {}).expect(400);
    await adminPost(id, admin.auth, { note: 'x'.repeat(501) }).expect(400);
    await adminPost(id, c.customer.auth, { note: NOTE }).expect(403);
    await adminPost(id, c.provider.auth, { note: NOTE }).expect(403);
    await review(id, c.customer.auth).expect(403);
    await request(flow.http)
      .get(`${API}/admin/orders/abandon-reviews`)
      .set(c.provider.auth)
      .expect(403);
    expect((await flow.detail(id, c.customer.auth)).status).toBe('IN_CARE');
  });

  it('đơn thường hợp lệ: hồ sơ xét (ảnh + distanceM, số dự kiến) → chốt → COMPLETED, giữ cây +14 ngày, vườn 412.000, khai giá trả khách, bảo đảm trả vườn, 3 sổ về 0; khách không mở tranh chấp được', async () => {
    const admin = await flow.seed.admin();
    const c = await toCareDue();
    const id = c.order.orderId;
    await makeAbandonable(c);

    const r = await review(id, admin.auth).expect(200);
    expect(r.body).toMatchObject({
      order: { id, orderCode: c.order.orderCode, status: 'IN_CARE' },
      customer: { id: c.customer.profileId },
      provider: { id: c.provider.profileId },
      redeliveryAt: null,
      returnSchedule: { absentCount: 1, canReschedule: false },
      settlementPreview: {
        customerReceives: '0',
        providerReceives: '412000',
        platformFee: '72000',
        declaredDepositReturned: '300000',
        securityDepositReturned: '3400000',
      },
      canAbandon: true,
    });
    expect(r.body.absences).toHaveLength(1);
    expect(r.body.absences[0]).toMatchObject({
      handoverId: expect.any(String),
      reportedAt: expect.any(String),
      note: expect.any(String),
      photos: [
        {
          photoUrl: 'https://example.com/cong-nha-khach.jpg',
          gpsLat: expect.any(String),
          gpsLng: expect.any(String),
          distanceM: 0,
        },
      ],
    });
    // Không lộ dữ liệu nhạy cảm của tài khoản.
    expect(JSON.stringify(r.body)).not.toMatch(/passwordHash|bankAccount/);

    const chosenAt = Date.now();
    const res = await adminPost(id, admin.auth, { note: NOTE }).expect(200);
    expect(res.body).toEqual({
      orderId: id,
      status: 'COMPLETED',
      abandonedAt: expect.any(String),
      plantHoldUntil: expect.any(String),
    });
    expect(msOff(res.body.plantHoldUntil, chosenAt, 14 * DAY_MS)).toBeLessThan(
      60 * 1000,
    );

    // Bấm lại → đơn đã xong.
    const again = await adminPost(id, admin.auth, { note: NOTE }).expect(409);
    expect(again.body.message).toBe('INVALID_STATE_TRANSITION');

    for (const auth of [c.customer.auth, c.provider.auth]) {
      const view = await flow.detail(id, auth);
      expect(view.status).toBe('COMPLETED');
      expect(view.abandonment).toEqual({
        abandonedAt: res.body.abandonedAt,
        note: NOTE,
        plantHoldUntil: res.body.plantHoldUntil,
        plantsCollectedAt: null,
      });
      expect(view).not.toHaveProperty('abandonedByAccountId');
      expect(view.returnSchedule.awaitingAdmin).toBe(false);
    }
    const [row] = await flow.sql(
      `SELECT abandoned_by_account_id FROM service_orders WHERE id = $1`,
      [id],
    );
    expect(row.abandoned_by_account_id).toBe(admin.accountId);

    expect(await flow.ledger(id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'PLATFORM_FEE', amount: '-72000' },
      { entry_type: 'PAYOUT', amount: '-412000' },
    ]);
    await flow.expectAllBooksZero(id);
    expect(await flow.disbursements(id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'PAYOUT', amount: '412000', to: 'PROVIDER' },
      { type: 'SECURITY_RETURN', amount: '3400000', to: 'PROVIDER' },
    ]);
    for (const accountId of [c.customer.accountId, c.provider.accountId]) {
      expect(await flow.notices(accountId, 'ORDER_ABANDONED')).toHaveLength(1);
    }
    // Đơn đã chốt: hồ sơ vẫn mở xem được, không còn nút, không còn số dự kiến.
    const closed = await review(id, admin.auth).expect(200);
    expect(closed.body).toMatchObject({
      canAbandon: false,
      settlementPreview: null,
      order: { status: 'COMPLETED', abandonNote: NOTE },
    });
    // Không còn trong danh sách chờ.
    const list = await request(flow.http)
      .get(`${API}/admin/orders/abandon-reviews`)
      .set(admin.auth)
      .expect(200);
    expect(list.body.total).toBe(0);

    // Khách không mở tranh chấp được (đơn đã COMPLETED).
    const dispute = await flow
      .post(`${id}/dispute`, c.customer.auth, {
        reason: 'Cây chết sau kỳ chăm',
        description: 'Tôi chưa nhận lại cây.',
        plantIds: [c.plantA],
        evidence: [{ photoUrl: 'https://example.com/x.jpg' }],
      })
      .expect(409);
    expect(dispute.body.message).toBe('INVALID_STATE_TRANSITION');
  });

  it('đơn lấy sớm hợp lệ (vắng 2 lần): khách được hoàn 282.667, vườn 177.333, nền tảng 24.000, 3 sổ về 0', async () => {
    const admin = await flow.seed.admin();
    const c = await flow.toInCare();
    const id = c.order.orderId;
    await flow.setCareElapsed(id);
    await flow.post(`${id}/early-return`, c.customer.auth).expect(200);
    await flow.startAndReportAbsent(c);
    await flow
      .post(`${id}/return/reschedule`, c.customer.auth, {
        redeliveryAt: new Date(Date.now() + 4 * 3600 * 1000).toISOString(),
      })
      .expect(200);
    // Đã chọn giờ + mới vắng 1 lần → chưa được chốt.
    const notYet = await adminPost(id, admin.auth, { note: NOTE }).expect(409);
    expect(notYet.body.message).toBe('ABANDON_NOT_ALLOWED');

    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
    await flow.sql(
      `UPDATE service_orders SET redelivery_at = now() - interval '5 minutes' WHERE id = $1`,
      [id],
    );
    await flow.reportAbsent(c).expect(200);

    const r = await review(id, admin.auth).expect(200);
    expect(r.body.order.isEarlyReturn).toBe(true);
    expect(r.body.absences).toHaveLength(2);
    expect(r.body.settlementPreview).toEqual({
      customerReceives: '282667',
      providerReceives: '177333',
      platformFee: '24000',
      declaredDepositReturned: '300000',
      securityDepositReturned: '3400000',
      // PR2: còn dòng phản ánh chờ → true (Admin chốt sẽ 409 CARE_FEEDBACK_PENDING).
      pendingFeedback: false,
    });

    await adminPost(id, admin.auth, { note: NOTE }).expect(200);
    expect(await flow.ledger(id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'REFUND', amount: '-282667' },
      { entry_type: 'PLATFORM_FEE', amount: '-24000' },
      { entry_type: 'PAYOUT', amount: '-177333' },
    ]);
    await flow.expectAllBooksZero(id);
    expect(await flow.disbursements(id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'PAYOUT', amount: '177333', to: 'PROVIDER' },
      { type: 'REFUND', amount: '282667', to: 'CUSTOMER' },
      { type: 'SECURITY_RETURN', amount: '3400000', to: 'PROVIDER' },
    ]);
    expect((await flow.detail(id, c.customer.auth)).earlyReturn).toMatchObject({
      usedDays: 10,
      customerReceives: '282667',
    });
  });

  it('add-on đã trả mà vườn chưa làm lúc chốt bỏ cây → hoàn trọn 106.000 cho khách, vườn vẫn 412.000', async () => {
    const admin = await flow.seed.admin();
    const c = await flow.toInCare();
    const id = c.order.orderId;
    const addon = await flow.paidAddon(c);
    await flow.makeCareDue(id);
    // Đơn thường còn add-on PAID chưa xong → vườn không mở phiên trả được; giả lập lần vắng bằng SQL.
    await flow.sql(
      `UPDATE service_orders SET customer_absent_count = 1,
              absent_reported_at = now() - interval '48 hours 1 minute' WHERE id = $1`,
      [id],
    );
    const r = await review(id, admin.auth).expect(200);
    expect(r.body.settlementPreview).toMatchObject({
      customerReceives: '106000',
      providerReceives: '412000',
      platformFee: '72000',
    });
    await adminPost(id, admin.auth, { note: NOTE }).expect(200);
    const [row] = await flow.sql(
      `SELECT status, refunded_by_account_id FROM addon_proposals WHERE id = $1`,
      [addon.id],
    );
    expect(row).toEqual({
      status: 'REFUNDED',
      refunded_by_account_id: admin.accountId,
    });
    await flow.expectAllBooksZero(id);
    expect(await flow.disbursements(id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'PAYOUT', amount: '412000', to: 'PROVIDER' },
      { type: 'REFUND', amount: '106000', to: 'CUSTOMER' },
      { type: 'SECURITY_RETURN', amount: '3400000', to: 'PROVIDER' },
    ]);
  });

  it('vườn bấm "khách đã lấy cây": đơn chưa bỏ cây → NOT_ABANDONED; bỏ cây → 200; lần 2 → ALREADY_COLLECTED; vườn khác → 404', async () => {
    const admin = await flow.seed.admin();
    const c = await toCareDue();
    const id = c.order.orderId;
    const collect = (auth: Auth) => flow.post(`${id}/plants-collected`, auth);

    const notAbandoned = await collect(c.provider.auth).expect(409);
    expect(notAbandoned.body.message).toBe('NOT_ABANDONED');

    await makeAbandonable(c);
    await adminPost(id, admin.auth, { note: NOTE }).expect(200);

    await collect(c.customer.auth).expect(403);
    const outsider = await flow.seed.provider();
    await collect(outsider.auth).expect(404);

    const ok = await collect(c.provider.auth).expect(200);
    expect(ok.body).toEqual({
      orderId: id,
      plantsCollectedAt: expect.any(String),
    });
    expect(
      (await flow.detail(id, c.customer.auth)).abandonment.plantsCollectedAt,
    ).toBe(ok.body.plantsCollectedAt);

    const twice = await collect(c.provider.auth).expect(409);
    expect(twice.body.message).toBe('ALREADY_COLLECTED');
  });
});
