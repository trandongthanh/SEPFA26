import request from 'supertest';
import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrderSeed } from './orders/order-seed';
import {
  flagRoot,
  paidOrder,
  type PaidOrder,
  rejectPoor,
  usePickupRules,
} from './orders/pickup-fee-flow';
import { type Auth, NEAR_PHOTO, ReturnFlow } from './orders/return-helpers';

const API = '/api/v1';
const ADMIN_API = `${API}/admin/pickup-fee-complaints`;

/**
 * Khách khiếu nại việc vườn giữ 60.000 phí lấy cây → lệnh chi bị giữ → Admin phán (chốt 28/12/2026).
 * Đơn mẫu: vườn từ chối cả 2 cây, khách đã nhận lệnh hoàn 424.000, 60.000 chờ chi cho vườn.
 */
describe('Khiếu nại phí lấy cây (e2e)', () => {
  let ctx: AuthTestApp;
  let seed: OrderSeed;
  let flow: ReturnFlow;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    seed = new OrderSeed(ctx);
    flow = new ReturnFlow(ctx, seed);
  });
  afterAll(async () => {
    await ctx?.app.close();
  });
  beforeEach(async () => {
    await ctx.reset();
    usePickupRules(ctx);
  });
  afterEach(() => jest.restoreAllMocks());

  const message = (res: { body: unknown }) =>
    (res.body as { message: string }).message;
  const REASON = {
    reason: 'Cây vẫn khoẻ, ảnh rễ thối không phải cây của tôi',
    photoUrls: ['https://example.com/cay-that.jpg'],
  };

  const rejected = async () => {
    const h = await paidOrder(flow, seed);
    await h.assess(h.plantA, rejectPoor()).expect(201);
    await h.assess(h.plantB, rejectPoor()).expect(201);
    await h.cancel('PLANTS_REJECTED').expect(200);
    return h;
  };
  const complain = (h: PaidOrder, auth: Auth = h.customer.auth) =>
    flow.post(`${h.id}/pickup-fee-complaint`, auth, REASON);
  const payouts = (orderId: string) =>
    flow.sql(
      `SELECT id, type, amount, status, hold_reason, payout_code FROM disbursements
        WHERE service_order_id = $1 ORDER BY type, amount`,
      [orderId],
    );
  const payoutOf = async (orderId: string) =>
    (await payouts(orderId)).find((row) => row.type === 'PAYOUT')!;
  const makeDue = (orderId: string) =>
    flow.sql(
      `UPDATE disbursements SET eligible_at = now() - interval '1 minute' WHERE service_order_id = $1`,
      [orderId],
    );
  const markPaid = (id: string, auth: Auth) =>
    request(flow.http)
      .post(`${API}/admin/disbursements/${id}/mark-paid`)
      .set(auth)
      .send({ transferCode: 'FT001' });
  const complaintId = async (orderId: string) =>
    (
      await flow.sql(
        'SELECT id FROM pickup_fee_complaints WHERE service_order_id = $1',
        [orderId],
      )
    )[0].id as string;
  const resolve = (id: string, auth: Auth, decision: string) =>
    request(flow.http)
      .post(`${ADMIN_API}/${id}/resolve`)
      .set(auth)
      .send({ decision, note: 'Ảnh không khớp chậu và lá cây khách đăng' });

  it('mở khiếu nại → lệnh 60.000 bị giữ, Admin không chi được; phán khách đúng → khách tổng 484.000, vườn 0 và +1, sổ về 0', async () => {
    const h = await rejected();
    const admin = await seed.admin();
    const opened = await complain(h).expect(201);
    expect(opened.body).toMatchObject({
      status: 'OPEN',
      canOpen: false,
      ...REASON,
    });
    await makeDue(h.id);
    const payout = await payoutOf(h.id);
    expect(payout.hold_reason).toBe('PICKUP_FEE_COMPLAINT');
    expect(
      message(await markPaid(payout.id as string, admin.auth).expect(409)),
    ).toBe('DISBURSEMENT_ON_HOLD');
    const listed = await request(flow.http)
      .get(`${API}/admin/disbursements?status=PENDING&limit=50`)
      .set(admin.auth)
      .expect(200);
    const row = (listed.body.data as Record<string, any>[]).find(
      (item) => item.id === payout.id,
    )!;
    expect(row).toMatchObject({
      isEligible: false,
      holdReason: 'PICKUP_FEE_COMPLAINT',
    });
    expect(row.qrImageUrl).toBeNull();

    // Hồ sơ Admin so ảnh: ảnh khách lúc đặt cạnh ảnh vườn chụp, kèm khoảng cách; không lộ mật khẩu / tài khoản.
    const id = await complaintId(h.id);
    const list = await request(flow.http)
      .get(`${ADMIN_API}?status=OPEN`)
      .set(admin.auth)
      .expect(200);
    expect(list.body).toMatchObject({
      total: 1,
      data: [{ id, orderId: h.id, status: 'OPEN', pickupFee: '60000' }],
    });
    const file = await request(flow.http)
      .get(`${ADMIN_API}/${id}`)
      .set(admin.auth)
      .expect(200);
    expect(file.body.plants).toHaveLength(2);
    expect(file.body.plants[0]).toMatchObject({
      rejectReason: 'POOR_CONDITION',
      customerPhotos: [{ photoUrl: 'https://example.com/lan-1.jpg' }],
      assessments: [{ rootCondition: 'POOR' }],
    });
    expect(file.body.plants[0].assessments[0].photos[0].distanceM).toBe(0);
    expect(file.body.handoverStartedAt).not.toBeNull();
    expect(JSON.stringify([list.body, file.body])).not.toMatch(
      /passwordHash|bankAccount|9876543210|0123456789/,
    );

    const res = await resolve(id, admin.auth, 'UPHELD').expect(200);
    expect(res.body).toMatchObject({
      status: 'UPHELD',
      moneyOutcome: 'REFUNDED',
      amount: '60000',
    });
    expect(await payouts(h.id)).toMatchObject([
      { type: 'PAYOUT', amount: '60000', status: 'CANCELLED' },
      { type: 'REFUND', amount: '60000', status: 'PENDING' },
      { type: 'REFUND', amount: '424000', status: 'PENDING' },
    ]);
    const [sums] = await flow.sql(
      `SELECT (-SUM(amount) FILTER (WHERE entry_type = 'REFUND'))::text AS refund,
              (-SUM(amount) FILTER (WHERE entry_type = 'PAYOUT'))::text AS payout,
              MIN(balance_after)::text AS low
         FROM escrow_ledger WHERE service_order_id = $1 AND book = 'ORDER'`,
      [h.id],
    );
    expect(sums).toEqual({ refund: '484000', payout: '0', low: '0' });
    await flow.expectAllBooksZero(h.id);
    expect(await h.row()).toMatchObject({
      status: 'CANCELLED',
      cancel_code: 'PLANTS_REJECTED',
      cancelled_order_count: 1,
    });
    const [fee] = await flow.sql(
      `SELECT status FROM payment_components WHERE service_order_id = $1 AND component_type = 'PICKUP_FEE'`,
      [h.id],
    );
    expect(fee.status).toBe('REFUNDED');
    expect(
      message(await markPaid(payout.id as string, admin.auth).expect(409)),
    ).toBe('DISBURSEMENT_CANCELLED');

    // Phán lần hai bị chặn, tiền và số lần bỏ đơn không đổi.
    expect(message(await resolve(id, admin.auth, 'REJECTED').expect(409))).toBe(
      'COMPLAINT_ALREADY_RESOLVED',
    );
    expect((await h.row()).cancelled_order_count).toBe(1);
    const view = await flow.detail(h.id, h.customer.auth);
    expect(view.pickupFeeComplaint).toMatchObject({
      status: 'UPHELD',
      canOpen: false,
      resolutionNote: 'Ảnh không khớp chậu và lá cây khách đăng',
    });
    for (const accountId of [h.customer.accountId, h.provider.accountId]) {
      expect(
        await flow.notices(accountId, 'PICKUP_FEE_COMPLAINT_RESOLVED'),
      ).toHaveLength(1);
    }
  });

  it('phán vườn đúng → hết giữ, tới hạn thì chi 60.000 bình thường, không tính bỏ đơn', async () => {
    const h = await rejected();
    const admin = await seed.admin();
    await complain(h).expect(201);
    const res = await resolve(
      await complaintId(h.id),
      admin.auth,
      'REJECTED',
    ).expect(200);
    expect(res.body).toMatchObject({ moneyOutcome: 'PROVIDER_KEEPS' });
    expect((await h.row()).cancelled_order_count).toBe(0);
    await makeDue(h.id);
    const payout = await payoutOf(h.id);
    expect(payout).toMatchObject({ status: 'PENDING', hold_reason: null });
    await markPaid(payout.id as string, admin.auth).expect(200);
    await flow.expectAllBooksZero(h.id);
  });

  it('gắn cờ hết, khách im lặng rồi không khiếu nại: trước 3 ngày Admin chưa chi được kể cả khi máy demo tắt chờ đối soát, đủ hạn thì chi 60.000', async () => {
    jest.restoreAllMocks();
    usePickupRules(ctx, { DISBURSE_HOLD_MINUTES: 0 });
    const h = await paidOrder(flow, seed);
    const admin = await seed.admin();
    await h.assess(h.plantA, flagRoot()).expect(201);
    await h.assess(h.plantB, flagRoot()).expect(201);
    await flow.post(`${h.id}/handover/complete`, h.provider.auth).expect(200);
    await flow.sql(
      `UPDATE handovers SET customer_confirm_due_at = now() - interval '1 minute' WHERE service_order_id = $1`,
      [h.id],
    );
    await ctx.app.get(OrderDeadlinesService).cancelUnconfirmedHandovers();
    const payoutId = (await payoutOf(h.id)).id as string;
    expect(message(await markPaid(payoutId, admin.auth).expect(409))).toBe(
      'DISBURSEMENT_NOT_ELIGIBLE',
    );
    await makeDue(h.id);
    await markPaid(payoutId, admin.auth).expect(200);
    expect(await payoutOf(h.id)).toMatchObject({
      status: 'PAID',
      amount: '60000',
    });
    await flow.expectAllBooksZero(h.id);
  });

  it('chặn: khiếu nại lần hai, quá hạn, đã chi, đơn không thuộc diện, người lạ, sai vai', async () => {
    const twice = await rejected();
    // Bấm đúp cùng lúc: đúng một lần được nhận.
    const both = await Promise.all([complain(twice), complain(twice)]);
    expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(message(await complain(twice).expect(409))).toBe(
      'COMPLAINT_ALREADY_EXISTS',
    );
    await complain(twice, twice.provider.auth).expect(403);

    const late = await rejected();
    await complain(late, twice.customer.auth).expect(404);
    await flow.sql(
      `UPDATE service_orders SET pickup_fee_complaint_due_at = now() - interval '1 second' WHERE id = $1`,
      [late.id],
    );
    expect(message(await complain(late).expect(409))).toBe(
      'COMPLAINT_WINDOW_CLOSED',
    );
    const lateView = await flow.detail(late.id, late.customer.auth);
    expect(lateView.pickupFeeComplaint.canOpen).toBe(false);

    const admin = await seed.admin();
    const paid = await rejected();
    await makeDue(paid.id);
    await markPaid((await payoutOf(paid.id)).id as string, admin.auth).expect(
      200,
    );
    expect(message(await complain(paid).expect(409))).toBe(
      'PICKUP_FEE_ALREADY_PAID',
    );

    const self = await paidOrder(flow, seed);
    await self.cancel('PROVIDER_CANNOT_SERVE').expect(200);
    expect(message(await complain(self).expect(409))).toBe(
      'COMPLAINT_NOT_ALLOWED',
    );
    await request(flow.http).get(ADMIN_API).set(self.customer.auth).expect(403);
  });

  it('khách vắng nhà bị khiếu nại: hồ sơ Admin có ảnh cổng; hai Admin phán cùng lúc → đúng một người được, tiền và số lần bỏ đơn chỉ đổi một lần', async () => {
    const h = await paidOrder(flow, seed);
    await h.setPickup(-31);
    await h.cancel('CUSTOMER_ABSENT', [NEAR_PHOTO]).expect(200);
    const [cancelled] = await flow.sql(
      `SELECT body FROM notifications WHERE account_id = $1 AND type = 'ORDER_CANCELLED'`,
      [h.customer.accountId],
    );
    expect(cancelled.body).toContain('giữ phí lấy cây 60.000đ');
    await complain(h).expect(201);
    const id = await complaintId(h.id);
    const admins = [await seed.admin(), await seed.admin()];
    const file = await request(flow.http)
      .get(`${ADMIN_API}/${id}`)
      .set(admins[0].auth)
      .expect(200);
    expect(file.body.cancelPhotos).toMatchObject([{ distanceM: 0 }]);
    const both = await Promise.all(
      admins.map((admin) => resolve(id, admin.auth, 'UPHELD')),
    );
    expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await payouts(h.id)).toMatchObject([
      { type: 'PAYOUT', amount: '60000', status: 'CANCELLED' },
      { type: 'REFUND', amount: '60000', status: 'PENDING' },
      { type: 'REFUND', amount: '424000', status: 'PENDING' },
    ]);
    await flow.expectAllBooksZero(h.id);
    expect((await h.row()).cancelled_order_count).toBe(1);
    // Vườn thấy kết luận, không thấy lời và ảnh khách gửi.
    const view = await flow.detail(h.id, h.provider.auth);
    expect(view.pickupFeeComplaint).toMatchObject({
      status: 'UPHELD',
      canOpen: false,
      reason: null,
      photoUrls: [],
    });
  });

  it('khiếu nại cùng lúc Admin bấm "Đã chuyển": đúng một bên thắng', async () => {
    const h = await rejected();
    const admin = await seed.admin();
    await makeDue(h.id);
    const payout = await payoutOf(h.id);
    const [opened, paid] = await Promise.all([
      complain(h),
      markPaid(payout.id as string, admin.auth),
    ]);
    const after = await payoutOf(h.id);
    if (opened.status === 201) {
      expect(message(paid)).toBe('DISBURSEMENT_ON_HOLD');
      expect(after).toMatchObject({
        status: 'PENDING',
        hold_reason: 'PICKUP_FEE_COMPLAINT',
      });
    } else {
      expect(message(opened)).toBe('PICKUP_FEE_ALREADY_PAID');
      expect(paid.status).toBe(200);
      expect(after).toMatchObject({ status: 'PAID', hold_reason: null });
    }
  });

  it('ngân hàng báo tiền đã ra lúc đang giữ → lệnh PAID, Admin được báo; phán khách đúng → MANUAL, không ghi sổ khống, vẫn +1', async () => {
    const h = await rejected();
    const admin = await seed.admin();
    await complain(h).expect(201);
    const payout = await payoutOf(h.id);
    await seed.webhookOut(payout.payout_code as string, '60000').expect(200);
    expect((await payoutOf(h.id)).status).toBe('PAID');
    expect(
      await flow.notices(admin.accountId, 'PICKUP_FEE_PAID_ON_HOLD'),
    ).toHaveLength(1);
    const before = await flow.ledger(h.id, 'ORDER');
    const res = await resolve(
      await complaintId(h.id),
      admin.auth,
      'UPHELD',
    ).expect(200);
    expect(res.body).toMatchObject({ moneyOutcome: 'MANUAL' });
    // Không hứa "được hoàn thêm" khi chưa có lệnh hoàn; Admin thấy đơn phải xử tay trong danh sách.
    const [notice] = await flow.sql(
      `SELECT body FROM notifications WHERE account_id = $1
        AND metadata->>'event' = 'PICKUP_FEE_COMPLAINT_RESOLVED'`,
      [h.customer.accountId],
    );
    expect(notice.body).toContain('đã lỡ chuyển cho nhà vườn');
    expect(notice.body).not.toContain('Bạn được hoàn thêm');
    const list = await request(flow.http)
      .get(ADMIN_API)
      .set(admin.auth)
      .expect(200);
    expect(list.body.data[0].needsManualRefund).toBe(true);
    expect(await flow.ledger(h.id, 'ORDER')).toEqual(before);
    expect(await flow.disbursements(h.id)).toHaveLength(2);
    expect((await h.row()).cancelled_order_count).toBe(1);
  });
});
