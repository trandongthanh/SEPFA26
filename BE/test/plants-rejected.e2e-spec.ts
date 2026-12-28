import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrderSeed } from './orders/order-seed';
import {
  accept,
  flagRoot,
  paidOrder,
  type PaidOrder,
  rejectPoor,
  rejectWrongPlant,
  usePickupRules,
} from './orders/pickup-fee-flow';
import {
  DAY_MS,
  FAR_PHOTO,
  NEAR_PHOTO,
  ReturnFlow,
} from './orders/return-helpers';

/**
 * Vườn tới nơi mà không nhận được cây nào → giữ 60.000 phí lấy cây, có chặn "ngồi nhà bấm" (chốt 28/12/2026).
 * Đơn mẫu khách trả 484.000. Bộ này bật số thật: mở phiên từ giờ hẹn − 3 giờ, ảnh cách nhà khách ≤ 500 m.
 */
describe('Vườn từ chối hết cây — giữ phí lấy cây (e2e)', () => {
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
  const FAR = { gpsLat: FAR_PHOTO.gpsLat, gpsLng: FAR_PHOTO.gpsLng };
  const NO_GPS = {};

  /** Vườn giữ 60.000: khách 424.000, không tính bỏ đơn, ba sổ về 0, lệnh chi vườn chờ đủ 3 ngày, khách khiếu nại được. */
  const expectPickupFeeKept = async (h: PaidOrder, cancelCode: string) => {
    const row = await h.row();
    expect(row).toMatchObject({
      status: 'CANCELLED',
      cancel_code: cancelCode,
      cancelled_order_count: 0,
    });
    expect(await flow.disbursements(h.id)).toEqual([
      { type: 'PAYOUT', amount: '60000', to: 'PROVIDER' },
      { type: 'REFUND', amount: '424000', to: 'CUSTOMER' },
    ]);
    await flow.expectAllBooksZero(h.id);
    const [payout] = await flow.sql(
      `SELECT eligible_at FROM disbursements WHERE service_order_id = $1 AND type = 'PAYOUT'`,
      [h.id],
    );
    const due = row.pickup_fee_complaint_due_at as Date;
    expect((payout.eligible_at as Date).getTime()).toBeGreaterThanOrEqual(
      due.getTime(),
    );
    expect(Math.abs(due.getTime() - Date.now() - 3 * DAY_MS)).toBeLessThan(
      60_000,
    );
    const view = await flow.detail(h.id, h.customer.auth);
    expect(view.pickupFeeComplaint).toMatchObject({
      status: null,
      canOpen: true,
    });
  };

  const expectUntouched = async (h: PaidOrder) => {
    expect((await h.row()).status).toBe('HANDOVER_IN_PROGRESS');
    expect(await flow.balance(h.id, 'ORDER')).toBe('484000');
  };

  it('từ chối hết, đủ lý do + ảnh tại chỗ → khách 424.000, vườn 60.000, không tính bỏ đơn; tiền khai giá trả đủ khách', async () => {
    const h = await paidOrder(flow, seed, { declared: true });
    await h.assess(h.plantA, rejectPoor()).expect(201);
    await h.assess(h.plantB, rejectWrongPlant()).expect(201);
    const stuck = await flow
      .post(`${h.id}/handover/complete`, h.provider.auth)
      .expect(400);
    expect(message(stuck)).toBe('ALL_PLANTS_REJECTED');
    const res = await h.cancel('PLANTS_REJECTED').expect(200);
    expect(res.body).toEqual({
      status: 'CANCELLED',
      cancelCode: 'PLANTS_REJECTED',
    });
    expect(await h.row()).toMatchObject({
      cancel_code: 'PLANTS_REJECTED',
      cancelled_by: 'PROVIDER',
      cancelled_order_count: 0,
    });
    expect(await flow.disbursements(h.id)).toEqual([
      { type: 'DECLARED_RETURN', amount: '300000', to: 'CUSTOMER' },
      { type: 'PAYOUT', amount: '60000', to: 'PROVIDER' },
      { type: 'REFUND', amount: '424000', to: 'CUSTOMER' },
    ]);
    await flow.expectAllBooksZero(h.id);
    // Lý do từ chối nằm ở cây; vị trí ảnh chỉ vườn thấy, khách không.
    const plants = await flow.sql(
      'SELECT id, reject_reason FROM plants WHERE service_order_id = $1',
      [h.id],
    );
    expect(plants.find((p) => p.id === h.plantA)?.reject_reason).toBe(
      'POOR_CONDITION',
    );
    const forProvider = JSON.stringify(
      await flow.detail(h.id, h.provider.auth),
    );
    const forCustomer = JSON.stringify(
      await flow.detail(h.id, h.customer.auth),
    );
    expect(forProvider).toContain('"distanceM":0');
    expect(forCustomer).not.toContain('"distanceM"');
    expect(forCustomer).toContain('"rejectReason":"POOR_CONDITION"');
  });

  it('không giữ được 60.000 khi: còn cây chưa từ chối, thiếu lý do, lý do "không chăm được", không ảnh nào ở gần', async () => {
    const h = await paidOrder(flow, seed);
    await h.assess(h.plantA, rejectPoor()).expect(201);
    expect(message(await h.cancel('PLANTS_REJECTED').expect(409))).toBe(
      'PLANTS_NOT_ALL_REJECTED',
    );
    await h.assess(h.plantB, accept()).expect(201);
    expect(message(await h.cancel('PLANTS_REJECTED').expect(409))).toBe(
      'PLANTS_NOT_ALL_REJECTED',
    );
    for (const rejectReason of [undefined, 'CANNOT_CARE']) {
      await h
        .assess(h.plantB, { ...rejectWrongPlant(), rejectReason })
        .expect(201);
      expect(message(await h.cancel('PLANTS_REJECTED').expect(400))).toBe(
        'REJECT_EVIDENCE_REQUIRED',
      );
    }
    await expectUntouched(h);

    const far = await paidOrder(flow, seed);
    await far.assess(far.plantA, rejectPoor(FAR)).expect(201);
    await far.assess(far.plantB, rejectPoor(NO_GPS)).expect(201);
    expect(message(await far.cancel('PLANTS_REJECTED').expect(400))).toBe(
      'PICKUP_GPS_TOO_FAR',
    );
    await expectUntouched(far);
    // Chụp bù 1 ảnh tại nhà khách lúc bấm huỷ thì được.
    await far.cancel('PLANTS_REJECTED', [NEAR_PHOTO]).expect(200);
    await expectPickupFeeKept(far, 'PLANTS_REJECTED');
  });

  it('chấm lại: ảnh gần của lần chấm trước vẫn tính; đổi từ Từ chối sang Nhận thì xoá lý do', async () => {
    const h = await paidOrder(flow, seed);
    await h.assess(h.plantA, rejectPoor()).expect(201);
    await h.assess(h.plantA, rejectPoor(NO_GPS)).expect(201);
    await h.assess(h.plantB, rejectPoor(NO_GPS)).expect(201);
    await h.assess(h.plantB, accept(NO_GPS)).expect(201);
    const [plant] = await flow.sql(
      'SELECT reject_reason FROM plants WHERE id = $1',
      [h.plantB],
    );
    expect(plant.reject_reason).toBeNull();
    await h.assess(h.plantB, rejectPoor(NO_GPS)).expect(201);
    await h.cancel('PLANTS_REJECTED').expect(200);
    await expectPickupFeeKept(h, 'PLANTS_REJECTED');
  });

  it('lý do từ chối: gửi khi không từ chối → 400; "cây xấu" mà không bộ phận nào Xấu → 400', async () => {
    const h = await paidOrder(flow, seed);
    const notAllowed = await h
      .assess(h.plantA, { ...accept(), rejectReason: 'WRONG_PLANT' })
      .expect(400);
    expect(message(notAllowed)).toBe('REJECT_REASON_NOT_ALLOWED');
    const notPoor = await h
      .assess(h.plantA, {
        ...rejectWrongPlant(),
        rejectReason: 'POOR_CONDITION',
      })
      .expect(400);
    expect(message(notPoor)).toBe('REJECT_REASON_NOT_POOR');
  });

  it('vườn tự bỏ (PROVIDER_CANNOT_SERVE) như cũ: khách 484.000, vườn +1, không có gì để khiếu nại', async () => {
    const h = await paidOrder(flow, seed);
    await h.cancel('PROVIDER_CANNOT_SERVE').expect(200);
    expect(await h.row()).toMatchObject({
      cancel_code: 'PROVIDER_CANNOT_SERVE',
      cancelled_order_count: 1,
      pickup_fee_complaint_due_at: null,
    });
    expect(await flow.disbursements(h.id)).toEqual([
      { type: 'REFUND', amount: '484000', to: 'CUSTOMER' },
    ]);
    const view = await flow.detail(h.id, h.customer.auth);
    expect(view.pickupFeeComplaint).toBeNull();
  });

  it('đơn cũ (chưa có 3 mức chấm): từ chối hết không giữ được 60.000, vườn phải chọn "không nhận"', async () => {
    const h = await paidOrder(flow, seed, { monitored: false });
    for (const plantId of [h.plantA, h.plantB]) {
      await h
        .assess(plantId, {
          checklist: { root: 'thối' },
          decision: 'REJECT',
          isHighRisk: false,
          photos: [NEAR_PHOTO],
        })
        .expect(201);
    }
    expect(message(await h.cancel('PLANTS_REJECTED').expect(400))).toBe(
      'REJECT_EVIDENCE_REQUIRED',
    );
  });

  it('mở phiên: sớm hơn giờ hẹn − 3 giờ → 409, đơn vẫn PAID; đúng khung thì mở được', async () => {
    const h = await paidOrder(flow, seed, {
      pickupInMinutes: 182,
      started: false,
    });
    const early = await flow
      .post(`${h.id}/handover/start`, h.provider.auth)
      .expect(409);
    expect(message(early)).toBe('HANDOVER_TOO_EARLY');
    expect((await h.row()).status).toBe('PAID');
    const view = await flow.detail(h.id, h.provider.auth);
    const from = new Date(view.deadlines.handoverOpenFrom as string).getTime();
    expect(from).toBe(
      new Date(view.scheduledPickupAt as string).getTime() - 180 * 60_000,
    );
    await h.setPickup(179);
    await flow.post(`${h.id}/handover/start`, h.provider.auth).expect(201);
  });

  it('gửi biên bản mà không ảnh khám nào ở gần (ghim sai chỗ / ngồi nhà): vẫn gửi được, khách không giao hoặc im lặng → khách 484.000, vườn 0, không tính bỏ đơn', async () => {
    const sent = async () => {
      const h = await paidOrder(flow, seed);
      await h.assess(h.plantA, accept(FAR)).expect(201);
      await h.assess(h.plantB, accept(NO_GPS)).expect(201);
      const done = await flow
        .post(`${h.id}/handover/complete`, h.provider.auth)
        .expect(200);
      expect(done.body.pickupPresenceVerified).toBe(false);
      return h;
    };
    const expectFull = async (h: PaidOrder, cancelCode: string) => {
      expect(await h.row()).toMatchObject({
        status: 'CANCELLED',
        cancel_code: cancelCode,
        cancelled_order_count: 0,
        pickup_fee_complaint_due_at: null,
      });
      expect(await flow.disbursements(h.id)).toEqual([
        { type: 'REFUND', amount: '484000', to: 'CUSTOMER' },
      ]);
      await flow.expectAllBooksZero(h.id);
    };

    const declined = await sent();
    // Số xem trước và câu hướng dẫn khớp số bấm thật.
    const view = await flow.detail(declined.id, declined.customer.auth);
    expect(view.declinePreview).toMatchObject({
      refundAmount: '484000',
      pickupFeeKept: '0',
    });
    expect(view.nextAction.onTimeout).toContain('hoàn 100%');
    const res = await flow
      .post(`${declined.id}/handover/decline`, declined.customer.auth, {
        reason: 'Không gửi nữa',
      })
      .expect(200);
    expect(res.body.refundAmount).toBe('484000');
    await expectFull(declined, 'CUSTOMER_DECLINED');

    const silent = await sent();
    await flow.sql(
      `UPDATE handovers SET customer_confirm_due_at = now() - interval '1 minute' WHERE service_order_id = $1`,
      [silent.id],
    );
    await ctx.app.get(OrderDeadlinesService).cancelUnconfirmedHandovers();
    await expectFull(silent, 'CONFIRM_TIMEOUT');

    // Khách đồng ý thì đơn chạy tiếp như thường.
    const agreed = await sent();
    await flow
      .post(`${agreed.id}/handover/confirm`, agreed.customer.auth)
      .expect(200);
  });

  it('hạn khách trả lời: gửi trước giờ hẹn 60 phút → giờ hẹn + 2 giờ; gửi sau giờ hẹn → 2 giờ từ lúc gửi', async () => {
    for (const [pickupInMinutes, windowMinutes] of [
      [60, 180],
      [-10, 120],
    ]) {
      const h = await paidOrder(flow, seed, { pickupInMinutes });
      await h.assess(h.plantA, accept()).expect(201);
      await h.assess(h.plantB, accept()).expect(201);
      const done = await flow
        .post(`${h.id}/handover/complete`, h.provider.auth)
        .expect(200);
      expect(done.body.pickupPresenceVerified).toBe(true);
      const left =
        new Date(done.body.customerConfirmDueAt as string).getTime() -
        Date.now();
      expect(Math.abs(left - windowMinutes * 60_000)).toBeLessThan(60_000);
    }
  });

  it('gắn cờ hết: khách bấm không giao / im lặng 2 giờ → đều khách 424.000, vườn 60.000, không tính bỏ đơn', async () => {
    const decline = await paidOrder(flow, seed);
    await decline.assess(decline.plantA, flagRoot()).expect(201);
    await decline.assess(decline.plantB, flagRoot()).expect(201);
    await flow
      .post(`${decline.id}/handover/complete`, decline.provider.auth)
      .expect(200);
    await flow
      .post(`${decline.id}/handover/decline`, decline.customer.auth, {
        reason: 'Không gửi nữa',
      })
      .expect(200);
    await expectPickupFeeKept(decline, 'CUSTOMER_DECLINED');

    const silent = await paidOrder(flow, seed);
    await silent.assess(silent.plantA, flagRoot()).expect(201);
    await silent.assess(silent.plantB, flagRoot()).expect(201);
    await flow
      .post(`${silent.id}/handover/complete`, silent.provider.auth)
      .expect(200);
    await flow.sql(
      `UPDATE handovers SET customer_confirm_due_at = now() - interval '1 minute'
        WHERE service_order_id = $1`,
      [silent.id],
    );
    expect(
      await ctx.app.get(OrderDeadlinesService).cancelUnconfirmedHandovers(),
    ).toBe(1);
    await expectPickupFeeKept(silent, 'CONFIRM_TIMEOUT');
  });

  it('khách vắng nhà: ảnh xa hoặc không có vị trí → 400, đơn không đổi; 1 ảnh ở cổng → vườn giữ 60.000', async () => {
    const h = await paidOrder(flow, seed);
    await h.setPickup(-31);
    for (const photo of [
      FAR_PHOTO,
      { photoUrl: 'https://example.com/x.jpg' },
    ]) {
      expect(
        message(await h.cancel('CUSTOMER_ABSENT', [photo]).expect(400)),
      ).toBe('ABSENCE_GPS_TOO_FAR');
    }
    await expectUntouched(h);
    await h.cancel('CUSTOMER_ABSENT', [FAR_PHOTO, NEAR_PHOTO]).expect(200);
    await expectPickupFeeKept(h, 'CUSTOMER_ABSENT');
  });
});
