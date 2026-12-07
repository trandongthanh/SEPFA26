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
const DAY_MS = 24 * 60 * 60 * 1000;

// Mốc 3 (07/12): báo cáo kỳ của đơn có bản chụp gói — cửa sổ ±1 ngày giờ VN, khoá kỳ bỏ lỡ,
// chỉ số cam kết bắt buộc, cờ môi trường. Gói seed 30 ngày, 7 ngày/lần → cửa sổ 6–8, 13–15, 20–22, 27–29, 30.
describe('Báo cáo kỳ theo cửa sổ ±1 ngày (e2e)', () => {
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

  type Auth = { Authorization: string };
  const sql = (query: string, params: unknown[] = []) =>
    ctx.dataSource.query(query, params) as Promise<Record<string, any>[]>;
  const postOrder = (path: string, auth: Auth, body: object = {}) =>
    request(http).post(`${API}/orders/${path}`).set(auth).send(body);

  const CARE_PLAN = {
    careSchedule: [
      { category: 'WATERING', everyDays: 2, startDay: 1, detail: 'Tưới gốc' },
    ],
    inclusions: ['Tưới theo lộ trình'],
    exclusions: null,
    acceptanceConditions: ['Cây không thối nhũn'],
    careEnvironment: {
      tempMinC: 22,
      tempMaxC: 32,
      humidityMinPct: 65,
      humidityMaxPct: 80,
      lightMinLux: 10000,
      lightMaxLux: 20000,
    },
    committedMetrics: ['leafCount'],
    suitableSpecies: null,
  };

  interface Ctx {
    customer: OrderActor;
    provider: OrderProvider;
    order: DraftOrder;
  }

  // Đơn có bản chụp gói đi tới IN_CARE bằng API thật (như care-reports.e2e-spec.ts).
  const toInCare = async (): Promise<Ctx> => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider);
    const id = order.orderId;
    await sql('UPDATE service_orders SET package_snapshot = $2 WHERE id = $1', [
      id,
      JSON.stringify(CARE_PLAN),
    ]);
    await postOrder(`${id}/submit`, customer.auth).expect(200);
    await postOrder(`${id}/negotiation/respond`, provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
    await postOrder(`${id}/agreement/sign`, customer.auth).expect(200);
    await postOrder(`${id}/agreement/sign`, provider.auth).expect(200);
    await seed.webhook(order.orderCode, order.amountDue).expect(200);
    await postOrder(`${id}/handover/start`, provider.auth).expect(201);
    for (const plantId of order.plantIds) {
      await postOrder(
        `${id}/handover/plants/${plantId}/assess`,
        provider.auth,
        {
          checklist: { leaf: 'xanh' },
          decision: 'ACCEPT',
          isHighRisk: false,
          photos: [{ photoUrl: 'https://example.com/in.jpg' }],
        },
      ).expect(201);
    }
    await postOrder(`${id}/handover/complete`, provider.auth).expect(200);
    await postOrder(`${id}/handover/confirm`, customer.auth).expect(200);
    await seed.paySecurityDeposit(id);
    return { customer, provider, order };
  };

  // Giả lập hôm nay là ngày chăm thứ `day`: lùi mốc nhận cây (day − 1) ngày tính từ bây giờ.
  const setCareDay = (orderId: string, day: number) => {
    const startedAt = new Date(Date.now() - (day - 1) * DAY_MS);
    return sql(
      `UPDATE service_orders SET care_started_at = $2, care_due_at = $3 WHERE id = $1`,
      [orderId, startedAt, new Date(startedAt.getTime() + 30 * DAY_MS)],
    );
  };

  const reportBody = (
    c: Ctx,
    {
      airTemperature = 27.5,
      withLeaf = true,
    }: { airTemperature?: number; withLeaf?: boolean } = {},
  ) => ({
    serviceOrderId: c.order.orderId,
    airTemperature,
    airHumidity: 72,
    lightIntensity: 18000,
    watered: true,
    waterAmountMl: 500,
    fertilized: false,
    plants: c.order.plantIds.map((plantId) => ({
      plantId,
      substrateMoisture: 'MEDIUM',
      leafCondition: 'GOOD',
      rootCondition: 'NORMAL',
      stemCondition: 'GOOD',
      hasPestDisease: false,
      overallHealth: 'GOOD',
      ...(withLeaf ? { leafCount: 6 } : {}),
      photos: [
        {
          evidenceType: 'OVERVIEW',
          photoUrl: 'https://example.com/overview.jpg',
        },
      ],
    })),
  });

  const submit = (c: Ctx, body: object) =>
    request(http).post(`${API}/care-reports`).set(c.provider.auth).send(body);

  it('ngày 3 → 409 REPORT_WINDOW_NOT_OPEN; ngày 6: thiếu số lá → 400, đủ → 201 kỳ 1; nộp lại → 409; 35 °C → cờ HIGH', async () => {
    const c = await toInCare();
    const id = c.order.orderId;

    await setCareDay(id, 3);
    const early = await submit(c, reportBody(c)).expect(409);
    expect(early.body.message).toBe('REPORT_WINDOW_NOT_OPEN');

    await setCareDay(id, 6);
    const noMetric = await submit(c, reportBody(c, { withLeaf: false })).expect(
      400,
    );
    expect(noMetric.body.message).toBe('REPORT_METRIC_REQUIRED');

    const ok = await submit(c, reportBody(c, { airTemperature: 35 })).expect(
      201,
    );
    expect(ok.body).toMatchObject({ periodIndex: 1, isLate: false });

    await setCareDay(id, 8);
    const again = await submit(c, reportBody(c)).expect(409);
    expect(again.body.message).toBe('PERIOD_ALREADY_SUBMITTED');

    const detail = await request(http)
      .get(`${API}/care-reports/${ok.body.id as string}`)
      .set(c.customer.auth)
      .expect(200);
    expect(detail.body.environmentCheck).toEqual({
      temperature: 'HIGH',
      humidity: 'IN_RANGE',
      light: 'IN_RANGE',
      outOfRange: true,
    });
  });

  it('ngày 16 chưa nộp kỳ 2 → bộ quét ghi bỏ lỡ 1 lần, báo khách, vườn +1; kỳ 2 khoá; lịch MISSED; chi tiết đơn missedCount', async () => {
    const c = await toInCare();
    const id = c.order.orderId;
    await setCareDay(id, 7);
    await submit(c, reportBody(c)).expect(201);

    await setCareDay(id, 16);
    const deadlines = ctx.app.get(OrderDeadlinesService);
    expect(await deadlines.recordMissedReports()).toBe(1);
    expect(await deadlines.recordMissedReports()).toBe(0);

    const misses = await sql(
      'SELECT period_index FROM care_report_misses WHERE service_order_id = $1',
      [id],
    );
    expect(misses.map((m) => m.period_index)).toEqual([2]);
    const [profile] = await sql(
      'SELECT missed_report_count FROM provider_profiles WHERE id = $1',
      [c.provider.profileId],
    );
    expect(profile.missed_report_count).toBe(1);
    const notes = await sql(
      `SELECT title FROM notifications
        WHERE account_id = $1 AND metadata->>'event' = 'REPORT_MISSED'`,
      [c.customer.accountId],
    );
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toContain('kỳ 2');

    // Hôm nay ngày 16 nằm giữa cửa sổ kỳ 2 (13–15) và kỳ 3 (20–22) → không nộp bù được.
    const late = await submit(c, reportBody(c)).expect(409);
    expect(late.body.message).toBe('REPORT_WINDOW_NOT_OPEN');

    const cal = await request(http)
      .get(`${API}/orders/${id}/care-calendar`)
      .set(c.customer.auth)
      .expect(200);
    const byDay = new Map(
      (
        cal.body.days as Array<{
          day: number;
          report: { status: string } | null;
        }>
      ).map((d) => [d.day, d]),
    );
    expect(byDay.get(7)!.report!.status).toBe('SUBMITTED');
    expect(byDay.get(14)!.report!.status).toBe('MISSED');
    expect(byDay.get(21)!.report!.status).toBe('UPCOMING');

    const detail = await request(http)
      .get(`${API}/orders/${id}`)
      .set(c.customer.auth)
      .expect(200);
    expect(detail.body.careReportSchedule).toMatchObject({
      submittedCount: 1,
      missedCount: 1,
      isReportOverdue: false,
    });
  });

  it('đơn cũ không bản chụp vẫn theo luật cũ (nộp kỳ 1 ngay ngày đầu), bộ quét không đụng', async () => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider);
    await sql(
      `UPDATE service_orders
          SET status = 'IN_CARE', care_started_at = now() - interval '20 days',
              care_due_at = now() + interval '10 days'
        WHERE id = $1`,
      [order.orderId],
    );
    expect(await ctx.app.get(OrderDeadlinesService).recordMissedReports()).toBe(
      0,
    );
    const [{ n }] = await sql(
      'SELECT count(*)::int AS n FROM care_report_misses',
    );
    expect(n).toBe(0);
  });
});
