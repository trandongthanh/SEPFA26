import request from 'supertest';
import type { App } from 'supertest/types';
import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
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
 * Add-on (việc phát sinh lúc đang chăm) trên Postgres thật: đề xuất → khách trả lời → QR + webhook →
 * vườn báo xong → trả cây → chia tiền. Đơn mẫu 2 cây × 200.000, phí lấy cây 60.000 (khách đã trả 484.000);
 * add-on "Thay giá thể" 100.000 → khách chuyển 106.000 → vườn nhận 500.000, nền tảng 90.000, sổ về 0.
 */
describe('Add-on: đề xuất, trả tiền, báo xong, chia tiền (e2e)', () => {
  let ctx: AuthTestApp;
  let http: App;
  let seed: OrderSeed;
  let deadlines: OrderDeadlinesService;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer() as App;
    seed = new OrderSeed(ctx);
    deadlines = ctx.app.get(OrderDeadlinesService);
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  const post = (path: string, auth: Auth, body: object = {}) =>
    request(http).post(`${API}/orders/${path}`).set(auth).send(body);

  const detail = async (orderId: string, auth: Auth) =>
    (await request(http).get(`${API}/orders/${orderId}`).set(auth).expect(200))
      .body as Record<string, any>;

  const listAddons = async (orderId: string, auth: Auth) =>
    (
      await request(http)
        .get(`${API}/orders/${orderId}/addons`)
        .set(auth)
        .expect(200)
    ).body as Record<string, any>[];

  const sql = (query: string, params: unknown[] = []) =>
    ctx.dataSource.query(query, params) as Promise<Record<string, any>[]>;

  interface Ctx {
    customer: OrderActor;
    provider: OrderProvider;
    order: DraftOrder;
  }

  // Đơn đã thanh toán (PAID) bằng API thật: gửi đơn → vườn nhận → hai bên ký → tiền về.
  const toPaid = async ({ plantCount = 2 } = {}): Promise<Ctx> => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider, { plantCount });
    const id = order.orderId;
    await post(`${id}/submit`, customer.auth).expect(200);
    await post(`${id}/negotiation/respond`, provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
    await post(`${id}/agreement/sign`, customer.auth).expect(200);
    await post(`${id}/agreement/sign`, provider.auth).expect(200);
    await seed.webhook(order.orderCode, order.amountDue).expect(200);
    return { customer, provider, order };
  };

  const assess = (c: Ctx, plantId: string, decision = 'ACCEPT') =>
    post(
      `${c.order.orderId}/handover/plants/${plantId}/assess`,
      c.provider.auth,
      {
        checklist: { leaf: 'xanh' },
        decision,
        isHighRisk: false,
        photos: [{ photoUrl: 'https://example.com/in.jpg' }],
      },
    ).expect(201);

  // Vườn đang khám cây (HANDOVER_IN_PROGRESS): `decisions[i]` = quyết định cho cây thứ i, thiếu = chưa khám.
  const toHandover = async ({
    plantCount = 2,
    decisions = [] as string[],
  } = {}): Promise<Ctx> => {
    const c = await toPaid({ plantCount });
    await post(`${c.order.orderId}/handover/start`, c.provider.auth).expect(
      201,
    );
    for (const [i, decision] of decisions.entries()) {
      await assess(c, c.order.plantIds[i], decision);
    }
    return c;
  };

  const completeHandover = (c: Ctx) =>
    post(`${c.order.orderId}/handover/complete`, c.provider.auth).expect(200);

  // Khách đồng ý biên bản + vườn nộp đủ tiền bảo đảm → IN_CARE.
  const confirmAndPayDeposit = async (c: Ctx) => {
    await post(`${c.order.orderId}/handover/confirm`, c.customer.auth).expect(
      200,
    );
    await seed.paySecurityDeposit(c.order.orderId);
  };

  // Đi hết luồng nhận cây bằng API thật → đơn IN_CARE (khách đã trả 484.000).
  const toInCare = async ({ rejectFirst = false } = {}): Promise<Ctx> => {
    const c = await toHandover({
      decisions: [rejectFirst ? 'REJECT' : 'ACCEPT', 'ACCEPT'],
    });
    await completeHandover(c);
    await confirmAndPayDeposit(c);
    return c;
  };

  const addonBody = (overrides: object = {}) => ({
    title: 'Thay giá thể',
    reason: 'Giá thể đã mục, rễ bắt đầu úng',
    price: '100000',
    photoUrls: ['https://example.com/re-ung.jpg'],
    ...overrides,
  });

  const propose = async (c: Ctx, overrides: object = {}) =>
    (
      await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody(overrides),
      ).expect(201)
    ).body as Record<string, any>;

  const respond = (c: Ctx, addonId: string, decision: string, auth?: Auth) =>
    post(
      `${c.order.orderId}/addons/${addonId}/respond`,
      auth ?? c.customer.auth,
      { decision },
    );

  const DONE_BODY = {
    photoUrls: ['https://example.com/da-thay.jpg'],
    note: 'Đã thay dớn',
  };

  const complete = (
    c: Ctx,
    addonId: string,
    auth?: Auth,
    body: object = DONE_BODY,
  ) =>
    post(
      `${c.order.orderId}/addons/${addonId}/complete`,
      auth ?? c.provider.auth,
      body,
    );

  // Đề xuất → khách đồng ý → tiền về đủ → PAID.
  const paidAddon = async (c: Ctx, overrides: object = {}) => {
    const addon = await propose(c, overrides);
    const accepted = (await respond(c, addon.id, 'ACCEPT').expect(200))
      .body as Record<string, any>;
    await seed.webhook(addon.addonCode, accepted.amountDue).expect(200);
    return addon;
  };

  const makeCareDue = (orderId: string) =>
    sql(
      `UPDATE service_orders
         SET care_started_at = care_started_at - interval '40 days',
             care_due_at = now() - interval '1 hour'
       WHERE id = $1`,
      [orderId],
    );

  // Trả cây trọn vẹn: tới hạn → bắt đầu → kiểm từng cây → chốt → khách xác nhận → COMPLETED.
  const returnAndComplete = async (c: Ctx) => {
    const id = c.order.orderId;
    await makeCareDue(id);
    await post(`${id}/return/start`, c.provider.auth).expect(200);
    for (const plantId of c.order.plantIds) {
      await post(`${id}/return/plants/${plantId}/assess`, c.provider.auth, {
        checklist: { leaf: 'xanh' },
        photos: [{ photoUrl: 'https://example.com/out.jpg' }],
      }).expect(201);
    }
    await post(`${id}/return/complete`, c.provider.auth).expect(200);
    await post(`${id}/return/confirm`, c.customer.auth).expect(200);
  };

  // Sổ ĐƠN (book ORDER) — tiền bảo đảm của vườn nằm ở sổ riêng, không cộng lẫn vào đây.
  const ledgerOf = (orderId: string) =>
    sql(
      `SELECT entry_type, amount FROM escrow_ledger WHERE service_order_id = $1 AND book = 'ORDER'
        ORDER BY created_at, CASE entry_type WHEN 'PLATFORM_FEE' THEN 1 WHEN 'PAYOUT' THEN 2 ELSE 0 END`,
      [orderId],
    );

  const balanceOf = async (orderId: string) =>
    (
      await sql(
        `SELECT COALESCE(SUM(amount), 0)::text AS sum FROM escrow_ledger
          WHERE service_order_id = $1 AND book = 'ORDER'`,
        [orderId],
      )
    )[0].sum as string;

  describe('vườn đề xuất', () => {
    it('đơn IN_CARE → 201 PENDING, hạn trả lời 48 giờ, có mã ADDON riêng, hiện sẵn số khách sẽ phải trả', async () => {
      const c = await toInCare();
      const before = Date.now();
      const addon = await propose(c, { plantId: c.order.plantIds[0] });

      expect(addon.status).toBe('PENDING');
      // Đơn đang chăm → khách bấm Đồng ý được ngay.
      expect(addon.canRespond).toBe(true);
      expect(addon.addonCode).toMatch(/^ADDON[0-9A-F]{8}$/);
      expect(addon.price).toBe('100000');
      expect(addon.customerFee).toBe('6000');
      expect(addon.amountDue).toBe('106000');
      expect(addon.plant).toEqual({ id: c.order.plantIds[0], name: 'Lan 1' });
      const dueInHours =
        (new Date(addon.respondDueAt).getTime() - before) / 3_600_000;
      expect(dueInHours).toBeGreaterThan(47.9);
      expect(dueInHours).toBeLessThan(48.1);

      // Cả khách lẫn vườn đều thấy; chi tiết đơn báo có 1 đề xuất đang mở.
      expect(await listAddons(c.order.orderId, c.customer.auth)).toHaveLength(
        1,
      );
      expect(await listAddons(c.order.orderId, c.provider.auth)).toHaveLength(
        1,
      );
      expect(
        (await detail(c.order.orderId, c.customer.auth)).openAddonCount,
      ).toBe(1);
    });

    it('cây của đơn khác hoặc cây bị từ chối lúc nhận → 400 PLANT_NOT_IN_ORDER', async () => {
      const c = await toInCare({ rejectFirst: true });
      const other = await toInCare();

      const foreign = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ plantId: other.order.plantIds[0] }),
      ).expect(400);
      expect(foreign.body.message).toBe('PLANT_NOT_IN_ORDER');

      const rejected = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ plantId: c.order.plantIds[0] }),
      ).expect(400);
      expect(rejected.body.message).toBe('PLANT_NOT_IN_ORDER');
    });

    it('đơn chưa tới bước khám cây (nháp, đã thanh toán) → 409; vườn khác → 404; khách gọi → 403; giá ngoài khoảng / thiếu ảnh → 400', async () => {
      const customer = await seed.customer();
      const provider = await seed.provider();
      const draft = await seed.draftOrder(customer, provider);
      const notInCare = await post(
        `${draft.orderId}/addons`,
        provider.auth,
        addonBody(),
      ).expect(409);
      expect(notInCare.body.message).toBe('INVALID_STATE_TRANSITION');

      const paid = await toPaid();
      const paidRes = await post(
        `${paid.order.orderId}/addons`,
        paid.provider.auth,
        addonBody(),
      ).expect(409);
      expect(paidRes.body.message).toBe('INVALID_STATE_TRANSITION');

      const c = await toInCare();
      const stranger = await seed.provider();
      const notMine = await post(
        `${c.order.orderId}/addons`,
        stranger.auth,
        addonBody(),
      ).expect(404);
      expect(notMine.body.message).toBe('ORDER_NOT_FOUND');

      await post(
        `${c.order.orderId}/addons`,
        c.customer.auth,
        addonBody(),
      ).expect(403);

      const tooCheap = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ price: '999' }),
      ).expect(400);
      expect(tooCheap.body.message).toBe('ADDON_PRICE_OUT_OF_RANGE');
      await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ price: '50000001' }),
      ).expect(400);
      await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ photoUrls: [] }),
      ).expect(400);
      await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ photoUrls: ['http://example.com/khong-https.jpg'] }),
      ).expect(400);
    });

    it('tối đa 3 đề xuất đang mở; khách từ chối 1 cái thì tạo tiếp được', async () => {
      const c = await toInCare();
      const first = await propose(c);
      await propose(c);
      await propose(c);
      const fourth = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody(),
      ).expect(409);
      expect(fourth.body.message).toBe('ADDON_LIMIT_REACHED');

      await respond(c, first.id, 'REJECT').expect(200);
      await propose(c);
    });
  });

  describe('đề xuất từ lúc khám cây (chốt 01/12/2026)', () => {
    // Thông báo của KHÁCH theo loại, cũ trước.
    const customerNotices = (c: Ctx, type: string) =>
      sql(
        `SELECT body, metadata FROM notifications
          WHERE account_id = $1 AND type = $2 ORDER BY created_at`,
        [c.customer.accountId, type],
      );

    const addonRow = async (id: string) =>
      (
        await sql(
          `SELECT status, expired_reason, customer_fee FROM addon_proposals WHERE id = $1`,
          [id],
        )
      )[0];

    const disbursementsOf = (orderId: string) =>
      sql(
        `SELECT type, amount FROM disbursements WHERE service_order_id = $1 ORDER BY type`,
        [orderId],
      );

    const orderStatus = async (orderId: string) =>
      (
        await sql(`SELECT status FROM service_orders WHERE id = $1`, [orderId])
      )[0].status as string;

    it('đang khám: cả đơn / cây đã khám → 201 (chưa đồng ý được); cây chưa khám → 400 PLANT_NOT_ASSESSED; cây bị từ chối → 400 PLANT_NOT_IN_ORDER', async () => {
      // 3 cây: cây 1 từ chối, cây 2 nhận, cây 3 chưa khám.
      const c = await toHandover({
        plantCount: 3,
        decisions: ['REJECT', 'ACCEPT'],
      });
      const [rejectedPlant, keptPlant, unassessedPlant] = c.order.plantIds;

      const whole = await propose(c);
      expect(whole.status).toBe('PENDING');
      expect(whole.plant).toBeNull();
      expect(whole.canRespond).toBe(false);
      const onKept = await propose(c, { plantId: keptPlant });
      expect(onKept.plant).toEqual({ id: keptPlant, name: 'Lan 2' });

      const unassessed = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ plantId: unassessedPlant }),
      ).expect(400);
      expect(unassessed.body.message).toBe('PLANT_NOT_ASSESSED');
      const rejected = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody({ plantId: rejectedPlant }),
      ).expect(400);
      expect(rejected.body.message).toBe('PLANT_NOT_IN_ORDER');

      // Khám xong cây 3 thì đề xuất cho nó được.
      await assess(c, unassessedPlant);
      await propose(c, { plantId: unassessedPlant });

      const notices = await customerNotices(c, 'ADDON_PROPOSED');
      expect(notices).toHaveLength(3);
      for (const notice of notices) {
        expect(notice.body).toContain(
          'Anh/chị trả lời được khi đơn bắt đầu chăm sóc.',
        );
        expect(notice.body).not.toContain('48 giờ');
      }
    });

    it('đang khám vẫn tối đa 3 đề xuất mở; vườn chốt biên bản rồi thì không đề xuất được nữa (409)', async () => {
      const c = await toHandover({ decisions: ['ACCEPT', 'ACCEPT'] });
      const first = await propose(c);
      await propose(c);
      await propose(c);
      const fourth = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody(),
      ).expect(409);
      expect(fourth.body.message).toBe('ADDON_LIMIT_REACHED');

      // Khách từ chối sớm được → còn 2 mở.
      await respond(c, first.id, 'REJECT').expect(200);
      await completeHandover(c);
      const locked = await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody(),
      ).expect(409);
      expect(locked.body.message).toBe('INVALID_STATE_TRANSITION');
    });

    it('trước IN_CARE: khách đồng ý → 409 ADDON_ORDER_NOT_IN_CARE (vẫn PENDING, chưa chốt phí); từ chối → 200 REJECTED; không lấy được QR', async () => {
      const c = await toHandover({ decisions: ['ACCEPT', 'ACCEPT'] });
      const toAccept = await propose(c);
      const toReject = await propose(c, { title: 'Trị nấm' });

      const early = await respond(c, toAccept.id, 'ACCEPT').expect(409);
      expect(early.body.message).toBe('ADDON_ORDER_NOT_IN_CARE');
      expect(await addonRow(toAccept.id)).toEqual({
        status: 'PENDING',
        expired_reason: null,
        customer_fee: '0',
      });
      const noQr = await post(
        `${c.order.orderId}/addons/${toAccept.id}/payment/qr`,
        c.customer.auth,
      ).expect(409);
      expect(noQr.body.message).toBe('ADDON_INVALID_STATE');

      const rejected = await respond(c, toReject.id, 'REJECT').expect(200);
      expect(rejected.body.status).toBe('REJECTED');
      expect(rejected.body.canRespond).toBe(false);

      // Sau khi vườn chốt biên bản (khách đang xem biên bản) vẫn chưa đồng ý được.
      await completeHandover(c);
      const stillEarly = await respond(c, toAccept.id, 'ACCEPT').expect(409);
      expect(stillEarly.body.message).toBe('ADDON_ORDER_NOT_IN_CARE');
      const list = await listAddons(c.order.orderId, c.customer.auth);
      expect(list.map((item) => [item.status, item.canRespond]).sort()).toEqual(
        [
          ['PENDING', false],
          ['REJECTED', false],
        ],
      );
    });

    it('tạo quá 48 giờ mà đơn chưa IN_CARE → không hết hạn; vào IN_CARE → hạn = lúc đó + 48 giờ, khách được báo, đồng ý như cũ (6%, 24 giờ, QR)', async () => {
      const c = await toHandover({ decisions: ['ACCEPT', 'ACCEPT'] });
      const addon = await propose(c, { plantId: c.order.plantIds[0] });
      // Giả lập đề xuất đã tạo hơn 48 giờ (đơn kẹt ở bước nhận cây lâu).
      await sql(
        `UPDATE addon_proposals SET respond_due_at = now() - interval '1 minute' WHERE id = $1`,
        [addon.id],
      );
      const [listed] = await listAddons(c.order.orderId, c.customer.auth);
      expect(listed.status).toBe('PENDING');
      expect(listed.canRespond).toBe(false);
      const early = await respond(c, addon.id, 'ACCEPT').expect(409);
      expect(early.body.message).toBe('ADDON_ORDER_NOT_IN_CARE');
      await completeHandover(c);
      expect((await addonRow(addon.id)).status).toBe('PENDING');

      await confirmAndPayDeposit(c);
      expect(await orderStatus(c.order.orderId)).toBe('IN_CARE');
      const [window] = await sql(
        `SELECT EXTRACT(EPOCH FROM (a.respond_due_at - o.care_started_at))::int AS seconds
           FROM addon_proposals a JOIN service_orders o ON o.id = a.service_order_id
          WHERE a.id = $1`,
        [addon.id],
      );
      expect(window.seconds).toBe(48 * 3600);
      const [inCare] = await listAddons(c.order.orderId, c.customer.auth);
      expect(inCare.status).toBe('PENDING');
      expect(inCare.canRespond).toBe(true);

      const [notice] = await customerNotices(c, 'SECURITY_DEPOSIT_PAID');
      expect(notice.body).toContain(
        'Có 1 dịch vụ thêm đang chờ anh/chị trả lời.',
      );
      expect(notice.metadata.pendingAddonCount).toBe(1);

      const before = Date.now();
      const accepted = await respond(c, addon.id, 'ACCEPT').expect(200);
      expect(accepted.body.status).toBe('ACCEPTED');
      expect(accepted.body.customerFee).toBe('6000');
      expect(accepted.body.canRespond).toBe(false);
      const payHours =
        (new Date(accepted.body.paymentDueAt).getTime() - before) / 3_600_000;
      expect(payHours).toBeGreaterThan(23.9);
      expect(payHours).toBeLessThan(24.1);
      const qr = await post(
        `${c.order.orderId}/addons/${addon.id}/payment/qr`,
        c.customer.auth,
      ).expect(200);
      expect(qr.body.amount).toBe('106000');
      expect(qr.body.transferContent).toBe(addon.addonCode);
    });

    it('đơn không có đề xuất: thông báo bắt đầu chăm không thêm câu, pendingAddonCount = 0', async () => {
      const c = await toInCare();
      const [notice] = await customerNotices(c, 'SECURITY_DEPOSIT_PAID');
      expect(notice.body).not.toContain('dịch vụ thêm');
      expect(notice.metadata.pendingAddonCount).toBe(0);
    });

    it('vườn chốt biên bản với cây bị từ chối → đề xuất của cây đó EXPIRED / PLANT_REJECTED; cây khác và cả đơn vẫn PENDING', async () => {
      const c = await toHandover({ decisions: ['ACCEPT', 'ACCEPT'] });
      const [firstPlant, secondPlant] = c.order.plantIds;
      const onFirst = await propose(c, { plantId: firstPlant });
      const onSecond = await propose(c, {
        plantId: secondPlant,
        title: 'Trị nấm',
      });
      const whole = await propose(c, { title: 'Bón phân' });
      // Khám lại cây 1 → từ chối (quyết định cuối mới tính).
      await assess(c, firstPlant, 'REJECT');
      await completeHandover(c);

      expect(await addonRow(onFirst.id)).toMatchObject({
        status: 'EXPIRED',
        expired_reason: 'PLANT_REJECTED',
      });
      expect((await addonRow(onSecond.id)).status).toBe('PENDING');
      expect((await addonRow(whole.id)).status).toBe('PENDING');

      await confirmAndPayDeposit(c);
      const [notice] = await customerNotices(c, 'SECURITY_DEPOSIT_PAID');
      expect(notice.metadata.pendingAddonCount).toBe(2);
      expect(notice.body).toContain('Có 2 dịch vụ thêm');
    });

    describe('đơn bị huỷ trước IN_CARE → đề xuất EXPIRED / ORDER_CANCELLED, tiền hoàn không đổi', () => {
      // Đơn đã chốt biên bản, có 1 đề xuất cả đơn + 1 đề xuất bị khách từ chối (giữ REJECTED).
      const withProposals = async () => {
        const c = await toHandover({ decisions: ['ACCEPT', 'ACCEPT'] });
        const open = await propose(c);
        const rejected = await propose(c, { title: 'Trị nấm' });
        await respond(c, rejected.id, 'REJECT').expect(200);
        await completeHandover(c);
        return { c, open, rejected };
      };

      const expectClosed = async (
        c: Ctx,
        openId: string,
        rejectedId: string,
      ) => {
        expect(await orderStatus(c.order.orderId)).toBe('CANCELLED');
        expect(await addonRow(openId)).toMatchObject({
          status: 'EXPIRED',
          expired_reason: 'ORDER_CANCELLED',
        });
        expect((await addonRow(rejectedId)).status).toBe('REJECTED');
        expect(await balanceOf(c.order.orderId)).toBe('0');
        // Đề xuất đã đóng không trả lời được nữa.
        const late = await respond(c, openId, 'REJECT').expect(409);
        expect(late.body.message).toBe('ADDON_EXPIRED');
      };

      it('khách không giao cây → như cũ: khách 424.000, vườn giữ phí lấy cây 60.000', async () => {
        const { c, open, rejected } = await withProposals();
        const res = await post(
          `${c.order.orderId}/handover/decline`,
          c.customer.auth,
          { reason: 'Đổi ý không gửi nữa' },
        ).expect(200);
        expect(res.body.refundAmount).toBe('424000');
        await expectClosed(c, open.id, rejected.id);
        expect(await disbursementsOf(c.order.orderId)).toEqual([
          { type: 'PAYOUT', amount: '60000' },
          { type: 'REFUND', amount: '424000' },
        ]);
      });

      it('quá 2 giờ khách không trả lời biên bản (bộ quét) → như cũ: khách 424.000, vườn 60.000', async () => {
        const { c, open, rejected } = await withProposals();
        await sql(
          `UPDATE handovers SET customer_confirm_due_at = now() - interval '1 minute'
            WHERE service_order_id = $1 AND handover_type = 'IN' AND status = 'AWAITING_CUSTOMER'`,
          [c.order.orderId],
        );
        expect(await deadlines.cancelUnconfirmedHandovers()).toBe(1);
        await expectClosed(c, open.id, rejected.id);
        expect(await disbursementsOf(c.order.orderId)).toEqual([
          { type: 'PAYOUT', amount: '60000' },
          { type: 'REFUND', amount: '424000' },
        ]);
      });

      it('vườn không nộp tiền bảo đảm (tự bấm huỷ) → như cũ: khách nhận lại đủ 484.000', async () => {
        const { c, open, rejected } = await withProposals();
        await post(
          `${c.order.orderId}/handover/confirm`,
          c.customer.auth,
        ).expect(200);
        await post(`${c.order.orderId}/handover/cancel`, c.provider.auth, {
          reason: 'Không đủ tiền bảo đảm',
        }).expect(200);
        await expectClosed(c, open.id, rejected.id);
        expect(await disbursementsOf(c.order.orderId)).toEqual([
          { type: 'REFUND', amount: '484000' },
        ]);
      });

      it('vườn không nộp tiền bảo đảm quá 2 giờ (bộ quét) → như cũ: khách nhận lại đủ 484.000', async () => {
        const { c, open, rejected } = await withProposals();
        await post(
          `${c.order.orderId}/handover/confirm`,
          c.customer.auth,
        ).expect(200);
        await sql(
          `UPDATE security_deposits SET due_at = now() - interval '1 minute' WHERE service_order_id = $1`,
          [c.order.orderId],
        );
        expect(await deadlines.expireUnpaidDeposits()).toBe(1);
        await expectClosed(c, open.id, rejected.id);
        expect(await disbursementsOf(c.order.orderId)).toEqual([
          { type: 'REFUND', amount: '484000' },
        ]);
      });
    });
  });

  describe('khách trả lời', () => {
    it('đồng ý → ACCEPTED, chốt phí 6%, hạn trả tiền 24 giờ', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      const before = Date.now();
      const res = await respond(c, addon.id, 'ACCEPT').expect(200);

      expect(res.body.status).toBe('ACCEPTED');
      expect(res.body.customerFee).toBe('6000');
      expect(res.body.amountDue).toBe('106000');
      const dueInHours =
        (new Date(res.body.paymentDueAt).getTime() - before) / 3_600_000;
      expect(dueInHours).toBeGreaterThan(23.9);
      expect(dueInHours).toBeLessThan(24.1);
      const [row] = await sql(
        `SELECT customer_fee FROM addon_proposals WHERE id = $1`,
        [addon.id],
      );
      expect(row.customer_fee).toBe('6000');
    });

    it('từ chối → REJECTED kèm ghi chú, vẫn nằm trong danh sách; trả lời lại → 409 ADDON_INVALID_STATE', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      const rejected = await post(
        `${c.order.orderId}/addons/${addon.id}/respond`,
        c.customer.auth,
        { decision: 'REJECT', note: 'Tôi tự thay sau' },
      ).expect(200);
      expect(rejected.body.status).toBe('REJECTED');
      expect(rejected.body.customerNote).toBe('Tôi tự thay sau');

      const again = await respond(c, addon.id, 'ACCEPT').expect(409);
      expect(again.body.message).toBe('ADDON_INVALID_STATE');

      // Bằng chứng vườn đã cảnh báo: đề xuất bị từ chối không biến mất.
      const list = await listAddons(c.order.orderId, c.provider.auth);
      expect(list.map((item) => item.status)).toEqual(['REJECTED']);
      expect(
        (await detail(c.order.orderId, c.customer.auth)).openAddonCount,
      ).toBe(0);
    });

    it('quá 48 giờ → 409 ADDON_EXPIRED, đề xuất thành EXPIRED / NO_RESPONSE (không ai đồng ý thay khách)', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await sql(
        `UPDATE addon_proposals SET respond_due_at = now() - interval '1 minute' WHERE id = $1`,
        [addon.id],
      );
      // Chi tiết đơn không còn tính đề xuất quá hạn là "đang mở", dù DB chưa kịp ghi EXPIRED.
      expect(
        (await detail(c.order.orderId, c.customer.auth)).openAddonCount,
      ).toBe(0);

      const late = await respond(c, addon.id, 'ACCEPT').expect(409);
      expect(late.body.message).toBe('ADDON_EXPIRED');
      const [row] = await sql(
        `SELECT status, expired_reason FROM addon_proposals WHERE id = $1`,
        [addon.id],
      );
      expect(row).toEqual({ status: 'EXPIRED', expired_reason: 'NO_RESPONSE' });
    });

    it('xem danh sách cũng tự đóng đề xuất quá hạn', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await sql(
        `UPDATE addon_proposals SET respond_due_at = now() - interval '1 minute' WHERE id = $1`,
        [addon.id],
      );
      const [item] = await listAddons(c.order.orderId, c.customer.auth);
      expect(item.status).toBe('EXPIRED');
      expect(item.expiredReason).toBe('NO_RESPONSE');
    });

    it('sai người: vườn trả lời → 403; khách báo xong → 403; khách khác → 404; mã add-on lạ → 404', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await respond(c, addon.id, 'ACCEPT', c.provider.auth).expect(403);
      await complete(c, addon.id, c.customer.auth).expect(403);

      const stranger = await seed.customer();
      const notMine = await respond(
        c,
        addon.id,
        'ACCEPT',
        stranger.auth,
      ).expect(404);
      expect(notMine.body.message).toBe('ORDER_NOT_FOUND');
      await request(http)
        .get(`${API}/orders/${c.order.orderId}/addons`)
        .set(stranger.auth)
        .expect(404);

      const unknown = await respond(
        c,
        '3f2c1d7e-5b0a-4c7e-9d2f-1a2b3c4d5e6f',
        'ACCEPT',
      ).expect(404);
      expect(unknown.body.message).toBe('ADDON_NOT_FOUND');
    });
  });

  describe('khách trả tiền add-on', () => {
    const qr = (c: Ctx, addonId: string) =>
      post(`${c.order.orderId}/addons/${addonId}/payment/qr`, c.customer.auth);

    it('QR: chưa đồng ý → 409; đã đồng ý → số tiền 106.000, nội dung CK là mã add-on', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      const early = await qr(c, addon.id).expect(409);
      expect(early.body.message).toBe('ADDON_INVALID_STATE');

      await respond(c, addon.id, 'ACCEPT').expect(200);
      const res = await qr(c, addon.id).expect(200);
      expect(res.body.amount).toBe('106000');
      expect(res.body.transferContent).toBe(addon.addonCode);
      expect(res.body.qrImageUrl).toContain(`addInfo=${addon.addonCode}`);
      expect(res.body.qrImageUrl).toContain('amount=106000');
      expect(Object.keys(res.body).sort()).toEqual(
        [
          'amount',
          'bankAccountName',
          'bankAccountNumber',
          'bankBin',
          'qrImageUrl',
          'transferContent',
        ].sort(),
      );
    });

    it('tiền về đủ → đề xuất PAID, sổ +106.000, sinh dòng hoá đơn ADD_ON, đơn vẫn IN_CARE', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await respond(c, addon.id, 'ACCEPT').expect(200);
      const res = await seed.webhook(addon.addonCode, '106000').expect(200);
      expect(res.body).toMatchObject({
        success: true,
        addonCode: addon.addonCode,
        status: 'PAID',
      });

      const [item] = await listAddons(c.order.orderId, c.customer.auth);
      expect(item.status).toBe('PAID');
      expect(item.paidAt).not.toBeNull();
      expect(await balanceOf(c.order.orderId)).toBe('590000');
      const components = await sql(
        `SELECT component_type, amount, customer_fee, status, addon_id FROM payment_components
          WHERE service_order_id = $1 AND component_type = 'ADD_ON'`,
        [c.order.orderId],
      );
      expect(components).toEqual([
        {
          component_type: 'ADD_ON',
          amount: '100000',
          customer_fee: '6000',
          status: 'PAID',
          addon_id: addon.id,
        },
      ]);
      const order = await detail(c.order.orderId, c.customer.auth);
      expect(order.status).toBe('IN_CARE');
      expect(order.settlement).toMatchObject({
        packageAmount: '400000',
        addonAmount: '100000',
        customerFee: '30000',
        pickupFee: '60000',
        customerTotal: '590000',
      });
      // QR không phát lại cho add-on đã trả.
      const again = await qr(c, addon.id).expect(409);
      expect(again.body.message).toBe('ADDON_INVALID_STATE');
    });

    it('chuyển thiếu → đề xuất đứng yên, tiền vẫn có dấu vết PENDING; SePay gửi lại cùng giao dịch → không ghi 2 lần', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await respond(c, addon.id, 'ACCEPT').expect(200);

      const short = await seed.webhook(addon.addonCode, '100000').expect(200);
      expect(short.body.ignored).toBe('INSUFFICIENT_AMOUNT');
      expect(await balanceOf(c.order.orderId)).toBe('484000');
      const pending = await sql(
        `SELECT amount, status FROM transactions
          WHERE service_order_id = $1 AND status = 'PENDING'`,
        [c.order.orderId],
      );
      expect(pending).toEqual([{ amount: '100000', status: 'PENDING' }]);
      expect(
        (await listAddons(c.order.orderId, c.customer.auth))[0].status,
      ).toBe('ACCEPTED');

      const txnId = Date.now() + 500_000;
      await seed.webhook(addon.addonCode, '106000', txnId).expect(200);
      const dup = await seed
        .webhook(addon.addonCode, '106000', txnId)
        .expect(200);
      expect(dup.body.duplicated).toBe(true);
      expect(await balanceOf(c.order.orderId)).toBe('590000');
    });

    it('tiền về sau hạn 24 giờ → đề xuất EXPIRED / NOT_PAID, sổ không đổi, tiền ghi PENDING chờ admin hoàn', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await respond(c, addon.id, 'ACCEPT').expect(200);
      await sql(
        `UPDATE addon_proposals SET payment_due_at = now() - interval '1 minute' WHERE id = $1`,
        [addon.id],
      );

      const late = await seed.webhook(addon.addonCode, '106000').expect(200);
      expect(late.body.ignored).toBe('ADDON_NOT_PAYABLE');
      const [row] = await sql(
        `SELECT status, expired_reason FROM addon_proposals WHERE id = $1`,
        [addon.id],
      );
      expect(row).toEqual({ status: 'EXPIRED', expired_reason: 'NOT_PAID' });
      expect(await balanceOf(c.order.orderId)).toBe('484000');
      const pending = await sql(
        `SELECT amount FROM transactions WHERE service_order_id = $1 AND status = 'PENDING'`,
        [c.order.orderId],
      );
      expect(pending).toEqual([{ amount: '106000' }]);

      const noQr = await qr(c, addon.id).expect(409);
      expect(noQr.body.message).toBe('ADDON_EXPIRED');
    });

    it('chuyển tiền cho đề xuất chưa được đồng ý, hoặc mã add-on không tồn tại → không ghi sổ', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      const notAccepted = await seed
        .webhook(addon.addonCode, '106000')
        .expect(200);
      expect(notAccepted.body.ignored).toBe('ADDON_NOT_PAYABLE');

      const unknown = await seed.webhook('ADDON00000000', '106000').expect(200);
      expect(unknown.body.ignored).toBe('ADDON_NOT_MATCHED');
      expect(await balanceOf(c.order.orderId)).toBe('484000');
    });
  });

  describe('hai bên ghi cùng một đề xuất sát hạn', () => {
    /**
     * Dựng đúng khe hở: một giao dịch đã đổi trạng thái nhưng CHƯA lưu xong, người mở màn add-on vẫn đọc thấy
     * trạng thái cũ đã quá hạn. Chờ tới khi câu ghi "hết hạn" thật sự bị chặn ở khoá dòng rồi mới lưu —
     * không dựa vào canh giờ nên lần nào chạy cũng ra cùng kết quả.
     */
    const whileCommitting = async <T>(
      change: string,
      addonId: string,
      reader: () => Promise<T>,
    ): Promise<T> => {
      const runner = ctx.dataSource.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        await runner.query(
          `UPDATE addon_proposals SET ${change} WHERE id = $1`,
          [addonId],
        );
        const pending = reader();
        let blocked = false;
        for (let i = 0; i < 1000 && !blocked; i++) {
          const [row] = await sql(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          blocked = row.n > 0;
          if (!blocked) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }
        await runner.commitTransaction();
        const result = await pending;
        expect(blocked).toBe(true);
        return result;
      } finally {
        if (runner.isTransactionActive) {
          await runner.rollbackTransaction();
        }
        await runner.release();
      }
    };

    const PAID_NOW = `status = 'PAID', paid_at = now()`;

    const statusOf = async (addonId: string) =>
      (
        await sql(
          `SELECT status, expired_reason, expired_at FROM addon_proposals WHERE id = $1`,
          [addonId],
        )
      )[0];

    // Khách đã đồng ý, hạn trả tiền 24 giờ vừa trôi qua.
    const acceptedOverdue = async (c: Ctx) => {
      const addon = await propose(c);
      await respond(c, addon.id, 'ACCEPT').expect(200);
      await sql(
        `UPDATE addon_proposals SET payment_due_at = now() - interval '1 second' WHERE id = $1`,
        [addon.id],
      );
      return addon;
    };

    it('mốc 24 giờ: tiền đang ghi PAID mà có người mở danh sách → vẫn PAID, vườn chưa làm xong thì chưa trả cây được', async () => {
      const c = await toInCare();
      const addon = await acceptedOverdue(c);
      const [item] = await whileCommitting(PAID_NOW, addon.id, () =>
        listAddons(c.order.orderId, c.customer.auth),
      );
      expect(item).toMatchObject({ status: 'PAID', expiredReason: null });
      expect(await statusOf(addon.id)).toEqual({
        status: 'PAID',
        expired_reason: null,
        expired_at: null,
      });

      await makeCareDue(c.order.orderId);
      const start = await post(
        `${c.order.orderId}/return/start`,
        c.provider.auth,
      ).expect(409);
      expect(start.body.message).toBe('ADDON_OPEN');
    });

    it('mốc 24 giờ: tiền đang ghi PAID mà khách bấm lấy QR → 409 ADDON_INVALID_STATE, vẫn PAID', async () => {
      const c = await toInCare();
      const addon = await acceptedOverdue(c);
      const res = await whileCommitting(PAID_NOW, addon.id, async () =>
        post(
          `${c.order.orderId}/addons/${addon.id}/payment/qr`,
          c.customer.auth,
        ),
      );
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('ADDON_INVALID_STATE');
      expect((await statusOf(addon.id)).status).toBe('PAID');
    });

    it('mốc 48 giờ: khách đang ghi đồng ý mà vườn mở danh sách → vẫn ACCEPTED', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await sql(
        `UPDATE addon_proposals SET respond_due_at = now() - interval '1 second' WHERE id = $1`,
        [addon.id],
      );
      const [item] = await whileCommitting(
        `status = 'ACCEPTED', customer_fee = 6000, payment_due_at = now() + interval '24 hours'`,
        addon.id,
        () => listAddons(c.order.orderId, c.provider.auth),
      );
      expect(item).toMatchObject({ status: 'ACCEPTED', expiredReason: null });
      expect((await statusOf(addon.id)).status).toBe('ACCEPTED');
    });
  });

  describe('vườn báo xong và trả cây', () => {
    it('chưa trả tiền mà báo xong → 409; đã trả → DONE kèm ảnh; báo lần 2 → 409', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await respond(c, addon.id, 'ACCEPT').expect(200);
      const early = await complete(c, addon.id).expect(409);
      expect(early.body.message).toBe('ADDON_INVALID_STATE');

      await seed.webhook(addon.addonCode, '106000').expect(200);
      const done = await complete(c, addon.id).expect(200);
      expect(done.body.status).toBe('DONE');
      expect(done.body.donePhotoUrls).toEqual([
        'https://example.com/da-thay.jpg',
      ]);
      expect(done.body.doneNote).toBe('Đã thay dớn');
      expect(done.body.doneAt).not.toBeNull();

      const again = await complete(c, addon.id).expect(409);
      expect(again.body.message).toBe('ADDON_INVALID_STATE');
    });

    it('báo cáo add-on: thiếu mô tả hoặc mô tả quá ngắn → 400; add-on cho cả đơn mà gửi tình trạng cây → 400', async () => {
      const c = await toInCare();
      const addon = await paidAddon(c);

      await complete(c, addon.id, undefined, {
        photoUrls: DONE_BODY.photoUrls,
      }).expect(400);
      await complete(c, addon.id, undefined, {
        ...DONE_BODY,
        note: 'Xong',
      }).expect(400);
      await complete(c, addon.id, undefined, {
        ...DONE_BODY,
        plantHealthAfter: 'TUYET_VOI',
      }).expect(400);
      const notAllowed = await complete(c, addon.id, undefined, {
        ...DONE_BODY,
        plantHealthAfter: 'GOOD',
      }).expect(400);
      expect(notAllowed.body.message).toBe('ADDON_PLANT_HEALTH_NOT_ALLOWED');

      // Các lần hỏng không đổi gì: đề xuất vẫn PAID, báo đúng thì xong, tình trạng cây để trống.
      const done = await complete(c, addon.id).expect(200);
      expect(done.body.status).toBe('DONE');
      expect(done.body.donePlantHealth).toBeNull();
    });

    it('báo cáo add-on gắn một cây: thiếu tình trạng cây → 400; đủ → DONE, khách xem thấy trọn báo cáo', async () => {
      const c = await toInCare();
      const plantId = c.order.plantIds[0];

      // Chưa trả tiền thì vẫn báo lỗi trạng thái trước, chưa xét tới tình trạng cây.
      const unpaid = await propose(c, { plantId });
      await respond(c, unpaid.id, 'ACCEPT').expect(200);
      const early = await complete(c, unpaid.id).expect(409);
      expect(early.body.message).toBe('ADDON_INVALID_STATE');

      const addon = await paidAddon(c, { plantId });
      const missing = await complete(c, addon.id).expect(400);
      expect(missing.body.message).toBe('ADDON_PLANT_HEALTH_REQUIRED');

      const done = await complete(c, addon.id, undefined, {
        ...DONE_BODY,
        plantHealthAfter: 'AVERAGE',
      }).expect(200);
      expect(done.body.status).toBe('DONE');
      expect(done.body.donePlantHealth).toBe('AVERAGE');

      const seen = (await listAddons(c.order.orderId, c.customer.auth)).find(
        (item) => item.id === addon.id,
      )!;
      expect(seen).toMatchObject({
        status: 'DONE',
        title: 'Thay giá thể',
        reason: 'Giá thể đã mục, rễ bắt đầu úng',
        photoUrls: ['https://example.com/re-ung.jpg'],
        donePhotoUrls: DONE_BODY.photoUrls,
        doneNote: DONE_BODY.note,
        donePlantHealth: 'AVERAGE',
        plant: { id: plantId },
      });
      expect(seen.doneAt).not.toBeNull();
    });

    it('còn add-on đã trả tiền mà chưa báo xong → trả cây bị chặn ADDON_OPEN, đơn vẫn IN_CARE; báo xong thì trả được', async () => {
      const c = await toInCare();
      const addon = await paidAddon(c);
      await makeCareDue(c.order.orderId);

      const blocked = await post(
        `${c.order.orderId}/return/start`,
        c.provider.auth,
      ).expect(409);
      expect(blocked.body.message).toBe('ADDON_OPEN');
      expect((await detail(c.order.orderId, c.provider.auth)).status).toBe(
        'IN_CARE',
      );

      await complete(c, addon.id).expect(200);
      await post(`${c.order.orderId}/return/start`, c.provider.auth).expect(
        200,
      );
    });

    it('khách đã đồng ý, còn hạn trả tiền → chưa được bắt đầu trả cây (409 ADDON_AWAITING_PAYMENT), không đóng gì', async () => {
      const c = await toInCare();
      const waiting = await propose(c);
      const accepted = await propose(c, { title: 'Trị nấm' });
      await respond(c, accepted.id, 'ACCEPT').expect(200);
      await makeCareDue(c.order.orderId);

      const res = await post(
        `${c.order.orderId}/return/start`,
        c.provider.auth,
      ).expect(409);
      expect(res.body.message).toBe('ADDON_AWAITING_PAYMENT');
      const rows = await sql(
        `SELECT status FROM addon_proposals WHERE id = ANY($1::uuid[]) ORDER BY title`,
        [[waiting.id, accepted.id]],
      );
      expect(rows).toEqual([{ status: 'PENDING' }, { status: 'ACCEPTED' }]);
      expect((await detail(c.order.orderId, c.provider.auth)).status).toBe(
        'IN_CARE',
      );
    });

    it('bắt đầu trả cây thì đề xuất chờ trả lời đóng (ORDER_RETURNING), đã quá hạn trả tiền đóng (NOT_PAID); tiền về sau đó không ghi sổ', async () => {
      const c = await toInCare();
      const waiting = await propose(c);
      const accepted = await propose(c, { title: 'Trị nấm' });
      await respond(c, accepted.id, 'ACCEPT').expect(200);
      await sql(
        `UPDATE addon_proposals SET payment_due_at = now() - interval '1 minute' WHERE id = $1`,
        [accepted.id],
      );
      await makeCareDue(c.order.orderId);
      await post(`${c.order.orderId}/return/start`, c.provider.auth).expect(
        200,
      );

      const rows = await sql(
        `SELECT status, expired_reason FROM addon_proposals WHERE id = ANY($1::uuid[]) ORDER BY title`,
        [[waiting.id, accepted.id]],
      );
      expect(rows).toEqual([
        { status: 'EXPIRED', expired_reason: 'ORDER_RETURNING' },
        { status: 'EXPIRED', expired_reason: 'NOT_PAID' },
      ]);
      const late = await seed.webhook(accepted.addonCode, '106000').expect(200);
      expect(late.body.ignored).toBe('ADDON_NOT_PAYABLE');
      expect(await balanceOf(c.order.orderId)).toBe('484000');

      // Đơn đã rời IN_CARE → không đề xuất thêm được.
      await post(
        `${c.order.orderId}/addons`,
        c.provider.auth,
        addonBody(),
      ).expect(409);
    });
  });

  describe('chia tiền khi đơn hoàn tất', () => {
    it('đơn mẫu + 1 add-on 100.000 đã làm: sổ 590.000 → phí nền tảng 90.000, vườn 500.000, sổ về 0', async () => {
      const c = await toInCare();
      const addon = await paidAddon(c);
      await complete(c, addon.id).expect(200);
      await returnAndComplete(c);

      expect(await ledgerOf(c.order.orderId)).toEqual([
        { entry_type: 'DEPOSIT', amount: '484000' },
        { entry_type: 'DEPOSIT', amount: '106000' },
        { entry_type: 'PLATFORM_FEE', amount: '-90000' },
        { entry_type: 'PAYOUT', amount: '-500000' },
      ]);
      expect(await balanceOf(c.order.orderId)).toBe('0');
      const disbursements = await sql(
        `SELECT type, amount, status FROM disbursements WHERE service_order_id = $1 ORDER BY type`,
        [c.order.orderId],
      );
      // Add-on không đổi tiền bảo đảm: vườn nhận lại đủ 800.000 (2 cây không khai giá × 400.000).
      expect(disbursements).toEqual([
        { type: 'PAYOUT', amount: '500000', status: 'PENDING' },
        { type: 'SECURITY_RETURN', amount: '800000', status: 'PENDING' },
      ]);
      const components = await sql(
        `SELECT component_type, provider_fee, status FROM payment_components
          WHERE service_order_id = $1 ORDER BY component_type`,
        [c.order.orderId],
      );
      expect(components).toEqual([
        { component_type: 'ADD_ON', provider_fee: '12000', status: 'RELEASED' },
        {
          component_type: 'PACKAGE_PRICE',
          provider_fee: '48000',
          status: 'RELEASED',
        },
        { component_type: 'PICKUP_FEE', provider_fee: '0', status: 'RELEASED' },
      ]);

      // Khách: thấy tổng đã trả gồm add-on, KHÔNG thấy phần của vườn.
      const customerView = (await detail(c.order.orderId, c.customer.auth))
        .settlement as Record<string, unknown>;
      expect(customerView).toEqual({
        packageAmount: '400000',
        customerFee: '30000',
        pickupFee: '60000',
        addonAmount: '100000',
        customerTotal: '590000',
        refundAmount: '0',
        compensationAmount: '0',
        declaredDeposit: '0',
        declaredDepositReturned: '0',
        declaredDepositForfeited: '0',
        overpayReturned: '0',
      });
      // Vườn: giá dịch vụ đã làm 500.000, bị trừ 12% = 60.000, nhận 500.000 (gồm phí lấy cây 60.000).
      const providerView = (await detail(c.order.orderId, c.provider.auth))
        .settlement as Record<string, any>;
      expect(providerView).toMatchObject({
        addonAmount: '100000',
        serviceAmount: '500000',
        providerFee: '60000',
        providerReceives: '500000',
      });
      expect(providerView.payout.status).toBe('PENDING');
    });

    it('2 add-on giá lẻ: phí cộng theo từng dòng nên sổ vẫn về đúng 0', async () => {
      const c = await toInCare();
      // 6% của 33.333 = 1.999,98 → 2.000; 6% của 1.008 = 60,48 → 60.
      const first = await paidAddon(c, { price: '33333' });
      const second = await paidAddon(c, { price: '1008', title: 'Bón phân' });
      await complete(c, first.id).expect(200);
      await complete(c, second.id).expect(200);
      await returnAndComplete(c);

      expect(await balanceOf(c.order.orderId)).toBe('0');
      const ledger = await ledgerOf(c.order.orderId);
      const total = (type: string) =>
        ledger
          .filter((entry) => entry.entry_type === type)
          .reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
      // Tiền vào = 484.000 + (33.333 + 2.000) + (1.008 + 60).
      expect(total('DEPOSIT')).toBe(520_401n);
      // Nền tảng: 72.000 + (2.000 + 4.000) + (60 + 121); vườn: 412.000 + 29.333 + 887.
      expect(total('PLATFORM_FEE')).toBe(-78_181n);
      expect(total('PAYOUT')).toBe(-442_220n);
    });

    it('đề xuất bị từ chối không ảnh hưởng tiền: đơn chia đúng như đơn không add-on', async () => {
      const c = await toInCare();
      const addon = await propose(c);
      await respond(c, addon.id, 'REJECT').expect(200);
      await returnAndComplete(c);

      expect(await ledgerOf(c.order.orderId)).toEqual([
        { entry_type: 'DEPOSIT', amount: '484000' },
        { entry_type: 'PLATFORM_FEE', amount: '-72000' },
        { entry_type: 'PAYOUT', amount: '-412000' },
      ]);
      const settlement = (await detail(c.order.orderId, c.customer.auth))
        .settlement as Record<string, unknown>;
      expect(settlement.addonAmount).toBe('0');
      expect(settlement.customerTotal).toBe('484000');
    });
  });
});
