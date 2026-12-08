import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrderSeed } from './orders/order-seed';
import {
  DAY_MS,
  ReturnFlow,
  msOff,
  type ReturnCtx,
} from './orders/return-helpers';

const API = '/api/v1';
// Sai số cho các mốc "now + x" (giờ máy test vs giờ ghi trong DB).
const TOLERANCE_MS = 60 * 1000;

/**
 * Khách lấy cây về sớm, trên Postgres thật. Đơn mẫu (contract FE mục 10): 2 cây × 200.000, gói 30 ngày,
 * khách trả 484.000 (400.000 công + 24.000 phí 6% + 60.000 phí lấy cây) + khai giá cây A 300.000;
 * vườn nộp bảo đảm 3.400.000. Lùi care_started_at 9 ngày 6 giờ → bấm bây giờ tính 10/30 ngày:
 * đã dùng 133.333, hoàn 266.667 + 6% 16.000 = 282.667; vườn 177.333; nền tảng 24.000.
 */
describe('Khách lấy cây về sớm (e2e)', () => {
  let ctx: AuthTestApp;
  let flow: ReturnFlow;
  let deadlines: OrderDeadlinesService;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    flow = new ReturnFlow(ctx, new OrderSeed(ctx));
    deadlines = ctx.app.get(OrderDeadlinesService);
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  const earlyReturn = (c: ReturnCtx, body: object = {}) =>
    flow.post(`${c.order.orderId}/early-return`, c.customer.auth, body);

  // Đơn đang chăm được 9 ngày 6 giờ.
  const toDay10 = async () => {
    const c = await flow.toInCare();
    await flow.setCareElapsed(c.order.orderId);
    return c;
  };

  const AMOUNTS_DAY10 = {
    usedDays: 10,
    durationDays: 30,
    usedAmount: '133333',
    refundAmount: '266667',
    feeRefund: '16000',
    customerReceives: '282667',
  };

  it('xem trước 10/30 ngày → bấm: khối earlyReturn, hạn trả +24 giờ, vườn nhận thông báo; bấm lần 2 → 409; vườn đề xuất add-on → 409; trả xong: khách 282.667, vườn 177.333, 3 sổ về 0', async () => {
    const c = await toDay10();
    const id = c.order.orderId;

    const before = await flow.detail(id, c.customer.auth);
    expect(before.earlyReturnPreview).toMatchObject({
      ...AMOUNTS_DAY10,
      declaredDepositReturned: '300000',
      paidAddons: [],
    });
    expect(
      msOff(before.earlyReturnPreview.returnDueAt, Date.now(), DAY_MS),
    ).toBeLessThan(TOLERANCE_MS);
    expect(before.earlyReturn).toBeNull();
    expect(before.returnSchedule).toBeNull();
    expect(before.abandonment).toBeNull();
    // Chỉ khách thấy khối xem trước.
    expect(
      (await flow.detail(id, c.provider.auth)).earlyReturnPreview,
    ).toBeNull();

    // Vườn / người ngoài không bấm được.
    await flow.post(`${id}/early-return`, c.provider.auth).expect(403);
    const outsider = await flow.seed.customer();
    const notMine = await flow
      .post(`${id}/early-return`, outsider.auth)
      .expect(404);
    expect(notMine.body.message).toBe('ORDER_NOT_FOUND');

    const pressedAt = Date.now();
    const res = await earlyReturn(c).expect(200);
    expect(res.body).toMatchObject({
      orderId: id,
      serviceEndAt: expect.any(String),
      returnDueAt: expect.any(String),
      earlyReturn: { ...AMOUNTS_DAY10, requestedAt: res.body.serviceEndAt },
      refundedAddons: [],
    });
    expect(msOff(res.body.returnDueAt, pressedAt, DAY_MS)).toBeLessThan(
      TOLERANCE_MS,
    );
    expect(
      new Date(res.body.returnDueAt).getTime() -
        new Date(res.body.serviceEndAt).getTime(),
    ).toBe(DAY_MS);

    const after = await flow.detail(id, c.customer.auth);
    expect(after.status).toBe('IN_CARE');
    expect(after.earlyReturnPreview).toBeNull();
    expect(after.earlyReturn).toMatchObject(AMOUNTS_DAY10);
    expect(after.returnSchedule).toMatchObject({
      returnDueAt: res.body.returnDueAt,
      isLate: false,
      lateAt: null,
      absentCount: 0,
      canReschedule: false,
      redeliveryAt: null,
      awaitingAdmin: false,
    });
    expect(after.isReturnOverdue).toBe(false);
    const providerView = await flow.detail(id, c.provider.auth);
    expect(providerView.earlyReturn).toMatchObject(AMOUNTS_DAY10);
    expect(providerView.returnSchedule.returnDueAt).toBe(res.body.returnDueAt);

    const notices = await flow.notices(
      c.provider.accountId,
      'EARLY_RETURN_REQUESTED',
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      type: 'SYSTEM_ANNOUNCEMENT',
      ref_id: id,
      metadata: { orderId: id, returnDueAt: res.body.returnDueAt },
    });

    const again = await earlyReturn(c).expect(409);
    expect(again.body.message).toBe('EARLY_RETURN_ALREADY_REQUESTED');

    const blocked = await flow
      .post(`${id}/addons`, c.provider.auth, {
        title: 'Thay giá thể',
        reason: 'Giá thể đã mục',
        price: '100000',
        photoUrls: ['https://example.com/re-ung.jpg'],
      })
      .expect(409);
    expect(blocked.body.message).toBe('ADDON_BLOCKED_RETURNING');

    // Trả cây trước hạn chăm: không bị CARE_NOT_DUE.
    await flow.returnToAwaiting(c);
    const done = await flow
      .post(`${id}/return/confirm`, c.customer.auth)
      .expect(200);
    expect(done.body.status).toBe('COMPLETED');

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
    // Khối earlyReturn đứng yên sau khi đã chia tiền.
    const completed = await flow.detail(id, c.customer.auth);
    expect(completed.earlyReturn).toMatchObject(AMOUNTS_DAY10);
    expect(completed.status).toBe('COMPLETED');
  });

  it('mốc biên xem trước: chăm 2 giờ → 1 ngày, khách nhận 409.867; 24 giờ cuối → 30/30, hoàn 0 vẫn cho bấm; hết hạn chăm → CARE_ALREADY_DUE', async () => {
    const c = await flow.toInCare();
    const id = c.order.orderId;

    await flow.setCareElapsed(id, '2 hours');
    expect(
      (await flow.detail(id, c.customer.auth)).earlyReturnPreview,
    ).toMatchObject({
      usedDays: 1,
      usedAmount: '13333',
      refundAmount: '386667',
      feeRefund: '23200',
      customerReceives: '409867',
    });

    await flow.setCareElapsed(id, '29 days 14 hours');
    const last = (await flow.detail(id, c.customer.auth)).earlyReturnPreview;
    expect(last).toMatchObject({
      usedDays: 30,
      usedAmount: '400000',
      refundAmount: '0',
      customerReceives: '0',
    });

    await flow.makeCareDue(id);
    expect(
      (await flow.detail(id, c.customer.auth)).earlyReturnPreview,
    ).toBeNull();
    const due = await earlyReturn(c).expect(409);
    expect(due.body.message).toBe('CARE_ALREADY_DUE');

    // Quay lại 24 giờ cuối: R = 0 vẫn bấm được.
    await flow.setCareElapsed(id, '29 days 14 hours');
    const zero = await earlyReturn(c).expect(200);
    expect(zero.body.earlyReturn).toMatchObject({
      usedDays: 30,
      refundAmount: '0',
      customerReceives: '0',
    });
  });

  it('add-on PAID: body rỗng / addonId lạ → ADDON_DECISION_REQUIRED; chọn Huỷ → add-on REFUNDED + lệnh chi hoàn 106.000 ngay; mở phiên trả trước hạn chăm được', async () => {
    const c = await flow.toInCare();
    const id = c.order.orderId;
    const addon = await flow.paidAddon(c);
    await flow.setCareElapsed(id);

    const preview = (await flow.detail(id, c.customer.auth)).earlyReturnPreview;
    expect(preview).toMatchObject({
      ...AMOUNTS_DAY10,
      paidAddons: [
        { addonId: addon.id, title: 'Thay giá thể', amount: '106000' },
      ],
    });

    const empty = await earlyReturn(c).expect(400);
    expect(empty.body.message).toBe('ADDON_DECISION_REQUIRED');
    const alien = await earlyReturn(c, {
      addonDecisions: [{ addonId: randomUUID(), decision: 'CANCEL' }],
    }).expect(400);
    expect(alien.body.message).toBe('ADDON_DECISION_REQUIRED');
    // Bị từ chối thì chưa ghi gì.
    expect((await flow.detail(id, c.customer.auth)).earlyReturn).toBeNull();

    const res = await earlyReturn(c, {
      addonDecisions: [{ addonId: addon.id, decision: 'CANCEL' }],
    }).expect(200);
    expect(res.body.refundedAddons).toEqual([
      { addonId: addon.id, amount: '106000' },
    ]);
    expect(res.body.earlyReturn).toMatchObject(AMOUNTS_DAY10);
    const [row] = await flow.sql(
      `SELECT status, refunded_at FROM addon_proposals WHERE id = $1`,
      [addon.id],
    );
    expect(row.status).toBe('REFUNDED');
    expect(row.refunded_at).not.toBeNull();
    expect(await flow.disbursements(id)).toEqual([
      { type: 'REFUND', amount: '106000', to: 'CUSTOMER' },
    ]);

    // Đơn lấy sớm: mở phiên trả ngay, không CARE_NOT_DUE.
    const started = await flow
      .post(`${id}/return/start`, c.provider.auth)
      .expect(200);
    expect(started.body.status).toBe('RETURN_IN_PROGRESS');
  });

  it('add-on chọn Giữ mà vườn chưa làm → lúc mở phiên trả tự hoàn 106.000; trả xong: khách 282.667 + 106.000, vườn 177.333, 3 sổ về 0', async () => {
    const c = await flow.toInCare();
    const id = c.order.orderId;
    const addon = await flow.paidAddon(c);
    await flow.setCareElapsed(id);

    const res = await earlyReturn(c, {
      addonDecisions: [{ addonId: addon.id, decision: 'KEEP' }],
    }).expect(200);
    expect(res.body.refundedAddons).toEqual([]);
    const status = async () =>
      (
        await flow.sql(`SELECT status FROM addon_proposals WHERE id = $1`, [
          addon.id,
        ])
      )[0].status as string;
    expect(await status()).toBe('PAID');
    expect(await flow.disbursements(id)).toEqual([]);

    await flow.returnToAwaiting(c);
    expect(await status()).toBe('REFUNDED');
    await flow.post(`${id}/return/confirm`, c.customer.auth).expect(200);

    await flow.expectAllBooksZero(id);
    expect(await flow.disbursements(id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'PAYOUT', amount: '177333', to: 'PROVIDER' },
      { type: 'REFUND', amount: '106000', to: 'CUSTOMER' },
      { type: 'REFUND', amount: '282667', to: 'CUSTOMER' },
      { type: 'SECURITY_RETURN', amount: '3400000', to: 'PROVIDER' },
    ]);
  });

  it('bộ quét: còn 6 giờ → nhắc vườn RETURN_DUE_SOON đúng 1 lần; quá hạn → isLate, late_return_count = 1, báo 3 bên, chạy lại không tăng', async () => {
    const c = await toDay10();
    const id = c.order.orderId;
    const admin = await flow.seed.admin();
    await earlyReturn(c).expect(200);

    // Còn hơn 6 giờ → chưa nhắc.
    expect(await deadlines.remindReturnsDue()).toBe(0);

    await flow.sql(
      `UPDATE service_orders SET service_end_at = now() - interval '18 hours',
              return_due_at = now() + interval '5 hours 59 minutes' WHERE id = $1`,
      [id],
    );
    expect(await deadlines.remindReturnsDue()).toBe(1);
    expect(await deadlines.remindReturnsDue()).toBe(0);
    const reminders = await flow.notices(
      c.provider.accountId,
      'RETURN_DUE_SOON',
    );
    expect(reminders).toHaveLength(1);
    expect(reminders[0].ref_id).toBe(id);

    // Chưa quá hạn → không trễ.
    expect(await deadlines.flagLateReturns()).toBe(0);
    await flow.sql(
      `UPDATE service_orders SET return_due_at = now() - interval '1 minute' WHERE id = $1`,
      [id],
    );
    expect(await deadlines.flagLateReturns()).toBe(1);
    expect(await deadlines.flagLateReturns()).toBe(0);

    const view = await flow.detail(id, c.customer.auth);
    expect(view.returnSchedule).toMatchObject({
      isLate: true,
      lateAt: expect.any(String),
    });
    const [{ late_return_count }] = await flow.sql(
      `SELECT late_return_count FROM provider_profiles WHERE id = $1`,
      [c.provider.profileId],
    );
    expect(late_return_count).toBe(1);
    for (const accountId of [
      c.customer.accountId,
      c.provider.accountId,
      admin.accountId,
    ]) {
      expect(await flow.notices(accountId, 'RETURN_LATE')).toHaveLength(1);
    }

    // Trễ rồi vẫn trả cây bình thường.
    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
  });

  it('tranh chấp sau khi trả sớm: trần hoàn tiền công = phần đã dùng 133.333 (đề nghị 133.334 → OFFER_EXCEEDS_CAP)', async () => {
    const c = await toDay10();
    const id = c.order.orderId;
    await earlyReturn(c).expect(200);
    await flow.returnToAwaiting(c);

    await flow
      .post(`${id}/dispute`, c.customer.auth, {
        reason: 'Cây chết sau kỳ chăm',
        description: 'Nhận lại cây thì lá đã héo.',
        plantIds: [c.plantA],
        evidence: [
          {
            photoUrl: 'https://example.com/cay-heo.jpg',
            plantId: c.plantA,
          },
        ],
      })
      .expect(201);
    const view = await request(flow.http)
      .get(`${API}/orders/${id}/dispute`)
      .set(c.customer.auth)
      .expect(200);
    expect(view.body.caps).toEqual({
      refundCap: '133333',
      compensationCap: '3000000',
    });

    const over = await flow
      .post(`${id}/dispute/offers`, c.provider.auth, {
        refundAmount: '133334',
        compensationAmount: '0',
      })
      .expect(400);
    expect(over.body.message).toBe('OFFER_EXCEEDS_CAP');
    await flow
      .post(`${id}/dispute/offers`, c.provider.auth, {
        refundAmount: '133333',
        compensationAmount: '0',
      })
      .expect(201);
  });

  it('khối xem trước tính đúng lúc mở màn: bấm muộn hơn sang khối 24 giờ kế thì ngày tăng 1', async () => {
    // 9 ngày 23 giờ 59 phút 30 giây → 10 ngày; lùi thêm 1 phút trước khi bấm → 11 ngày.
    const c = await flow.toInCare();
    const id = c.order.orderId;
    await flow.setCareElapsed(id, '9 days 23 hours 59 minutes 30 seconds');
    expect(
      (await flow.detail(id, c.customer.auth)).earlyReturnPreview.usedDays,
    ).toBe(10);
    await flow.setCareElapsed(id, '10 days 1 minute');
    const res = await earlyReturn(c).expect(200);
    expect(res.body.earlyReturn.usedDays).toBe(11);
  });
});
