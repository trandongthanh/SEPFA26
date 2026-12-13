import request from 'supertest';
import type { App } from 'supertest/types';
import { CryptoService } from '../src/crypto/crypto.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import {
  OrderSeed,
  type DraftOrder,
  type OrderActor,
  type OrderProvider,
} from './orders/order-seed';

const API = '/api/v1';
const HOME = { lat: 10.7769, lng: 106.7009 };
const GARDEN = { lat: 10.8231, lng: 106.6297 };

// Gói chi tiết vào ĐƠN (mốc 2, 07/12): chụp lúc tạo đơn, Phụ lục trong hợp đồng, lịch theo ngày thật.
// Gói seed: 30 ngày, 7 ngày/lần → ngày báo cáo 7, 14, 21, 28, 30.
describe('Gói chi tiết trong đơn (e2e)', () => {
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
    await sql('DELETE FROM shipping_rates');
  });

  type Auth = { Authorization: string };

  const sql = (query: string, params: unknown[] = []) =>
    ctx.dataSource.query(query, params) as Promise<Record<string, any>[]>;

  const CARE_PLAN = {
    careSchedule: [
      { category: 'WATERING', everyDays: 2, startDay: 1, detail: 'Tưới gốc' },
      {
        category: 'REPOTTING',
        everyDays: null,
        startDay: 3,
        detail: 'Thay vỏ thông',
      },
    ],
    inclusions: ['Tưới theo lộ trình'],
    exclusions: ['Thuốc đặc trị nấm'],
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
    suitableSpecies: [{ code: null, name: 'Lan rừng lạ' }],
  };

  const setPackageCarePlan = (packageId: string) =>
    sql(
      `UPDATE service_packages
          SET care_schedule = $2, inclusions = $3, exclusions = $4, acceptance_conditions = $5,
              care_environment = $6, committed_metrics = $7, suitable_species = $8
        WHERE id = $1`,
      [
        packageId,
        JSON.stringify(CARE_PLAN.careSchedule),
        JSON.stringify(CARE_PLAN.inclusions),
        JSON.stringify(CARE_PLAN.exclusions),
        JSON.stringify(CARE_PLAN.acceptanceConditions),
        JSON.stringify(CARE_PLAN.careEnvironment),
        JSON.stringify(CARE_PLAN.committedMetrics),
        JSON.stringify(CARE_PLAN.suitableSpecies),
      ],
    );

  // Khách đủ điều kiện đặt đơn (như test/pickup-fee-quote.e2e-spec.ts).
  const verifyCustomer = async (customer: OrderActor) => {
    await sql(
      `UPDATE customer_profiles
          SET verification_status = 'APPROVED', address = '25 Lê Lợi, Q1, TP.HCM',
              date_of_birth = '15/05/1992', place_of_origin = 'Quận 1, TP.HCM',
              bank_name = 'MBBank', bank_account = '0123456789', bank_holder = 'NGUYEN VAN MINH'
        WHERE id = $1`,
      [customer.profileId],
    );
    await sql('UPDATE accounts SET phone = $2 WHERE id = $1', [
      customer.accountId,
      ctx.app.get(CryptoService).encrypt('0909000001'),
    ]);
  };

  const postOrder = (path: string, auth: Auth, body: object = {}) =>
    request(http).post(`${API}/orders/${path}`).set(auth).send(body);

  const toAccepted = async (
    customer: OrderActor,
    provider: OrderProvider,
    order: DraftOrder,
  ) => {
    await postOrder(`${order.orderId}/submit`, customer.auth).expect(200);
    await postOrder(`${order.orderId}/negotiation/respond`, provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
  };

  const contract = (auth: Auth, orderId: string) =>
    request(http)
      .get(`${API}/orders/${orderId}/agreement/contract`)
      .set(auth)
      .expect(200);

  it('POST /orders chụp gói chi tiết vào đơn; vườn sửa gói sau đó → đơn giữ bản cũ; chi tiết đơn trả packageSnapshot', async () => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    await sql(
      'UPDATE provider_profiles SET gps_lat = $2, gps_lng = $3 WHERE id = $1',
      [provider.profileId, GARDEN.lat, GARDEN.lng],
    );
    await sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, 5, 100000, 0, true), (5, NULL, 100000, 10000, true)`,
    );
    await verifyCustomer(customer);
    await setPackageCarePlan(provider.packageId);

    const created = await request(http)
      .post(`${API}/orders`)
      .set(customer.auth)
      .send({
        servicePackageId: provider.packageId,
        scheduledPickupAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        pickupGpsLat: HOME.lat,
        pickupGpsLng: HOME.lng,
        plants: [{ name: 'Lan 1' }],
      })
      .expect(201);
    const orderId = (created.body as { id: string }).id;

    const read = async () =>
      (
        await sql('SELECT package_snapshot FROM service_orders WHERE id = $1', [
          orderId,
        ])
      )[0].package_snapshot as unknown;
    // Gói chưa tick cam kết giám sát → bản chụp ghi [] (đơn mới luôn trong luật giám sát, 13/12).
    const SNAPSHOT = { ...CARE_PLAN, monitoringCommitments: [] };
    expect(await read()).toEqual(SNAPSHOT);

    // Vườn đổi lộ trình gói → đơn không đổi.
    await sql(
      `UPDATE service_packages SET care_schedule = '[{"category":"OTHER","everyDays":null,"startDay":1,"detail":"Đổi"}]'
        WHERE id = $1`,
      [provider.packageId],
    );
    expect(await read()).toEqual(SNAPSHOT);

    const detail = await request(http)
      .get(`${API}/orders/${orderId}`)
      .set(customer.auth)
      .expect(200);
    expect(detail.body.packageSnapshot).toEqual(SNAPSHOT);
  });

  it('gói cũ chưa khai → đơn package_snapshot null', async () => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider);
    const [row] = await sql(
      'SELECT package_snapshot FROM service_orders WHERE id = $1',
      [order.orderId],
    );
    expect(row.package_snapshot).toBeNull();
  });

  it('vườn ACCEPT đơn có bản chụp → hợp đồng có Phụ lục + Điều 1 mới; đơn không bản chụp → hợp đồng cũ', async () => {
    const customer = await seed.customer();
    const provider = await seed.provider();

    const withPlan = await seed.draftOrder(customer, provider);
    await sql('UPDATE service_orders SET package_snapshot = $2 WHERE id = $1', [
      withPlan.orderId,
      JSON.stringify(CARE_PLAN),
    ]);
    await toAccepted(customer, provider, withPlan);
    const [agreement] = await sql(
      'SELECT terms_snapshot FROM service_agreements WHERE service_order_id = $1',
      [withPlan.orderId],
    );
    expect(agreement.terms_snapshot.carePlan).toEqual(CARE_PLAN);
    const doc = await contract(customer.auth, withPlan.orderId);
    expect(doc.body.clauses[0]).toContain('Phụ lục – Lộ trình chăm sóc');
    expect(doc.body.contractHtml).toContain('PHỤ LỤC – LỘ TRÌNH CHĂM SÓC');
    expect(doc.body.contractHtml).toContain('Thay vỏ thông');

    const plain = await seed.draftOrder(customer, provider);
    await toAccepted(customer, provider, plain);
    const oldDoc = await contract(provider.auth, plain.orderId);
    expect(oldDoc.body.carePlan).toBeNull();
    expect(oldDoc.body.clauses[0]).toContain('bao gồm tưới nước, bón phân');
    expect(oldDoc.body.contractHtml).not.toContain('PHỤ LỤC');
  });

  it('lịch của đơn: nhận cây 15 ngày trước, nộp kỳ 1 ngày 7 → ngày 7 SUBMITTED, ngày 14 MISSED (đơn có bản chụp), hôm nay = ngày 16; người ngoài 404', async () => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider);
    const id = order.orderId;
    await sql('UPDATE service_orders SET package_snapshot = $2 WHERE id = $1', [
      id,
      JSON.stringify(CARE_PLAN),
    ]);
    await toAccepted(customer, provider, order);

    // Trước khi nhận cây: chỉ ngày tương đối.
    const before = await request(http)
      .get(`${API}/orders/${id}/care-calendar`)
      .set(customer.auth)
      .expect(200);
    expect(before.body.startDate).toBeNull();
    expect(before.body.configured).toBe(true);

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
    // Nhận cây 00:00 giờ VN của 6 ngày trước (trước 12:00 → ngày 1 = hôm đó) → hôm nay là ngày 7,
    // không phụ thuộc giờ chạy test (nhận từ 12:00 thì ngày 1 lùi sang hôm sau).
    await sql(
      `UPDATE service_orders
          SET care_started_at = (date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh') - interval '6 days',
              care_due_at = (date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh') + interval '24 days'
        WHERE id = $1`,
      [id],
    );

    await request(http)
      .post(`${API}/care-reports`)
      .set(provider.auth)
      .send({
        serviceOrderId: id,
        airTemperature: 27.5,
        airHumidity: 72,
        lightIntensity: 18000,
        watered: true,
        waterAmountMl: 500,
        fertilized: false,
        plants: order.plantIds.map((plantId) => ({
          plantId,
          substrateMoisture: 'MEDIUM',
          leafCondition: 'GOOD',
          rootCondition: 'NORMAL',
          stemCondition: 'GOOD',
          hasPestDisease: false,
          overallHealth: 'GOOD',
          leafCount: 6,
          photos: [
            {
              evidenceType: 'OVERVIEW',
              photoUrl: 'https://example.com/overview.jpg',
            },
          ],
        })),
      })
      .expect(201);

    // Nộp kỳ 1 trong cửa sổ (ngày 7) rồi tua tiếp tới ngày 16.
    await sql(
      `UPDATE service_orders
          SET care_started_at = care_started_at - interval '9 days',
              care_due_at = care_due_at - interval '9 days'
        WHERE id = $1`,
      [id],
    );

    const res = await request(http)
      .get(`${API}/orders/${id}/care-calendar`)
      .set(provider.auth)
      .expect(200);
    const cal = res.body as {
      startDate: string;
      today: { day: number; date: string };
      days: Array<{
        day: number;
        date: string;
        tasks: Array<{ category: string }>;
        report: {
          periodIndex: number;
          status: string;
          reportId: string | null;
        } | null;
      }>;
    };
    expect(cal.today.day).toBe(16);
    const byDay = new Map(cal.days.map((d) => [d.day, d]));
    expect(byDay.get(1)!.date).toBe(cal.startDate);
    expect(
      byDay
        .get(3)!
        .tasks.map((t) => t.category)
        .sort(),
    ).toEqual(['REPOTTING', 'WATERING']);
    expect(byDay.get(7)!.report).toMatchObject({
      periodIndex: 1,
      status: 'SUBMITTED',
    });
    expect(byDay.get(7)!.report!.reportId).toEqual(expect.any(String));
    expect(byDay.get(14)!.report!.status).toBe('MISSED');
    expect(byDay.get(21)!.report!.status).toBe('UPCOMING');

    const stranger = await seed.customer();
    await request(http)
      .get(`${API}/orders/${id}/care-calendar`)
      .set(stranger.auth)
      .expect(404);
  });
});
