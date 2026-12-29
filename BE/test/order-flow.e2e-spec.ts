import request from 'supertest';
import type { App } from 'supertest/types';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import {
  OrderSeed,
  type DraftOrder,
  type OrderActor,
  type OrderProvider,
} from './orders/order-seed';

const API = '/api/v1';

/**
 * Đặc tả hành vi luồng đơn HIỆN TẠI (DRAFT → IN_CARE) trên Postgres thật.
 * Viết trước khi gom việc đổi trạng thái về OrderStateService: refactor xong, file này phải pass
 * nguyên vẹn — chứng minh hành vi và response không đổi.
 */
describe('Order flow DRAFT → IN_CARE (e2e)', () => {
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

  const post = (
    path: string,
    auth: { Authorization: string },
    body: object = {},
  ) => request(http).post(`${API}/orders/${path}`).set(auth).send(body);

  const statusOf = async (orderId: string, auth: { Authorization: string }) => {
    const res = await request(http)
      .get(`${API}/orders/${orderId}`)
      .set(auth)
      .expect(200);
    return res.body.status as string;
  };

  const assessBody = (decision = 'ACCEPT') => ({
    checklist: { leaf: 'xanh', root: 'chắc' },
    decision,
    isHighRisk: decision === 'ACCEPT_HIGH_RISK',
    photos: [{ photoUrl: 'https://example.com/assess.jpg' }],
  });

  interface Ctx {
    customer: OrderActor;
    provider: OrderProvider;
    order: DraftOrder;
  }

  const setup = async (opts?: {
    plantCount?: number;
    withPhotos?: boolean;
  }): Promise<Ctx> => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider, opts);
    return { customer, provider, order };
  };

  // Các bước dựng sẵn — mỗi bước kiểm luôn status code + trạng thái trả về.
  const submit = (c: Ctx) =>
    post(`${c.order.orderId}/submit`, c.customer.auth).expect(200);
  const accept = (c: Ctx) =>
    post(`${c.order.orderId}/negotiation/respond`, c.provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
  const signBoth = async (c: Ctx) => {
    await post(`${c.order.orderId}/agreement/sign`, c.customer.auth).expect(200);
    return post(`${c.order.orderId}/agreement/sign`, c.provider.auth).expect(
      200,
    );
  };
  const pay = (c: Ctx) =>
    seed.webhook(c.order.orderCode, c.order.amountDue).expect(200);
  const toPaid = async (c: Ctx) => {
    await submit(c);
    await accept(c);
    await signBoth(c);
    await pay(c);
  };

  it('luồng chính: submit → ACCEPT → ký 2 bên → SePay → bàn giao → khách xác nhận → vườn nộp bảo đảm → IN_CARE', async () => {
    const c = await setup();
    const { orderId, plantIds } = c.order;

    const submitted = await submit(c);
    expect(submitted.body.status).toBe('PENDING_PROVIDER');

    const accepted = await accept(c);
    // 2 cây không khai giá → tiền bảo đảm dự kiến 2 × (2 × 200.000) = 800.000.
    expect(accepted.body).toMatchObject({
      status: 'AGREEMENT_PENDING',
      estimatedSecurityDeposit: '800000',
    });
    expect(accepted.body.agreementId).toEqual(expect.any(String));

    const first = await post(
      `${orderId}/agreement/sign`,
      c.customer.auth,
    ).expect(200);
    expect(first.body).toMatchObject({
      signed: ['CUSTOMER'],
      waitingFor: ['PROVIDER'],
    });
    const second = await post(
      `${orderId}/agreement/sign`,
      c.provider.auth,
    ).expect(200);
    expect(second.body).toEqual({
      status: 'AWAITING_PAYMENT',
      amountDue: c.order.amountDue,
      customerFee: c.order.customerFee,
      declaredDeposit: '0',
    });

    const paid = await pay(c);
    expect(paid.body).toMatchObject({ success: true, status: 'PAID' });
    expect(await statusOf(orderId, c.customer.auth)).toBe('PAID');
    const ledger = (await ctx.dataSource.query(
      'SELECT entry_type, amount FROM escrow_ledger WHERE service_order_id = $1',
      [orderId],
    )) as { entry_type: string; amount: string }[];
    expect(ledger).toEqual([
      { entry_type: 'DEPOSIT', amount: c.order.amountDue },
    ]);

    const started = await post(
      `${orderId}/handover/start`,
      c.provider.auth,
    ).expect(201);
    expect(started.body.status).toBe('HANDOVER_IN_PROGRESS');

    for (const plantId of plantIds) {
      await post(
        `${orderId}/handover/plants/${plantId}/assess`,
        c.provider.auth,
        assessBody(),
      ).expect(201);
    }
    const completed = await post(
      `${orderId}/handover/complete`,
      c.provider.auth,
    ).expect(200);
    expect(completed.body.finalTotal).toBe('400000');
    // 2 cây không khai giá → mức đền mỗi cây 2 × 200.000, tiền bảo đảm 800.000.
    expect(completed.body.securityDepositAmount).toBe('800000');
    expect(await statusOf(orderId, c.provider.auth)).toBe(
      'HANDOVER_AWAITING_CONFIRM',
    );

    const confirmed = await post(
      `${orderId}/handover/confirm`,
      c.customer.auth,
    ).expect(200);
    // Khách đồng ý: đơn CHƯA sang IN_CARE, phiên nhận cây chờ vườn nộp tiền bảo đảm trong 2 giờ.
    expect(confirmed.body).toMatchObject({
      status: 'HANDOVER_AWAITING_CONFIRM',
      handoverStatus: 'AWAITING_DEPOSIT',
      finalTotal: '400000',
      securityDepositAmount: '800000',
    });
    expect(confirmed.body.depositDueAt).toEqual(expect.any(String));
    expect(await statusOf(orderId, c.customer.auth)).toBe(
      'HANDOVER_AWAITING_CONFIRM',
    );
    // Tiền bảo đảm về đủ → IN_CARE, ngày chăm tính từ lúc này.
    await seed.paySecurityDeposit(orderId);
    expect(await statusOf(orderId, c.customer.auth)).toBe('IN_CARE');
    const [order] = (await ctx.dataSource.query(
      'SELECT care_started_at, care_due_at FROM service_orders WHERE id = $1',
      [orderId],
    )) as {
      care_started_at: Date;
      care_due_at: Date;
    }[];
    const days =
      (order.care_due_at.getTime() - order.care_started_at.getTime()) /
      86_400_000;
    expect(days).toBe(30);
  });

  it('chi tiết đơn trả đúng tên gói đã đặt cho cả khách và vườn', async () => {
    const c = await setup();
    await submit(c);
    for (const auth of [c.customer.auth, c.provider.auth]) {
      const res = await request(http)
        .get(`${API}/orders/${c.order.orderId}`)
        .set(auth)
        .expect(200);
      expect(res.body.servicePackage).toEqual({
        id: c.provider.packageId,
        name: 'Gói thường',
      });
    }
  });

  it('vườn xoá gói khi đơn còn chạy → chi tiết đơn và danh sách vẫn hiện tên gói', async () => {
    const c = await setup();
    await submit(c);
    await request(http)
      .delete(`${API}/providers/me/packages/${c.provider.packageId}`)
      .set(c.provider.auth)
      .expect((res) => expect(res.status).toBeLessThan(300));

    const detail = await request(http)
      .get(`${API}/orders/${c.order.orderId}`)
      .set(c.customer.auth)
      .expect(200);
    expect(detail.body.servicePackage).toEqual({
      id: c.provider.packageId,
      name: 'Gói thường',
    });
    const list = await request(http)
      .get(`${API}/orders`)
      .set(c.customer.auth)
      .expect(200);
    expect(list.body.data[0]).toMatchObject({
      servicePackage: { id: c.provider.packageId, name: 'Gói thường' },
      servicePackageName: 'Gói thường',
    });
  });

  it('vườn REJECT → REJECTED, sau đó ACCEPT bị 409', async () => {
    const c = await setup();
    await submit(c);
    const rejected = await post(
      `${c.order.orderId}/negotiation/respond`,
      c.provider.auth,
      { response: 'REJECT' },
    ).expect(200);
    expect(rejected.body).toEqual({ status: 'REJECTED' });
    const again = await post(
      `${c.order.orderId}/negotiation/respond`,
      c.provider.auth,
      { response: 'ACCEPT' },
    ).expect(409);
    expect(again.body.message).toBe('INVALID_STATE_TRANSITION');
  });

  // Giá gói đã khoá (chốt 01/12/2026): Nhận đơn không kèm giá, giá công = giá gói × số cây.
  const priceOf = async (orderId: string) => {
    const [row] = (await ctx.dataSource.query(
      `SELECT status, provisional_total, base_price_snapshot, plant_count
         FROM service_orders WHERE id = $1`,
      [orderId],
    )) as Record<string, any>[];
    return row;
  };

  it('giá gói đã khoá: Nhận đơn kèm proposedTotal → 400, đơn vẫn PENDING_PROVIDER, giá không đổi', async () => {
    const c = await setup();
    await submit(c);
    const before = await priceOf(c.order.orderId);
    await post(`${c.order.orderId}/negotiation/respond`, c.provider.auth, {
      response: 'ACCEPT',
      proposedTotal: '300000',
    }).expect(400);
    const after = await priceOf(c.order.orderId);
    expect(after.status).toBe('PENDING_PROVIDER');
    expect(after.provisional_total).toBe(before.provisional_total);
  });

  it('nextAction ("Việc của bạn") theo từng bước, cả hai vai', async () => {
    const c = await setup();
    const id = c.order.orderId;
    const next = async (auth: { Authorization: string }) =>
      (await request(http).get(`${API}/orders/${id}`).set(auth).expect(200))
        .body.nextAction as Record<string, unknown> | null;

    expect(await next(c.customer.auth)).toMatchObject({
      actor: 'YOU',
      code: 'SUBMIT_ORDER',
      dueAt: null,
    });

    await submit(c);
    expect(await next(c.provider.auth)).toMatchObject({
      actor: 'YOU',
      code: 'RESPOND_ORDER',
      dueAt: expect.any(String),
      onTimeout: 'Quá hạn đơn tự hết hạn.',
    });
    expect(await next(c.customer.auth)).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_PROVIDER_RESPONSE',
    });

    await accept(c);
    await post(`${id}/agreement/sign`, c.customer.auth).expect(200);
    expect(await next(c.customer.auth)).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_OTHER_SIGNATURE',
      message: expect.stringMatching(/^Chờ nhà vườn ký hợp đồng trước /),
    });
    expect(await next(c.provider.auth)).toMatchObject({
      actor: 'YOU',
      code: 'SIGN_AGREEMENT',
    });

    await post(`${id}/agreement/sign`, c.provider.auth).expect(200);
    const pay = await next(c.customer.auth);
    expect(pay).toMatchObject({
      actor: 'YOU',
      code: 'PAY_ORDER',
      message: expect.stringMatching(
        /^Thanh toán đơn trước \d{2}:\d{2} \d{2}\/\d{2}\.$/,
      ),
      dueAt: expect.any(String),
    });
    expect(await next(c.provider.auth)).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_PAYMENT',
      dueAt: pay?.dueAt,
    });
  });

  it('giá gói đã khoá: Nhận đơn → AGREEMENT_PENDING, giá = giá gói × số cây, negotiations.proposed_total NULL', async () => {
    const c = await setup();
    await submit(c);
    const res = await accept(c);
    expect(res.body.status).toBe('AGREEMENT_PENDING');
    const order = await priceOf(c.order.orderId);
    expect(order.status).toBe('AGREEMENT_PENDING');
    expect(BigInt(order.provisional_total)).toBe(
      BigInt(order.base_price_snapshot) * BigInt(order.plant_count),
    );
    // Đơn mẫu 2 cây × 200.000.
    expect(order.provisional_total).toBe('400000');
    const [negotiation] = (await ctx.dataSource.query(
      `SELECT provider_response, proposed_total FROM negotiations
        WHERE service_order_id = $1`,
      [c.order.orderId],
    )) as Record<string, any>[];
    expect(negotiation.provider_response).toBe('ACCEPT');
    expect(negotiation.proposed_total).toBeNull();
  });

  it('cây thiếu ảnh → 400 MISSING_INITIAL_PHOTO, đơn vẫn DRAFT', async () => {
    const c = await setup({ withPhotos: false });
    const res = await post(`${c.order.orderId}/submit`, c.customer.auth).expect(
      400,
    );
    expect(res.body.message).toBe('MISSING_INITIAL_PHOTO');
    expect(await statusOf(c.order.orderId, c.customer.auth)).toBe('DRAFT');
  });

  it('submit 2 lần cùng lúc → đúng 1 request thắng, còn lại 409', async () => {
    const c = await setup();
    const results = await Promise.all([
      post(`${c.order.orderId}/submit`, c.customer.auth),
      post(`${c.order.orderId}/submit`, c.customer.auth),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const [{ count }] = (await ctx.dataSource.query(
      'SELECT COUNT(*)::int AS count FROM negotiations WHERE service_order_id = $1',
      [c.order.orderId],
    )) as { count: number }[];
    expect(count).toBe(1);
  });

  it('2 bên ký cùng lúc → đơn AWAITING_PAYMENT đúng 1 lần, không sinh trùng khoản phải trả', async () => {
    const c = await setup();
    await submit(c);
    await accept(c);
    const results = await Promise.all([
      post(`${c.order.orderId}/agreement/sign`, c.customer.auth),
      post(`${c.order.orderId}/agreement/sign`, c.provider.auth),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await statusOf(c.order.orderId, c.customer.auth)).toBe(
      'AWAITING_PAYMENT',
    );
    const [{ count }] = (await ctx.dataSource.query(
      'SELECT COUNT(*)::int AS count FROM payment_components WHERE service_order_id = $1',
      [c.order.orderId],
    )) as { count: number }[];
    expect(count).toBe(2); // PACKAGE_PRICE + PICKUP_FEE
  });

  it('phí 6%: QR đòi 484.000; chuyển số cũ 460.000 bị thiếu tiền; chuyển đủ → PAID, DEPOSIT 484.000', async () => {
    const c = await setup();
    await submit(c);
    await accept(c);
    const signed = await signBoth(c);
    expect(signed.body).toEqual({
      status: 'AWAITING_PAYMENT',
      amountDue: '484000',
      customerFee: '24000',
      declaredDeposit: '0',
    });

    const qr = await post(
      `${c.order.orderId}/payment/qr`,
      c.customer.auth,
    ).expect(200);
    // Mobile đọc đúng 6 field này — chỉ số tiền đổi.
    expect(Object.keys(qr.body).sort()).toEqual(
      [
        'amount',
        'bankAccountName',
        'bankAccountNumber',
        'bankBin',
        'qrImageUrl',
        'transferContent',
      ].sort(),
    );
    expect(qr.body.amount).toBe('484000');
    expect(qr.body.qrImageUrl).toContain('amount=484000');
    expect(qr.body.transferContent).toBe(c.order.orderCode);

    const old = await seed.webhook(c.order.orderCode, '460000').expect(200);
    expect(old.body).toMatchObject({ ignored: 'INSUFFICIENT_AMOUNT' });
    expect(await statusOf(c.order.orderId, c.customer.auth)).toBe(
      'AWAITING_PAYMENT',
    );

    const paid = await seed.webhook(c.order.orderCode, '484000').expect(200);
    expect(paid.body).toMatchObject({ success: true, status: 'PAID' });
    const ledger = (await ctx.dataSource.query(
      'SELECT entry_type, amount, balance_after FROM escrow_ledger WHERE service_order_id = $1',
      [c.order.orderId],
    )) as { entry_type: string; amount: string; balance_after: string }[];
    expect(ledger).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000', balance_after: '484000' },
    ]);
    const components = (await ctx.dataSource.query(
      `SELECT component_type, amount, customer_fee, status FROM payment_components
        WHERE service_order_id = $1 ORDER BY component_type`,
      [c.order.orderId],
    )) as Record<string, string>[];
    expect(components).toEqual([
      {
        component_type: 'PACKAGE_PRICE',
        amount: '400000',
        customer_fee: '24000',
        status: 'PAID',
      },
      {
        component_type: 'PICKUP_FEE',
        amount: '60000',
        customer_fee: '0',
        status: 'PAID',
      },
    ]);
  });

  it('webhook: thiếu tiền → bỏ qua, đơn đứng yên; gửi lại cùng id → duplicated; đơn đã PAID → bỏ qua', async () => {
    const c = await setup();
    await submit(c);
    await accept(c);
    await signBoth(c);

    const short = await seed
      .webhook(c.order.orderCode, '100000')
      .expect(200);
    expect(short.body).toMatchObject({ ignored: 'INSUFFICIENT_AMOUNT' });
    expect(await statusOf(c.order.orderId, c.customer.auth)).toBe(
      'AWAITING_PAYMENT',
    );

    const paid = await seed
      .webhook(c.order.orderCode, c.order.amountDue, 990001)
      .expect(200);
    expect(paid.body.status).toBe('PAID');
    const replay = await seed
      .webhook(c.order.orderCode, c.order.amountDue, 990001)
      .expect(200);
    expect(replay.body).toMatchObject({ duplicated: true });

    const late = await seed
      .webhook(c.order.orderCode, c.order.amountDue)
      .expect(200);
    expect(late.body).toMatchObject({ ignored: 'ORDER_NOT_AWAITING_PAYMENT' });
    const deposits = (await ctx.dataSource.query(
      `SELECT 1 FROM escrow_ledger WHERE service_order_id = $1 AND entry_type = 'DEPOSIT'`,
      [c.order.orderId],
    )) as unknown[];
    expect(deposits).toHaveLength(1);
  });

  it('gọi sai chặng → 409 INVALID_STATE_TRANSITION', async () => {
    const c = await setup();
    await submit(c);
    await accept(c);
    // Chưa thanh toán mà vườn bắt đầu bàn giao.
    const start = await post(
      `${c.order.orderId}/handover/start`,
      c.provider.auth,
    ).expect(409);
    expect(start.body.message).toBe('INVALID_STATE_TRANSITION');
    // Chưa chốt bàn giao mà khách xác nhận.
    await signBoth(c);
    await pay(c);
    const confirm = await post(
      `${c.order.orderId}/handover/confirm`,
      c.customer.auth,
    ).expect(409);
    expect(confirm.body.message).toBe('INVALID_STATE_TRANSITION');
  });

  it('vườn từ chối 1 cây lúc nhận → giá chốt còn 1 cây; khách xác nhận thì sổ CHƯA đổi (hoàn lúc chia tiền cuối đơn)', async () => {
    const c = await setup();
    await toPaid(c);
    const [keep, reject] = c.order.plantIds;
    await post(`${c.order.orderId}/handover/start`, c.provider.auth).expect(
      201,
    );
    await post(
      `${c.order.orderId}/handover/plants/${keep}/assess`,
      c.provider.auth,
      assessBody(),
    ).expect(201);
    await post(
      `${c.order.orderId}/handover/plants/${reject}/assess`,
      c.provider.auth,
      assessBody('REJECT'),
    ).expect(201);
    const completed = await post(
      `${c.order.orderId}/handover/complete`,
      c.provider.auth,
    ).expect(200);
    expect(completed.body.finalTotal).toBe('200000');
    // Cây bị từ chối không có mức đền, không vào tiền bảo đảm.
    expect(completed.body.securityDepositAmount).toBe('400000');
    expect(completed.body.plants).toEqual([
      { plantId: keep, compensationCap: '400000' },
    ]);

    await post(`${c.order.orderId}/handover/confirm`, c.customer.auth).expect(
      200,
    );
    const ledger = (await ctx.dataSource.query(
      `SELECT entry_type, amount, balance_after FROM escrow_ledger
        WHERE service_order_id = $1 ORDER BY created_at`,
      [c.order.orderId],
    )) as { entry_type: string; amount: string; balance_after: string }[];
    // 484.000 = 400.000 + 6% (24.000) + 60.000 vẫn nằm nguyên trong sổ; phần của cây bị từ chối
    // (200.000 + 6%) hoàn lúc đơn COMPLETED — kiểm ở order-return.
    expect(ledger).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000', balance_after: '484000' },
    ]);
    const [{ count }] = (await ctx.dataSource.query(
      'SELECT COUNT(*)::int AS count FROM disbursements WHERE service_order_id = $1',
      [c.order.orderId],
    )) as { count: number }[];
    expect(count).toBe(0);
    // Khách chưa thấy tiền hoàn cho tới lúc chia tiền.
    const detail = await request(http)
      .get(`${API}/orders/${c.order.orderId}`)
      .set(c.customer.auth)
      .expect(200);
    expect(detail.body.settlement.refundAmount).toBe('0');
  });

  it('bỏ ADJUST: decision ADJUST → 400; complete gửi proposedFinalTotal → 400; mức đền = giá khai hoặc 2 × giá gói', async () => {
    const c = await setup();
    await toPaid(c);
    const { orderId } = c.order;
    const [declared, plain] = c.order.plantIds;
    // Cây A khách khai giá 3.000.000; cây B không khai.
    await ctx.dataSource.query(
      `UPDATE plants SET is_value_declared = true, declared_value = 3000000 WHERE id = $1`,
      [declared],
    );
    await post(`${orderId}/handover/start`, c.provider.auth).expect(201);

    await post(
      `${orderId}/handover/plants/${declared}/assess`,
      c.provider.auth,
      assessBody('ADJUST'),
    ).expect(400);
    await post(
      `${orderId}/handover/plants/${declared}/assess`,
      c.provider.auth,
      assessBody(),
    ).expect(201);
    await post(
      `${orderId}/handover/plants/${plain}/assess`,
      c.provider.auth,
      assessBody('ACCEPT_HIGH_RISK'),
    ).expect(201);

    await post(`${orderId}/handover/complete`, c.provider.auth, {
      proposedFinalTotal: '350000',
    }).expect(400);
    expect(await statusOf(orderId, c.provider.auth)).toBe(
      'HANDOVER_IN_PROGRESS',
    );

    const completed = await post(
      `${orderId}/handover/complete`,
      c.provider.auth,
    ).expect(200);
    // Giá công luôn = giá gói × số cây nhận, giá khai không vào tiền công.
    expect(completed.body).toMatchObject({
      finalTotal: '400000',
      securityDepositAmount: '3400000',
    });
    expect(completed.body.customerConfirmDueAt).toEqual(expect.any(String));
    expect(completed.body.plants).toHaveLength(2);
    expect(completed.body.plants).toEqual(
      expect.arrayContaining([
        { plantId: declared, compensationCap: '3000000' },
        { plantId: plain, compensationCap: '400000' },
      ]),
    );
    const caps = (await ctx.dataSource.query(
      `SELECT id, protection_cap, handover_decision FROM plants
        WHERE service_order_id = $1`,
      [orderId],
    )) as { id: string; protection_cap: string; handover_decision: string }[];
    expect(caps).toEqual(
      expect.arrayContaining([
        { id: declared, protection_cap: '3000000', handover_decision: 'ACCEPT' },
        {
          id: plain,
          protection_cap: '400000',
          handover_decision: 'ACCEPT_HIGH_RISK',
        },
      ]),
    );
  });
});
