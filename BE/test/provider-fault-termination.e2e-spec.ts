import request from 'supertest';
import { DisputesService } from '../src/orders/disputes.service';
import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { expectMoneyInvariants } from './orders/money-invariants';
import { OrderSeed } from './orders/order-seed';
import { ReturnFlow, type ReturnCtx } from './orders/return-helpers';

const API = '/api/v1';

/**
 * Khách chấm dứt do vườn vi phạm (bỏ báo cáo kỳ liên tiếp ≥ 6 ngày, chốt 17/12/2026), trên Postgres thật.
 * Đơn mẫu: 2 cây × 200.000, khách trả 484.000 (+ khai giá cây A 300.000), vườn nộp bảo đảm 3.400.000.
 * Gói 30 ngày, báo cáo 3 ngày/lần (cửa sổ kỳ 1 ngày 2–4, kỳ 2 ngày 5–7, kỳ 3 ngày 8–10). Lùi care_started_at
 * 8 ngày 1 giờ → hôm nay là ngày 8 hoặc 9 (tuỳ giờ chạy) → kỳ 1 + 2 đã đóng, kỳ 3 chưa đóng: chuỗi bỏ lỡ 6 ngày;
 * ngày tính 9, trả công 3 ngày = 40.000 → khách 360.000 + 21.600 + 60.000 = 441.600 · vườn 35.200 · nền tảng 7.200.
 */
describe('Khách chấm dứt do vườn vi phạm (e2e)', () => {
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

  const terminate = (c: ReturnCtx, body: object = {}) =>
    flow.post(
      `${c.order.orderId}/provider-fault-termination`,
      c.customer.auth,
      body,
    );

  const monitored = (durationDays = 30, reportFrequencyDays = 3) =>
    flow.toInCare({ monitored: { durationDays, reportFrequencyDays } });

  // Chuỗi bỏ lỡ 6 ngày (kỳ 1 + 2), ngày tính 9.
  const toEligible = async () => {
    const c = await monitored();
    await flow.setCareElapsed(c.order.orderId, '8 days 1 hour');
    return c;
  };

  const AMOUNTS = {
    reason: 'PROVIDER_FAULT',
    usedDays: 9,
    missedDaysDeducted: 6,
    paidDays: 3,
    durationDays: 30,
    usedAmount: '40000',
    refundAmount: '360000',
    feeRefund: '21600',
    pickupFeeRefunded: '60000',
    customerReceives: '441600',
  };

  const providerCounters = async (c: ReturnCtx) => {
    const [row] = await flow.sql(
      `SELECT missed_report_count, cancelled_order_count FROM provider_profiles WHERE id = $1`,
      [c.provider.profileId],
    );
    return row;
  };

  const missRows = async (orderId: string) =>
    flow.sql(
      `SELECT period_index FROM care_report_misses WHERE service_order_id = $1 ORDER BY period_index`,
      [orderId],
    );

  it('chưa đủ 6 ngày → 409 NOT_REACHED, không ghi gì; đủ → xem trước = bấm = chia thật: khách 441.600 · vườn 35.200 · nền tảng 7.200, PICKUP_FEE REFUNDED, vườn +1 bỏ đơn', async () => {
    const c = await monitored();
    const id = c.order.orderId;

    // Ngày 5–6: chỉ kỳ 1 đã đóng (3 ngày).
    await flow.setCareElapsed(id, '5 days 1 hour');
    expect(
      (await flow.detail(id, c.customer.auth)).providerFaultPreview,
    ).toBeNull();
    const early = await terminate(c).expect(409);
    expect(early.body.message).toBe('PROVIDER_FAULT_NOT_REACHED');
    expect(await missRows(id)).toEqual([]);
    expect(await providerCounters(c)).toEqual({
      missed_report_count: 0,
      cancelled_order_count: 0,
    });

    await flow.setCareElapsed(id, '8 days 1 hour');
    const before = await flow.detail(id, c.customer.auth);
    expect(before.providerFaultPreview).toMatchObject({
      ...AMOUNTS,
      missedRunDays: 6,
      declaredDepositReturned: '300000',
      paidAddons: [],
    });
    // PR2 (chốt 19/12): cửa đang mở → nút thường cũng tính theo cửa, 2 khối xem trước bằng nhau.
    // (Trước PR2: reason CUSTOMER_EARLY, missedDaysDeducted 0, pickupFeeRefunded '0'.)
    expect(before.earlyReturnPreview).toMatchObject({
      ...AMOUNTS,
      reasons: ['MISSED_REPORTS'],
    });
    expect(
      (await flow.detail(id, c.provider.auth)).providerFaultPreview,
    ).toBeNull();

    // Vườn / người ngoài không bấm được.
    await flow
      .post(`${id}/provider-fault-termination`, c.provider.auth)
      .expect(403);
    const outsider = await flow.seed.customer();
    await flow
      .post(`${id}/provider-fault-termination`, outsider.auth)
      .expect(404);

    const res = await terminate(c).expect(200);
    expect(res.body).toMatchObject({
      orderId: id,
      earlyReturn: { ...AMOUNTS, requestedAt: res.body.serviceEndAt },
      refundedAddons: [],
    });
    const [row] = await flow.sql(
      `SELECT fault_missed_days FROM service_orders WHERE id = $1`,
      [id],
    );
    expect(row.fault_missed_days).toBe(6);
    expect(await missRows(id)).toEqual([
      { period_index: 1 },
      { period_index: 2 },
    ]);
    expect(await providerCounters(c)).toEqual({
      missed_report_count: 2,
      cancelled_order_count: 1,
    });
    for (const accountId of [c.customer.accountId, c.provider.accountId]) {
      expect(
        await flow.notices(accountId, 'PROVIDER_FAULT_TERMINATED'),
      ).toHaveLength(1);
    }

    // Bấm lần 2 → 409, không cộng thêm lần bỏ đơn.
    const again = await terminate(c).expect(409);
    expect(again.body.message).toBe('EARLY_RETURN_ALREADY_REQUESTED');
    expect((await providerCounters(c)).cancelled_order_count).toBe(1);

    const after = await flow.detail(id, c.customer.auth);
    expect(after.providerFaultPreview).toBeNull();
    expect(after.earlyReturnPreview).toBeNull();
    expect(after.earlyReturn).toEqual(res.body.earlyReturn);
    expect((await flow.detail(id, c.provider.auth)).earlyReturn).toEqual(
      res.body.earlyReturn,
    );

    await flow.returnToAwaiting(c);
    const done = await flow
      .post(`${id}/return/confirm`, c.customer.auth)
      .expect(200);
    expect(done.body.status).toBe('COMPLETED');
    expect(await flow.ledger(id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'REFUND', amount: '-441600' },
      { entry_type: 'PLATFORM_FEE', amount: '-7200' },
      { entry_type: 'PAYOUT', amount: '-35200' },
    ]);
    await flow.expectAllBooksZero(id);
    expect(await flow.disbursements(id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'PAYOUT', amount: '35200', to: 'PROVIDER' },
      { type: 'REFUND', amount: '441600', to: 'CUSTOMER' },
      { type: 'SECURITY_RETURN', amount: '3400000', to: 'PROVIDER' },
    ]);
    const [pickup] = await flow.sql(
      `SELECT status FROM payment_components WHERE service_order_id = $1 AND component_type = 'PICKUP_FEE'`,
      [id],
    );
    expect(pickup.status).toBe('REFUNDED');

    // Màn tiền của vườn cộng khớp: 40.000 − 4.800 + 60.000 − 60.000 = 35.200.
    const providerView = await flow.detail(id, c.provider.auth);
    expect(providerView.settlement).toMatchObject({
      serviceAmount: '40000',
      providerFee: '4800',
      pickupFee: '60000',
      pickupFeeForfeited: '60000',
      providerReceives: '35200',
    });
    // Khối earlyReturn đứng yên sau khi đã chia tiền.
    expect((await flow.detail(id, c.customer.auth)).earlyReturn).toMatchObject(
      AMOUNTS,
    );
    // PR2 (ca 2.5 đặc tả): số PR #124 giữ nguyên + bất biến tiền chung.
    await expectMoneyInvariants(ctx, flow, c, {
      customer: '441600',
      provider: '35200',
      platform: '7200',
      previewCustomerReceives: '441600',
      faultExit: true,
      cancelledOrders: 1,
    });
  });

  it('khách không bấm nhận cây, hệ thống tự hoàn tất 48 giờ → cùng số chia', async () => {
    const c = await toEligible();
    const id = c.order.orderId;
    await terminate(c).expect(200);
    await flow.returnToAwaiting(c);
    await flow.sql(
      `UPDATE handovers SET customer_confirm_due_at = now() - interval '1 minute'
        WHERE service_order_id = $1 AND handover_type = 'OUT'`,
      [id],
    );
    expect(await ctx.app.get(OrderDeadlinesService).autoConfirmReturns()).toBe(
      1,
    );
    expect(await flow.ledger(id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'REFUND', amount: '-441600' },
      { entry_type: 'PLATFORM_FEE', amount: '-7200' },
      { entry_type: 'PAYOUT', amount: '-35200' },
    ]);
    await flow.expectAllBooksZero(id);
    await expectMoneyInvariants(ctx, flow, c, {
      customer: '441600',
      provider: '35200',
      platform: '7200',
      faultExit: true,
      cancelledOrders: 1,
    });
  });

  // PR2 (chốt 19/12): cửa vì bỏ báo cáo vẫn mở sau hạn chăm, nút thường khi cửa mở cũng tính theo cửa.
  // Trước PR2 nút thường ở ca này bị 409 CARE_ALREADY_DUE.
  it('gói 7 ngày / 7 ngày (1 kỳ): đã quá hạn chăm mà vườn chưa trả → nút thường cũng đi qua cửa; trả công 0 ngày → khách nhận lại đủ 484.000', async () => {
    const c = await monitored(7, 7);
    const id = c.order.orderId;
    await flow.setCareElapsed(id, '9 days', 7);

    const res = await flow
      .post(`${id}/early-return`, c.customer.auth)
      .expect(200);
    const again = await terminate(c).expect(409);
    expect(again.body.message).toBe('EARLY_RETURN_ALREADY_REQUESTED');
    expect((await providerCounters(c)).cancelled_order_count).toBe(1);
    expect(res.body.earlyReturn).toMatchObject({
      reason: 'PROVIDER_FAULT',
      usedDays: 7,
      missedDaysDeducted: 7,
      paidDays: 0,
      usedAmount: '0',
      refundAmount: '400000',
      feeRefund: '24000',
      pickupFeeRefunded: '60000',
      customerReceives: '484000',
    });

    await flow.returnToAwaiting(c);
    await flow.post(`${id}/return/confirm`, c.customer.auth).expect(200);
    expect(await flow.ledger(id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'REFUND', amount: '-484000' },
    ]);
    await flow.expectAllBooksZero(id);
    expect(await flow.disbursements(id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'REFUND', amount: '484000', to: 'CUSTOMER' },
      { type: 'SECURITY_RETURN', amount: '3400000', to: 'PROVIDER' },
    ]);
    // Ca 2.8 đặc tả.
    await expectMoneyInvariants(ctx, flow, c, {
      customer: '484000',
      provider: '0',
      platform: '0',
      faultExit: true,
      cancelledOrders: 1,
    });
  });

  it('tranh chấp sau chấm dứt: trần hoàn công = phần đã trả vườn 40.000 (40.001 → OFFER_EXCEEDS_CAP); Admin xử cả 2 cây lỗi → khách 484.000, vườn 0, không vỡ sổ', async () => {
    const c = await toEligible();
    const id = c.order.orderId;
    await terminate(c).expect(200);
    await flow.returnToAwaiting(c);

    const opened = await flow
      .post(`${id}/dispute`, c.customer.auth, {
        reason: 'Cây yếu sau kỳ chăm',
        description: 'Vườn bỏ báo cáo, nhận lại cây thì lá vàng.',
        plantIds: [c.plantA, c.plantB],
        evidence: [
          { photoUrl: 'https://example.com/la-vang.jpg', plantId: c.plantA },
        ],
      })
      .expect(201);
    const disputeId = opened.body.disputeId as string;
    const view = await request(flow.http)
      .get(`${API}/orders/${id}/dispute`)
      .set(c.customer.auth)
      .expect(200);
    expect(view.body.caps.refundCap).toBe('40000');
    const over = await flow
      .post(`${id}/dispute/offers`, c.provider.auth, {
        refundAmount: '40001',
        compensationAmount: '0',
      })
      .expect(400);
    expect(over.body.message).toBe('OFFER_EXCEEDS_CAP');

    await flow.sql(
      `UPDATE disputes SET negotiation_due_at = now() - interval '1 minute' WHERE id = $1`,
      [disputeId],
    );
    expect(
      await ctx.dataSource.transaction((manager) =>
        ctx.app
          .get(DisputesService)
          .escalateDispute(manager, disputeId, new Date()),
      ),
    ).toBe(true);

    const admin = await flow.seed.admin();
    const adminView = await request(flow.http)
      .get(`${API}/admin/disputes/${disputeId}`)
      .set(admin.auth)
      .expect(200);
    expect(adminView.body.order.earlyReturn).toMatchObject({
      usedDays: 9,
      missedDays: 6,
      paidDays: 3,
      usedAmount: '40000',
      refundPerPlant: '20000',
    });

    await request(flow.http)
      .post(`${API}/admin/disputes/${disputeId}/resolve`)
      .set(admin.auth)
      .send({
        plants: [
          { plantId: c.plantA, verdict: 'SERVICE_FAULT' },
          { plantId: c.plantB, verdict: 'SERVICE_FAULT' },
        ],
        note: 'Vườn bỏ báo cáo 2 kỳ, cây vàng lá: lỗi chăm sóc cả hai cây.',
      })
      .expect(200);
    // R = 360.000 (phần chưa trả) + 2 × 20.000 = 400.000 → khách 400.000 + 24.000 + 60.000.
    expect(await flow.ledger(id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'REFUND', amount: '-484000' },
    ]);
    await flow.expectAllBooksZero(id);
    expect(await flow.disbursements(id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'REFUND', amount: '484000', to: 'CUSTOMER' },
      { type: 'SECURITY_RETURN', amount: '3400000', to: 'PROVIDER' },
    ]);
    // Ca 6.7 đặc tả: dòng "khách nhận tổng cộng" = 484.000 − 441.600.
    await expectMoneyInvariants(ctx, flow, c, {
      customer: '484000',
      provider: '0',
      platform: '0',
      refundBeforeDispute: '441600',
      disputeLine: '42400',
      faultExit: true,
      cancelledOrders: 1,
    });
  });

  it('đơn đặt trước khi có luật giám sát → 409 NOT_SUPPORTED; bấm nút thường lúc cửa mở (tính theo cửa) rồi bấm chấm dứt → 409 ALREADY_REQUESTED', async () => {
    const legacy = await flow.toInCare();
    await flow.setCareElapsed(legacy.order.orderId, '8 days 1 hour');
    expect(
      (await flow.detail(legacy.order.orderId, legacy.customer.auth))
        .providerFaultPreview,
    ).toBeNull();
    const notSupported = await terminate(legacy).expect(409);
    expect(notSupported.body.message).toBe('PROVIDER_FAULT_NOT_SUPPORTED');

    const c = await toEligible();
    await flow
      .post(`${c.order.orderId}/early-return`, c.customer.auth)
      .expect(200);
    const res = await terminate(c).expect(409);
    expect(res.body.message).toBe('EARLY_RETURN_ALREADY_REQUESTED');
    // PR2 (chốt 19/12): nút thường lúc cửa mở = đi qua cửa → trừ 6 ngày, vườn +1 bỏ đơn.
    // (Trước PR2: CUSTOMER_EARLY, missedDaysDeducted 0, bỏ đơn 0.)
    expect(
      (await flow.detail(c.order.orderId, c.customer.auth)).earlyReturn,
    ).toMatchObject({ reason: 'PROVIDER_FAULT', missedDaysDeducted: 6 });
    expect((await providerCounters(c)).cancelled_order_count).toBe(1);
  });
});
