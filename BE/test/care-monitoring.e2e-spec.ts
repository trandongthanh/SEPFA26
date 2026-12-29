import { createHmac } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ReportPhotoVerifierService } from '../src/care-reports/report-photo-verifier.service';
import { CryptoService } from '../src/crypto/crypto.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import {
  OrderSeed,
  type DraftOrder,
  type OrderActor,
  type OrderProvider,
} from './orders/order-seed';

const API = '/api/v1';
const DAY_MS = 24 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const HOME = { lat: 10.7769, lng: 106.7009 };
const GARDEN = { lat: 10.8231, lng: 106.6297 };
const TAG_CODE = /^LC-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/;
const CLOUD = 'lancare';

// Giám sát cây đợt 1 (chốt 13/12): vườn tick cam kết ảnh trong gói → chụp vào đơn → thẻ chậu từng cây →
// mã kỳ 4 số → nộp thiếu / trùng / dùng lại ảnh bị chặn → khách xem bảng đối chiếu.
// Gói seed 30 ngày, 7 ngày/lần → cửa sổ kỳ 1: ngày 6–8, kỳ 2: 13–15, kỳ 3: 20–22, kỳ 4: 27–29, kỳ 5: 30.
describe('Giám sát cây đợt 1 (e2e)', () => {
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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  type Auth = { Authorization: string };
  type Commitment =
    | 'LEAF_PHOTO'
    | 'STEM_PHOTO'
    | 'ROOT_PHOTO'
    | 'SUBSTRATE_PHOTO'
    | 'WATER_QUALITY';
  interface Photo {
    evidenceType: string;
    photoUrl: string;
  }
  interface Ctx {
    customer: OrderActor;
    provider: OrderProvider;
    order: DraftOrder;
  }

  const sql = (query: string, params: unknown[] = []) =>
    ctx.dataSource.query(query, params) as Promise<Record<string, any>[]>;
  const postOrder = (path: string, auth: Auth, body: object = {}) =>
    request(http).post(`${API}/orders/${path}`).set(auth).send(body);

  // Bản chụp gói KHÔNG có khoá monitoringCommitments = đơn đặt trước 13/12 (ngoài luật giám sát).
  const LEGACY_PLAN = {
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

  // Đưa 1 đơn DRAFT tới IN_CARE bằng API thật (ký, chuyển tiền, nhận cây, tiền bảo đảm).
  const driveToInCare = async (c: Ctx) => {
    const id = c.order.orderId;
    await postOrder(`${id}/submit`, c.customer.auth).expect(200);
    await postOrder(`${id}/negotiation/respond`, c.provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
    await postOrder(`${id}/agreement/sign`, c.customer.auth).expect(200);
    await postOrder(`${id}/agreement/sign`, c.provider.auth).expect(200);
    await seed.webhook(c.order.orderCode, c.order.amountDue).expect(200);
    await postOrder(`${id}/handover/start`, c.provider.auth).expect(201);
    for (const plantId of c.order.plantIds) {
      await postOrder(
        `${id}/handover/plants/${plantId}/assess`,
        c.provider.auth,
        {
          // Đơn theo luật giám sát → phiếu chấm 3 mức bắt buộc (17/12/2026); đơn cũ vẫn nhận checklist.
          checklist: { leaf: 'xanh' },
          leafCondition: 'GOOD',
          stemCondition: 'GOOD',
          rootCondition: 'GOOD',
          decision: 'ACCEPT',
          isHighRisk: false,
          photos: [{ photoUrl: 'https://example.com/in.jpg' }],
        },
      ).expect(201);
    }
    await postOrder(`${id}/handover/complete`, c.provider.auth).expect(200);
    await postOrder(`${id}/handover/confirm`, c.customer.auth).expect(200);
    await seed.paySecurityDeposit(id);
    const [row] = await sql('SELECT status FROM service_orders WHERE id = $1', [
      id,
    ]);
    expect(row.status).toBe('IN_CARE');
  };

  /**
   * Đơn seed (cây "Lan 1", "Lan 2"…) tới IN_CARE.
   * - mảng cam kết → bản chụp có khoá monitoringCommitments (đơn TRONG luật giám sát, kể cả mảng rỗng);
   * - 'LEGACY' → bản chụp thiếu khoá; 'NONE' → không có bản chụp.
   */
  const toInCare = async (
    commitments: Commitment[] | 'LEGACY' | 'NONE',
    plantCount = 2,
  ): Promise<Ctx> => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider, { plantCount });
    if (commitments !== 'NONE') {
      await sql(
        'UPDATE service_orders SET package_snapshot = $2 WHERE id = $1',
        [
          order.orderId,
          JSON.stringify(
            commitments === 'LEGACY'
              ? LEGACY_PLAN
              : { ...LEGACY_PLAN, monitoringCommitments: commitments },
          ),
        ],
      );
    }
    const c = { customer, provider, order };
    await driveToInCare(c);
    return c;
  };

  const vnMidnightToday = () =>
    Math.floor((Date.now() + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS;

  // Giả lập hôm nay là ngày chăm thứ `day` (nhận cây 00:00 giờ VN của (day − 1) ngày trước).
  const setCareDay = (orderId: string, day: number) => {
    const startedAt = new Date(vnMidnightToday() - (day - 1) * DAY_MS);
    return sql(
      `UPDATE service_orders SET care_started_at = $2, care_due_at = $3 WHERE id = $1`,
      [orderId, startedAt, new Date(startedAt.getTime() + 30 * DAY_MS)],
    );
  };

  // Link ảnh đúng Cloudinary của sàn (cloud "lancare"); đổi `version` / `ext` vẫn cùng public_id.
  const publicId = (id: string) => `lancare-hub/provider-documents/${id}`;
  const cdn = (id: string, version = 1765000000, ext = 'jpg') =>
    `https://res.cloudinary.com/${CLOUD}/image/upload/v${version}/${publicId(id)}.${ext}`;
  const shot = (evidenceType: string, id: string): Photo => ({
    evidenceType,
    photoUrl: cdn(id),
  });

  // Báo cáo kỳ: `photos(i)` = ảnh của cây thứ i (0, 1…) trong `plantIds`.
  const reportBody = (
    c: Ctx,
    photos: (index: number) => Photo[],
    extra: Record<string, unknown> = {},
    plantIds: string[] = c.order.plantIds,
  ) => ({
    serviceOrderId: c.order.orderId,
    airTemperature: 27.5,
    airHumidity: 72,
    lightIntensity: 18000,
    watered: true,
    waterAmountMl: 500,
    fertilized: false,
    ...extra,
    plants: plantIds.map((plantId, index) => ({
      plantId,
      substrateMoisture: 'MEDIUM',
      leafCondition: 'GOOD',
      rootCondition: 'NORMAL',
      stemCondition: 'GOOD',
      hasPestDisease: false,
      overallHealth: 'GOOD',
      leafCount: 6,
      photos: photos(index),
    })),
  });

  const submit = (c: Ctx, body: object, auth: Auth = c.provider.auth) =>
    request(http).post(`${API}/care-reports`).set(auth).send(body);

  // Mã kỳ theo đặc tả: HMAC-SHA256(secret, "<orderId>:<kỳ>") → 4 byte đầu % 10000, đệm 4 số.
  const expectedPeriodCode = (orderId: string, periodIndex: number) => {
    const secret =
      ctx.app
        .get(ConfigService)
        .get<string>('MONITORING_CODE_SECRET')
        ?.trim() || 'lancare-dev-monitoring-code-secret';
    const value =
      createHmac('sha256', secret)
        .update(`${orderId}:${periodIndex}`)
        .digest()
        .readUInt32BE(0) % 10_000;
    return String(value).padStart(4, '0');
  };

  const verifier = () => ctx.app.get(ReportPhotoVerifierService);

  // e2e chạy NODE_ENV=test → verifier tắt. Chỉ ép tên cloud để khoá ảnh = public_id (kiểm trùng / dùng lại).
  const useLancareCloud = () =>
    jest.spyOn(verifier(), 'cloudName').mockReturnValue(CLOUD);

  // Bật kiểm host + giờ tải như production, không gọi Cloudinary thật. Mặc định mọi ảnh "vừa tải lên".
  const enableVerifier = (
    uploadedAt: (ids: string[]) => Promise<Map<string, Date>> = (ids) =>
      Promise.resolve(new Map(ids.map((id) => [id, new Date()]))),
  ) => {
    jest.spyOn(verifier(), 'isEnabled').mockReturnValue(true);
    useLancareCloud();
    return jest.spyOn(verifier(), 'uploadedAt').mockImplementation(uploadedAt);
  };

  const reportCount = async (orderId: string) =>
    (
      await sql(
        'SELECT count(*)::int AS n FROM care_reports WHERE service_order_id = $1',
        [orderId],
      )
    )[0].n as number;

  interface CalendarReport {
    periodIndex: number;
    status: string;
    periodCode: string | null;
    reportId: string | null;
  }
  const calendar = async (orderId: string, auth: Auth) => {
    const res = await request(http)
      .get(`${API}/orders/${orderId}/care-calendar`)
      .set(auth)
      .expect(200);
    const body = res.body as {
      reportRequirements: Array<{
        code: string;
        label: string;
        scope: string;
        source: string;
      }>;
      days: Array<{ day: number; report: CalendarReport | null }>;
    };
    const reportOfDay = (day: number) =>
      body.days.find((d) => d.day === day)!.report!;
    return { ...body, reportOfDay };
  };

  const getReport = (reportId: string, auth: Auth) =>
    request(http).get(`${API}/care-reports/${reportId}`).set(auth);

  // ---------- Gói + đặt đơn thật ----------

  const packageBody = (
    monitoringCommitments?: unknown,
  ): Record<string, unknown> => ({
    name: 'Chăm Hồ điệp 30 ngày',
    description: 'Chăm Hồ điệp trong nhà lưới, báo cáo ảnh 7 ngày/lần',
    durationDays: 30,
    reportFrequencyDays: 7,
    maxPlants: 5,
    basePrice: 200000,
    careSchedule: [
      { category: 'WATERING', everyDays: 2, startDay: 1, detail: 'Tưới gốc' },
    ],
    inclusions: ['Tưới theo lộ trình'],
    acceptanceConditions: ['Cây không thối nhũn'],
    careEnvironment: LEGACY_PLAN.careEnvironment,
    customSpeciesNames: ['Lan rừng lạ'],
    committedMetrics: ['newShootCount', 'leafCount'],
    ...(monitoringCommitments === undefined ? {} : { monitoringCommitments }),
  });

  const putPackage = (provider: OrderProvider, body: object) =>
    request(http)
      .put(`${API}/providers/me/packages/${provider.packageId}`)
      .set(provider.auth)
      .send(body);

  const approvePackage = (packageId: string) =>
    sql(
      `UPDATE service_packages SET approval_status = 'APPROVED', is_active = true WHERE id = $1`,
      [packageId],
    );

  const publicCalendar = (packageId: string) =>
    request(http).get(`${API}/providers/packages/${packageId}/care-calendar`);

  const storedCommitments = async (packageId: string) =>
    (
      await sql(
        'SELECT monitoring_commitments FROM service_packages WHERE id = $1',
        [packageId],
      )
    )[0].monitoring_commitments as string[] | null;

  // Khách đủ điều kiện đặt đơn + vườn có toạ độ + bảng phí lấy cây (như order-care-plan.e2e-spec.ts).
  const readyToOrder = async (
    customer: OrderActor,
    provider: OrderProvider,
  ) => {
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
    await sql(
      'UPDATE provider_profiles SET gps_lat = $2, gps_lng = $3 WHERE id = $1',
      [provider.profileId, GARDEN.lat, GARDEN.lng],
    );
    await sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, 5, 100000, 0, true), (5, NULL, 100000, 10000, true)`,
    );
  };

  const placeOrder = (
    customer: OrderActor,
    provider: OrderProvider,
    plantNames: string[],
  ) =>
    request(http)
      .post(`${API}/orders`)
      .set(customer.auth)
      .send({
        servicePackageId: provider.packageId,
        scheduledPickupAt: new Date(Date.now() + 3 * DAY_MS).toISOString(),
        pickupGpsLat: HOME.lat,
        pickupGpsLng: HOME.lng,
        plants: plantNames.map((name) => ({ name })),
      });

  it('E1: vườn tick ROOT_PHOTO + WATER_QUALITY → lưu, gói về PENDING; lịch gói công khai có reportRequirements đúng thứ tự (hệ thống → cam kết → số đo); tick trùng / sai mã / quá 5 mục → 400', async () => {
    const provider = await seed.provider();

    // Gửi ngược thứ tự hằng để chắc reportRequirements tự xếp lại.
    const saved = await putPackage(
      provider,
      packageBody(['WATER_QUALITY', 'ROOT_PHOTO']),
    ).expect(200);
    expect(saved.body).toMatchObject({
      approvalStatus: 'PENDING',
      isActive: false,
    });
    expect([...(saved.body.monitoringCommitments as string[])].sort()).toEqual([
      'ROOT_PHOTO',
      'WATER_QUALITY',
    ]);
    expect([...(await storedCommitments(provider.packageId))!].sort()).toEqual([
      'ROOT_PHOTO',
      'WATER_QUALITY',
    ]);

    // Gói đang chờ duyệt → lịch công khai chưa xem được; vườn xem gói của mình vẫn thấy yêu cầu.
    await publicCalendar(provider.packageId).expect(404);

    await approvePackage(provider.packageId);
    const cal = await publicCalendar(provider.packageId).expect(200);
    const requirements = cal.body.reportRequirements as Array<{
      code: string;
      label: string;
      scope: string;
      source: string;
    }>;
    expect(
      requirements.map(({ code, scope, source }) => ({ code, scope, source })),
    ).toEqual([
      { code: 'OVERVIEW_PHOTO', scope: 'PLANT', source: 'SYSTEM' },
      { code: 'PLANT_CONDITION', scope: 'PLANT', source: 'SYSTEM' },
      { code: 'ENVIRONMENT', scope: 'REPORT', source: 'SYSTEM' },
      { code: 'ROOT_PHOTO', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'WATER_QUALITY', scope: 'REPORT', source: 'PACKAGE' },
      { code: 'leafCount', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'newShootCount', scope: 'PLANT', source: 'PACKAGE' },
    ]);
    for (const row of requirements) {
      expect(row.label).toEqual(expect.any(String));
      expect(row.label.length).toBeGreaterThan(0);
    }

    // Sai dữ liệu → 400, cột không đổi.
    await putPackage(
      provider,
      packageBody(['ROOT_PHOTO', 'ROOT_PHOTO']),
    ).expect(400);
    await putPackage(provider, packageBody(['FLOWER_PHOTO'])).expect(400);
    await putPackage(
      provider,
      packageBody([
        'LEAF_PHOTO',
        'STEM_PHOTO',
        'ROOT_PHOTO',
        'SUBSTRATE_PHOTO',
        'WATER_QUALITY',
        'LEAF_PHOTO',
      ]),
    ).expect(400);
    await putPackage(provider, packageBody('ROOT_PHOTO')).expect(400);
    expect([...(await storedCommitments(provider.packageId))!].sort()).toEqual([
      'ROOT_PHOTO',
      'WATER_QUALITY',
    ]);

    // Tick đủ 5 mục → nhận; form cũ không gửi khoá → ghi [] (lịch chỉ còn bộ hệ thống + số đo).
    await putPackage(
      provider,
      packageBody([
        'LEAF_PHOTO',
        'STEM_PHOTO',
        'ROOT_PHOTO',
        'SUBSTRATE_PHOTO',
        'WATER_QUALITY',
      ]),
    ).expect(200);
    await approvePackage(provider.packageId);
    const full = await publicCalendar(provider.packageId).expect(200);
    expect(
      (full.body.reportRequirements as Array<{ code: string }>).map(
        (row) => row.code,
      ),
    ).toEqual([
      'OVERVIEW_PHOTO',
      'PLANT_CONDITION',
      'ENVIRONMENT',
      'LEAF_PHOTO',
      'STEM_PHOTO',
      'ROOT_PHOTO',
      'SUBSTRATE_PHOTO',
      'WATER_QUALITY',
      'leafCount',
      'newShootCount',
    ]);

    await putPackage(provider, packageBody()).expect(200);
    expect(await storedCommitments(provider.packageId)).toEqual([]);
    await approvePackage(provider.packageId);
    const none = await publicCalendar(provider.packageId).expect(200);
    expect(
      (none.body.reportRequirements as Array<{ code: string }>).map(
        (row) => row.code,
      ),
    ).toEqual([
      'OVERVIEW_PHOTO',
      'PLANT_CONDITION',
      'ENVIRONMENT',
      'leafCount',
      'newShootCount',
    ]);
  });

  it('E1b: POST tạo gói mới kèm cam kết → 201 PENDING, lưu cột monitoring_commitments', async () => {
    const provider = await seed.provider();
    const created = await request(http)
      .post(`${API}/providers/me/packages`)
      .set(provider.auth)
      .send({
        ...packageBody(['SUBSTRATE_PHOTO']),
        name: 'Gói có ảnh giá thể',
      })
      .expect(201);
    expect(created.body).toMatchObject({
      approvalStatus: 'PENDING',
      monitoringCommitments: ['SUBSTRATE_PHOTO'],
    });
    expect(await storedCommitments(created.body.id as string)).toEqual([
      'SUBSTRATE_PHOTO',
    ]);
  });

  it('E2: POST /orders thật → bản chụp đơn có monitoringCommitments, mỗi cây 1 thẻ chậu LC-XXXX khác nhau; đi tới IN_CARE, nộp kỳ 1 → báo cáo + lịch đơn mang đúng thẻ chậu, mã kỳ, yêu cầu của gói', async () => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    await readyToOrder(customer, provider);
    await putPackage(
      provider,
      packageBody(['ROOT_PHOTO', 'WATER_QUALITY']),
    ).expect(200);
    await approvePackage(provider.packageId);

    const names = ['Lan A', 'Lan B', 'Lan C', 'Lan D', 'Lan E'];
    const created = await placeOrder(customer, provider, names).expect(201);
    const orderId = (created.body as { id: string }).id;

    const [row] = await sql(
      `SELECT order_code, provisional_total, pickup_fee_snapshot, package_snapshot
         FROM service_orders WHERE id = $1`,
      [orderId],
    );
    expect(
      [...(row.package_snapshot.monitoringCommitments as string[])].sort(),
    ).toEqual(['ROOT_PHOTO', 'WATER_QUALITY']);

    // Chi tiết đơn của khách: 5 cây, 5 thẻ chậu đúng bảng chữ, không trùng — khớp cột plants.tag_code.
    const detail = await request(http)
      .get(`${API}/orders/${orderId}`)
      .set(customer.auth)
      .expect(200);
    const plants = detail.body.plants as Array<{
      id: string;
      name: string;
      tagCode: string;
    }>;
    expect(plants).toHaveLength(5);
    for (const plant of plants) {
      expect(plant.tagCode).toMatch(TAG_CODE);
    }
    expect(new Set(plants.map((plant) => plant.tagCode)).size).toBe(5);
    const dbPlants = await sql(
      'SELECT id, tag_code FROM plants WHERE service_order_id = $1',
      [orderId],
    );
    const tagOf = new Map(dbPlants.map((p) => [p.id as string, p.tag_code]));
    for (const plant of plants) {
      expect(tagOf.get(plant.id)).toBe(plant.tagCode);
    }
    // Đi tiếp tới IN_CARE (ảnh ban đầu thêm bằng SQL — không thuộc phạm vi bài này).
    for (const plant of plants) {
      await sql(
        'INSERT INTO initial_photos (plant_id, photo_url) VALUES ($1, $2)',
        [plant.id, 'https://example.com/ban-dau.jpg'],
      );
    }
    const provisional = Number(row.provisional_total);
    const c: Ctx = {
      customer,
      provider,
      order: {
        orderId,
        orderCode: row.order_code as string,
        plantIds: plants.map((plant) => plant.id),
        customerFee: String((provisional * 6) / 100),
        amountDue: String(
          provisional +
            (provisional * 6) / 100 +
            Number(row.pickup_fee_snapshot),
        ),
      },
    };
    await driveToInCare(c);
    await setCareDay(orderId, 7);
    // Vườn của đơn cũng thấy thẻ chậu (đơn DRAFT vườn chưa xem được → kiểm sau khi vào IN_CARE).
    const providerDetail = await request(http)
      .get(`${API}/orders/${orderId}`)
      .set(provider.auth)
      .expect(200);
    expect(
      (providerDetail.body.plants as Array<{ tagCode: string }>)
        .map((plant) => plant.tagCode)
        .sort(),
    ).toEqual(plants.map((plant) => plant.tagCode).sort());

    const cal = await calendar(orderId, customer.auth);
    expect(cal.reportRequirements.map((r) => r.code)).toEqual([
      'OVERVIEW_PHOTO',
      'PLANT_CONDITION',
      'ENVIRONMENT',
      'ROOT_PHOTO',
      'WATER_QUALITY',
      'leafCount',
      'newShootCount',
    ]);
    expect(cal.reportOfDay(7)).toMatchObject({
      status: 'OPEN',
      periodCode: expectedPeriodCode(orderId, 1),
    });

    const ok = await submit(
      c,
      reportBody(
        c,
        (i) => [shot('OVERVIEW', `e2-o${i}`), shot('ROOT', `e2-r${i}`)],
        { waterPh: 6.2, waterEc: 1.1 },
      ),
    );
    // Gói cam kết thêm newShootCount → thiếu thì bị chặn như luật cũ.
    expect(ok.status).toBe(400);
    expect(ok.body.message).toBe('REPORT_METRIC_REQUIRED');

    const body = reportBody(
      c,
      (i) => [shot('OVERVIEW', `e2-o${i}`), shot('ROOT', `e2-r${i}`)],
      { waterPh: 6.2, waterEc: 1.1 },
    );
    for (const plant of body.plants) {
      Object.assign(plant, { newShootCount: 1 });
    }
    const done = await submit(c, body).expect(201);
    expect(done.body).toMatchObject({
      periodIndex: 1,
      periodCode: expectedPeriodCode(orderId, 1),
    });

    const report = await getReport(
      done.body.id as string,
      customer.auth,
    ).expect(200);
    expect(
      (
        report.body.plants as Array<{
          plant: { id: string; name: string; tagCode: string };
        }>
      ).map((entry) => [entry.plant.name, entry.plant.tagCode]),
    ).toEqual(
      [...plants]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((plant) => [plant.name, plant.tagCode]),
    );
  });

  it('E3: cam kết ảnh rễ + pH/EC — thiếu ảnh rễ → 400 chỉ đúng cây thiếu; thiếu EC → 400 dòng cả báo cáo; thiếu cả hai → rễ trước, nước sau; đủ → 201 và lưu period_code', async () => {
    const c = await toInCare(['ROOT_PHOTO', 'WATER_QUALITY']);
    const id = c.order.orderId;
    const [, plantB] = c.order.plantIds;
    await setCareDay(id, 7);

    const full = (i: number) => [
      shot('OVERVIEW', `e3-o${i}`),
      shot('ROOT', `e3-r${i}`),
    ];
    const bNoRoot = (i: number) =>
      i === 0 ? full(i) : [shot('OVERVIEW', `e3-o${i}`), shot('LEAF', 'e3-l')];
    const water = { waterPh: 6.2, waterEc: 1.1 };

    const noRoot = await submit(c, reportBody(c, bNoRoot, water)).expect(400);
    expect(noRoot.body).toMatchObject({
      message: 'REPORT_COMMITMENT_MISSING',
      details: [{ item: 'ROOT_PHOTO', plantId: plantB, plantName: 'Lan 2' }],
    });
    expect(noRoot.body.details).toHaveLength(1);

    const noEc = await submit(c, reportBody(c, full, { waterPh: 6.2 })).expect(
      400,
    );
    expect(noEc.body.message).toBe('REPORT_COMMITMENT_MISSING');
    expect(noEc.body.details).toEqual([
      {
        item: 'WATER_QUALITY',
        plantId: null,
        plantName: null,
        source: 'PACKAGE',
      },
    ]);

    const noPh = await submit(c, reportBody(c, full, { waterEc: 1.1 })).expect(
      400,
    );
    expect(noPh.body.details).toEqual([
      {
        item: 'WATER_QUALITY',
        plantId: null,
        plantName: null,
        source: 'PACKAGE',
      },
    ]);

    const both = await submit(c, reportBody(c, bNoRoot)).expect(400);
    expect(both.body.details).toEqual([
      {
        item: 'ROOT_PHOTO',
        plantId: plantB,
        plantName: 'Lan 2',
        source: 'PACKAGE',
      },
      {
        item: 'WATER_QUALITY',
        plantId: null,
        plantName: null,
        source: 'PACKAGE',
      },
    ]);
    expect(await reportCount(id)).toBe(0);

    const ok = await submit(c, reportBody(c, full, water)).expect(201);
    const code = expectedPeriodCode(id, 1);
    expect(code).toMatch(/^\d{4}$/);
    expect(ok.body).toMatchObject({ periodIndex: 1, periodCode: code });
    const [saved] = await sql(
      'SELECT period_code, period_index FROM care_reports WHERE id = $1',
      [ok.body.id as string],
    );
    expect(saved).toEqual({ period_code: code, period_index: 1 });
  });

  it('E3b: cây gắn cờ rủi ro [ROOT] (gói không cam kết ảnh rễ) → kỳ nào cũng phải có ảnh cận rễ của cây đó: thiếu → 400 nguồn RISK_FLAG; đủ → 201, bảng đối chiếu có dòng RISK_FLAG', async () => {
    const c = await toInCare([]);
    const id = c.order.orderId;
    const [plantA] = c.order.plantIds;
    // Giả như lúc nhận vườn gắn cờ cây A, ghi bộ phận Rễ.
    await sql(
      `UPDATE plants SET handover_decision = 'ACCEPT_HIGH_RISK', is_high_risk = true, risk_parts = '{ROOT}'
        WHERE id = $1`,
      [plantA],
    );
    await setCareDay(id, 7);

    const overviewOnly = (i: number) => [shot('OVERVIEW', `e3b-o${i}`)];
    const missing = await submit(c, reportBody(c, overviewOnly)).expect(400);
    expect(missing.body).toMatchObject({
      message: 'REPORT_COMMITMENT_MISSING',
    });
    expect(missing.body.details).toEqual([
      {
        item: 'ROOT_PHOTO',
        plantId: plantA,
        plantName: 'Lan 1',
        source: 'RISK_FLAG',
      },
    ]);

    const withRoot = (i: number) =>
      i === 0
        ? [shot('OVERVIEW', 'e3b-o0'), shot('ROOT', 'e3b-r0')]
        : overviewOnly(i);
    const ok = await submit(c, reportBody(c, withRoot)).expect(201);
    const report = await getReport(
      ok.body.id as string,
      c.customer.auth,
    ).expect(200);
    expect(report.body.commitmentCheck).toEqual([
      {
        code: 'ROOT_PHOTO',
        label: expect.stringContaining('cây gắn cờ rủi ro'),
        plantId: plantA,
        plantName: 'Lan 1',
        met: true,
        source: 'RISK_FLAG',
      },
    ]);
  });

  it('E4: 2 link trùng trong 1 báo cáo → REPORT_PHOTO_DUPLICATE (kể cả 2 cây, kể cả khác version / đuôi); dùng lại ảnh kỳ 1 ở kỳ 2 → REPORT_PHOTO_REUSED (đổi version / đuôi không lách được); ảnh mới → 201', async () => {
    // Đơn trong luật nhưng gói không tick gì → trùng / dùng lại vẫn kiểm.
    const c = await toInCare([]);
    const id = c.order.orderId;
    useLancareCloud();
    await setCareDay(id, 7);

    // (a) 2 cây chung 1 link.
    const same = cdn('e4-chung');
    const twoPlants = await submit(
      c,
      reportBody(c, () => [{ evidenceType: 'OVERVIEW', photoUrl: same }]),
    ).expect(400);
    expect(twoPlants.body.message).toBe('REPORT_PHOTO_DUPLICATE');
    expect(new Set(twoPlants.body.photoUrls as string[])).toEqual(
      new Set([same]),
    );

    // (b) 1 cây dùng 1 link cho 2 loại ảnh.
    const onePlant = await submit(
      c,
      reportBody(c, (i) =>
        i === 0
          ? [
              { evidenceType: 'OVERVIEW', photoUrl: cdn('e4-a') },
              { evidenceType: 'LEAF', photoUrl: cdn('e4-a') },
            ]
          : [shot('OVERVIEW', 'e4-b')],
      ),
    ).expect(400);
    expect(onePlant.body.message).toBe('REPORT_PHOTO_DUPLICATE');
    expect(new Set(onePlant.body.photoUrls as string[])).toEqual(
      new Set([cdn('e4-a')]),
    );

    // (c) cùng public_id, khác version và đuôi → vẫn là 1 ảnh.
    const variant = cdn('e4-a', 1765999999, 'PNG');
    const sameId = await submit(
      c,
      reportBody(c, (i) => [
        { evidenceType: 'OVERVIEW', photoUrl: i === 0 ? cdn('e4-a') : variant },
      ]),
    ).expect(400);
    expect(sameId.body.message).toBe('REPORT_PHOTO_DUPLICATE');
    expect(new Set(sameId.body.photoUrls as string[])).toEqual(
      new Set([cdn('e4-a'), variant]),
    );

    // (d) link ngoài Cloudinary của sàn: khoá = chính link → trùng nguyên văn vẫn bị bắt.
    const outside = await submit(
      c,
      reportBody(c, () => [
        { evidenceType: 'OVERVIEW', photoUrl: 'https://example.com/o.jpg' },
      ]),
    ).expect(400);
    expect(outside.body.message).toBe('REPORT_PHOTO_DUPLICATE');
    expect(await reportCount(id)).toBe(0);

    // Kỳ 1 hợp lệ.
    await submit(
      c,
      reportBody(c, (i) => [shot('OVERVIEW', i === 0 ? 'e4-a' : 'e4-b')]),
    ).expect(201);

    // Kỳ 2 (ngày 14).
    await setCareDay(id, 14);
    const reused = await submit(
      c,
      reportBody(c, (i) => [shot('OVERVIEW', i === 0 ? 'e4-a' : 'e4-moi')]),
    ).expect(400);
    expect(reused.body).toEqual(
      expect.objectContaining({
        message: 'REPORT_PHOTO_REUSED',
        photoUrls: [cdn('e4-a')],
      }),
    );

    // Ảnh cây 2 kỳ 1 đem sang cây 1 kỳ 2, đổi version + đuôi → vẫn bị bắt, chỉ đúng tấm đó.
    const disguised = cdn('e4-b', 1766000001, 'webp');
    const reusedVariant = await submit(
      c,
      reportBody(c, (i) => [
        {
          evidenceType: 'OVERVIEW',
          photoUrl: i === 0 ? disguised : cdn('e4-moi'),
        },
      ]),
    ).expect(400);
    expect(reusedVariant.body).toEqual(
      expect.objectContaining({
        message: 'REPORT_PHOTO_REUSED',
        photoUrls: [disguised],
      }),
    );
    expect(await reportCount(id)).toBe(1);

    const ok = await submit(
      c,
      reportBody(c, (i) => [shot('OVERVIEW', `e4-ky2-${i}`)]),
    ).expect(201);
    expect(ok.body).toMatchObject({
      periodIndex: 2,
      periodCode: expectedPeriodCode(id, 2),
    });
  });

  it('E5: verifier bật — link cloud khác / có query / có transformation → REPORT_PHOTO_HOST_NOT_ALLOWED (không hỏi Cloudinary); id vắng → REPORT_PHOTO_NOT_FOUND; Cloudinary lỗi → 503; tải trước lúc mở cửa sổ 1 giây → 400; đúng mốc mở → 201', async () => {
    const c = await toInCare([]);
    const id = c.order.orderId;
    await setCareDay(id, 7);
    // Hôm nay ngày 7 → cửa sổ kỳ 1 mở 00:00 giờ VN ngày 6 = 00:00 hôm qua.
    const windowOpenAt = new Date(vnMidnightToday() - DAY_MS);
    const good = (i: number) => [shot('OVERVIEW', `e5-${i}`)];

    // Host sai: không tốn lượt hỏi Cloudinary.
    const uploadedAt = enableVerifier();
    const otherCloud =
      'https://res.cloudinary.com/vuon-khac/image/upload/v1765000000/lancare-hub/provider-documents/e5-x.jpg';
    const withQuery = `${cdn('e5-q')}?a=1`;
    const transformed = `https://res.cloudinary.com/${CLOUD}/image/upload/c_scale,w_100/${publicId('e5-t')}.jpg`;
    for (const bad of [
      otherCloud,
      withQuery,
      transformed,
      'https://example.com/anh.jpg',
    ]) {
      const res = await submit(
        c,
        reportBody(c, (i) =>
          i === 0 ? [{ evidenceType: 'OVERVIEW', photoUrl: bad }] : good(i),
        ),
      ).expect(400);
      expect(res.body).toEqual(
        expect.objectContaining({
          message: 'REPORT_PHOTO_HOST_NOT_ALLOWED',
          photoUrls: [bad],
        }),
      );
    }
    expect(uploadedAt).not.toHaveBeenCalled();

    // Cloudinary không có ảnh của cây 2.
    uploadedAt.mockImplementation((ids) =>
      Promise.resolve(
        new Map(
          ids
            .filter((key) => key !== publicId('e5-1'))
            .map((key) => [key, new Date()]),
        ),
      ),
    );
    const missing = await submit(c, reportBody(c, good)).expect(400);
    expect(missing.body).toEqual(
      expect.objectContaining({
        message: 'REPORT_PHOTO_NOT_FOUND',
        photoUrls: [cdn('e5-1')],
      }),
    );
    expect(uploadedAt).toHaveBeenCalledTimes(1);
    expect([...uploadedAt.mock.calls[0][0]].sort()).toEqual([
      publicId('e5-0'),
      publicId('e5-1'),
    ]);

    // Cloudinary lỗi → 503, không ghi báo cáo.
    uploadedAt.mockRejectedValue(
      new ServiceUnavailableException('PHOTO_VERIFICATION_UNAVAILABLE'),
    );
    const down = await submit(c, reportBody(c, good)).expect(503);
    expect(down.body.message).toBe('PHOTO_VERIFICATION_UNAVAILABLE');
    expect(await reportCount(id)).toBe(0);

    // Ảnh cây 1 tải lên 1 giây trước lúc mở cửa sổ.
    const tooEarly = new Date(windowOpenAt.getTime() - 1000);
    uploadedAt.mockImplementation((ids) =>
      Promise.resolve(
        new Map(
          ids.map((key) => [
            key,
            key === publicId('e5-0') ? tooEarly : new Date(),
          ]),
        ),
      ),
    );
    const early = await submit(c, reportBody(c, good)).expect(400);
    expect(early.body).toEqual(
      expect.objectContaining({
        message: 'REPORT_PHOTO_UPLOADED_BEFORE_WINDOW',
        details: [
          {
            photoUrl: cdn('e5-0'),
            uploadedAt: tooEarly.toISOString(),
            windowOpenAt: windowOpenAt.toISOString(),
          },
        ],
      }),
    );
    expect(await reportCount(id)).toBe(0);

    // Đúng bằng mốc mở cửa sổ là hợp lệ.
    uploadedAt.mockImplementation((ids) =>
      Promise.resolve(new Map(ids.map((key) => [key, windowOpenAt]))),
    );
    const ok = await submit(c, reportBody(c, good)).expect(201);
    expect(ok.body).toMatchObject({ periodIndex: 1 });
    expect(await reportCount(id)).toBe(1);
  });

  it('E6: lịch đơn — mã kỳ null khi chưa mở, có khi OPEN / SUBMITTED; báo cáo có periodCode (đọc từ cột), commitmentCheck theo thứ tự hằng rồi tên cây, thẻ chậu; khách khác / vườn khác → 404', async () => {
    // Lưu ngược thứ tự để chắc bảng đối chiếu xếp theo hằng (LEAF trước WATER).
    const c = await toInCare(['WATER_QUALITY', 'LEAF_PHOTO']);
    const id = c.order.orderId;
    const [plantA, plantB] = c.order.plantIds;
    await sql(`UPDATE plants SET tag_code = 'LC-AB23' WHERE id = $1`, [plantA]);
    await sql(`UPDATE plants SET tag_code = 'LC-XY89' WHERE id = $1`, [plantB]);
    const code1 = expectedPeriodCode(id, 1);

    // Ngày 3: kỳ 1 chưa mở → không lộ mã kỳ nào.
    await setCareDay(id, 3);
    const before = await calendar(id, c.provider.auth);
    expect(before.reportOfDay(7)).toMatchObject({
      status: 'UPCOMING',
      periodCode: null,
    });
    expect(
      before.days.every((d) => d.report === null || !d.report.periodCode),
    ).toBe(true);
    expect(before.reportRequirements.map((r) => r.code)).toEqual([
      'OVERVIEW_PHOTO',
      'PLANT_CONDITION',
      'ENVIRONMENT',
      'LEAF_PHOTO',
      'WATER_QUALITY',
      'leafCount',
    ]);

    // Ngày 6: cửa sổ kỳ 1 mở → vườn và khách đều thấy mã kỳ 1, kỳ 2 vẫn null.
    await setCareDay(id, 6);
    for (const auth of [c.provider.auth, c.customer.auth]) {
      const open = await calendar(id, auth);
      expect(open.reportOfDay(7)).toMatchObject({
        periodIndex: 1,
        status: 'OPEN',
        periodCode: code1,
      });
      expect(open.reportOfDay(14)).toMatchObject({
        status: 'UPCOMING',
        periodCode: null,
      });
    }

    const done = await submit(
      c,
      reportBody(
        c,
        (i) => [shot('OVERVIEW', `e6-o${i}`), shot('LEAF', `e6-l${i}`)],
        { waterPh: 6.2, waterEc: 1.1 },
      ),
    ).expect(201);
    const reportId = done.body.id as string;
    expect(done.body.periodCode).toBe(code1);

    const after = await calendar(id, c.customer.auth);
    expect(after.reportOfDay(7)).toMatchObject({
      status: 'SUBMITTED',
      reportId,
      periodCode: code1,
    });

    for (const auth of [c.customer.auth, c.provider.auth]) {
      const report = await getReport(reportId, auth).expect(200);
      expect(report.body.periodCode).toBe(code1);
      expect(report.body.commitmentCheck).toEqual([
        {
          code: 'LEAF_PHOTO',
          label: expect.any(String),
          plantId: plantA,
          plantName: 'Lan 1',
          met: true,
          source: 'PACKAGE',
        },
        {
          code: 'LEAF_PHOTO',
          label: expect.any(String),
          plantId: plantB,
          plantName: 'Lan 2',
          met: true,
          source: 'PACKAGE',
        },
        {
          code: 'WATER_QUALITY',
          label: expect.any(String),
          plantId: null,
          plantName: null,
          met: true,
          source: 'PACKAGE',
        },
      ]);
      expect(
        (
          report.body.plants as Array<{
            plant: { id: string; name: string; tagCode: string };
          }>
        ).map((entry) => entry.plant),
      ).toEqual([
        expect.objectContaining({
          id: plantA,
          name: 'Lan 1',
          tagCode: 'LC-AB23',
        }),
        expect.objectContaining({
          id: plantB,
          name: 'Lan 2',
          tagCode: 'LC-XY89',
        }),
      ]);
    }

    // Danh sách báo cáo của đơn cũng mang các trường mới.
    const list = await request(http)
      .get(`${API}/care-reports`)
      .query({ serviceOrderId: id })
      .set(c.customer.auth)
      .expect(200);
    const mine = (list.body.data as Array<Record<string, unknown>>).find(
      (r) => r.id === reportId,
    );
    expect(mine).toBeDefined();
    expect(mine!.periodCode).toBe(code1);
    expect(mine!.commitmentCheck).toHaveLength(3);

    // Mã kỳ của báo cáo đọc từ cột period_code (đổi secret không làm lệch); mục thiếu → met false.
    await sql(
      `UPDATE care_reports SET period_code = '0007', water_ec = NULL WHERE id = $1`,
      [reportId],
    );
    await sql(
      `DELETE FROM care_report_evidence e USING care_report_plants p
        WHERE p.id = e.care_report_plant_id AND p.care_report_id = $1
          AND p.plant_id = $2 AND e.evidence_type = 'LEAF'`,
      [reportId, plantB],
    );
    const changed = await getReport(reportId, c.customer.auth).expect(200);
    expect(changed.body.periodCode).toBe('0007');
    expect(
      (
        changed.body.commitmentCheck as Array<{
          code: string;
          plantId: string | null;
          met: boolean;
        }>
      ).map(({ code, plantId, met }) => ({ code, plantId, met })),
    ).toEqual([
      { code: 'LEAF_PHOTO', plantId: plantA, met: true },
      { code: 'LEAF_PHOTO', plantId: plantB, met: false },
      { code: 'WATER_QUALITY', plantId: null, met: false },
    ]);

    // Người ngoài đơn.
    const otherCustomer = await seed.customer();
    const otherProvider = await seed.provider();
    for (const auth of [otherCustomer.auth, otherProvider.auth]) {
      await request(http)
        .get(`${API}/orders/${id}/care-calendar`)
        .set(auth)
        .expect(404);
      await getReport(reportId, auth).expect(404);
    }
  });

  it('E7: đơn không bản chụp + đơn bản chụp thiếu khoá cam kết → nộp như cũ: 2 cây chung link, dùng lại link kỳ trước, link ngoài Cloudinary đều 201; không hỏi verifier; periodCode / commitmentCheck null', async () => {
    const uploadedAt = enableVerifier();
    const sameLink = () => [
      {
        evidenceType: 'OVERVIEW',
        photoUrl: 'https://example.com/overview.jpg',
      },
    ];
    const expectLegacy = async (c: Ctx, reportId: string) => {
      const [row] = await sql(
        'SELECT period_code FROM care_reports WHERE id = $1',
        [reportId],
      );
      expect(row.period_code).toBeNull();
      const report = await getReport(reportId, c.customer.auth).expect(200);
      expect(report.body.periodCode).toBeNull();
      expect(report.body.commitmentCheck).toBeNull();
      const cal = await calendar(c.order.orderId, c.customer.auth);
      expect(
        cal.days.every(
          (d) => d.report === null || d.report.periodCode === null,
        ),
      ).toBe(true);
    };

    // (a) Bản chụp thiếu khoá monitoringCommitments (đơn đặt trước 13/12).
    const legacy = await toInCare('LEGACY');
    await setCareDay(legacy.order.orderId, 7);
    const first = await submit(legacy, reportBody(legacy, sameLink)).expect(
      201,
    );
    expect(first.body).toMatchObject({ periodIndex: 1, periodCode: null });
    await expectLegacy(legacy, first.body.id as string);
    await setCareDay(legacy.order.orderId, 14);
    const second = await submit(legacy, reportBody(legacy, sameLink)).expect(
      201,
    );
    expect(second.body).toMatchObject({ periodIndex: 2, periodCode: null });

    // (b) Không có bản chụp gói: luật cũ, kỳ kế tiếp theo số đã nộp.
    const plain = await toInCare('NONE');
    const old = await submit(plain, reportBody(plain, sameLink)).expect(201);
    expect(old.body).toMatchObject({ periodIndex: 1, periodCode: null });
    await expectLegacy(plain, old.body.id as string);

    expect(uploadedAt).not.toHaveBeenCalled();
  });

  it('E9: cam kết giá thể + rễ + pH/EC — ảnh SUBSTRATE ghi thật xuống Postgres (CHECK _v2), đọc lại có evidenceType SUBSTRATE; waterPh 0 + waterEc 0 hợp lệ; ảnh giá thể không thay ảnh cận khi có sâu bệnh', async () => {
    const c = await toInCare([
      'SUBSTRATE_PHOTO',
      'ROOT_PHOTO',
      'WATER_QUALITY',
    ]);
    const id = c.order.orderId;
    await setCareDay(id, 7);

    const checks = await sql(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'care_report_evidence'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%evidence_type%'`,
    );
    expect(checks.map((row) => row.conname)).toEqual([
      'CHK_care_report_evidence_type_v2',
    ]);
    expect(checks[0].def).toContain('SUBSTRATE');

    const photos = (i: number) => [
      shot('OVERVIEW', `e9-o${i}`),
      shot('ROOT', `e9-r${i}`),
      shot('SUBSTRATE', `e9-s${i}`),
    ];

    // Thiếu ảnh giá thể của cây 1 → chặn, chỉ đúng mục đó.
    const noSubstrate = await submit(
      c,
      reportBody(c, (i) => (i === 0 ? photos(i).slice(0, 2) : photos(i)), {
        waterPh: 0,
        waterEc: 0,
      }),
    ).expect(400);
    expect(noSubstrate.body.details).toEqual([
      {
        item: 'SUBSTRATE_PHOTO',
        plantId: c.order.plantIds[0],
        plantName: 'Lan 1',
        source: 'PACKAGE',
      },
    ]);

    // Có sâu bệnh mà chỉ có toàn cảnh + giá thể → vẫn thiếu ảnh cận (luật cũ, kiểm trước luật mới).
    const pestBody = reportBody(
      c,
      (i) => [shot('OVERVIEW', `e9-o${i}`), shot('SUBSTRATE', `e9-s${i}`)],
      { waterPh: 0, waterEc: 0 },
    );
    Object.assign(pestBody.plants[0], { hasPestDisease: true });
    const pest = await submit(c, pestBody).expect(400);
    expect(pest.body.message).toBe('PLANT_PHOTO_REQUIRED');

    // Nước RO: pH 0, EC 0 vẫn là "có đo".
    const ok = await submit(
      c,
      reportBody(c, photos, { waterPh: 0, waterEc: 0 }),
    ).expect(201);
    const reportId = ok.body.id as string;

    const rows = await sql(
      `SELECT e.evidence_type, e.photo_url
         FROM care_report_evidence e
         JOIN care_report_plants p ON p.id = e.care_report_plant_id
        WHERE p.care_report_id = $1 AND e.evidence_type = 'SUBSTRATE'
        ORDER BY e.photo_url`,
      [reportId],
    );
    expect(rows).toEqual([
      { evidence_type: 'SUBSTRATE', photo_url: cdn('e9-s0') },
      { evidence_type: 'SUBSTRATE', photo_url: cdn('e9-s1') },
    ]);

    const report = await getReport(reportId, c.customer.auth).expect(200);
    for (const entry of report.body.plants as Array<{
      photos: Array<{ evidenceType: string }>;
    }>) {
      expect(entry.photos.map((photo) => photo.evidenceType).sort()).toEqual([
        'OVERVIEW',
        'ROOT',
        'SUBSTRATE',
      ]);
    }
    expect(Number(report.body.waterPh)).toBe(0);
    expect(Number(report.body.waterEc)).toBe(0);
    expect(
      (
        report.body.commitmentCheck as Array<{ code: string; met: boolean }>
      ).map(({ code, met }) => [code, met]),
    ).toEqual([
      ['ROOT_PHOTO', true],
      ['ROOT_PHOTO', true],
      ['SUBSTRATE_PHOTO', true],
      ['SUBSTRATE_PHOTO', true],
      ['WATER_QUALITY', true],
    ]);
  });

  it('E10: cây bị từ chối lúc nhận không bị đòi ảnh cam kết; lịch: kỳ SUBMITTED / OPEN có mã, MISSED / UPCOMING null', async () => {
    const c = await toInCare(['ROOT_PHOTO'], 3);
    const id = c.order.orderId;
    const [plantA, plantB, rejected] = c.order.plantIds;
    await sql(`UPDATE plants SET handover_decision = 'REJECT' WHERE id = $1`, [
      rejected,
    ]);
    const inCare = [plantA, plantB];
    await setCareDay(id, 7);

    // Thiếu ảnh rễ cây 2 → chỉ đòi cây 2 (đang chăm), không nhắc cây bị từ chối.
    const gap = await submit(
      c,
      reportBody(
        c,
        (i) =>
          i === 0
            ? [shot('OVERVIEW', 'e10-o0'), shot('ROOT', 'e10-r0')]
            : [shot('OVERVIEW', 'e10-o1')],
        {},
        inCare,
      ),
    ).expect(400);
    expect(gap.body).toMatchObject({ message: 'REPORT_COMMITMENT_MISSING' });
    expect(gap.body.details).toEqual([
      {
        item: 'ROOT_PHOTO',
        plantId: plantB,
        plantName: 'Lan 2',
        source: 'PACKAGE',
      },
    ]);

    // Gửi kèm cả cây bị từ chối → sai danh sách cây (luật cũ).
    const withRejected = await submit(
      c,
      reportBody(c, (i) => [
        shot('OVERVIEW', `e10-o${i}`),
        shot('ROOT', `e10-r${i}`),
      ]),
    ).expect(400);
    expect(withRejected.body.message).toBe('REPORT_PLANTS_MISMATCH');

    // Chỉ 2 cây đang chăm, đủ ảnh rễ → 201.
    const ok = await submit(
      c,
      reportBody(
        c,
        (i) => [shot('OVERVIEW', `e10-o${i}`), shot('ROOT', `e10-r${i}`)],
        {},
        inCare,
      ),
    ).expect(201);
    const report = await getReport(
      ok.body.id as string,
      c.customer.auth,
    ).expect(200);
    expect(
      (
        report.body.commitmentCheck as Array<{
          code: string;
          plantId: string;
          met: boolean;
        }>
      ).map(({ code, plantId, met }) => ({ code, plantId, met })),
    ).toEqual([
      { code: 'ROOT_PHOTO', plantId: plantA, met: true },
      { code: 'ROOT_PHOTO', plantId: plantB, met: true },
    ]);

    // Ngày 16: kỳ 1 đã nộp (có mã), kỳ 2 (13–15) bỏ lỡ, kỳ 3 chưa mở.
    await setCareDay(id, 16);
    const day16 = await calendar(id, c.customer.auth);
    expect(day16.reportOfDay(7)).toMatchObject({
      status: 'SUBMITTED',
      periodCode: expectedPeriodCode(id, 1),
    });
    expect(day16.reportOfDay(14)).toMatchObject({
      status: 'MISSED',
      periodCode: null,
    });
    expect(day16.reportOfDay(21)).toMatchObject({
      status: 'UPCOMING',
      periodCode: null,
    });

    // Ngày 20: cửa sổ kỳ 3 (20–22) mở → lộ mã kỳ 3, khác kỳ đã bỏ lỡ vẫn null.
    await setCareDay(id, 20);
    const day20 = await calendar(id, c.provider.auth);
    expect(day20.reportOfDay(21)).toMatchObject({
      periodIndex: 3,
      status: 'OPEN',
      periodCode: expectedPeriodCode(id, 3),
    });
    expect(day20.reportOfDay(14).periodCode).toBeNull();
    expect(day20.reportOfDay(28).periodCode).toBeNull();
  });

  it('E10b: khách lấy cây sớm ngày 7 — kỳ 1 đang OPEN có mã; vườn bắt đầu trả → kỳ CANCELLED, mã null', async () => {
    const c = await toInCare(['ROOT_PHOTO']);
    const id = c.order.orderId;
    await setCareDay(id, 7);
    await postOrder(`${id}/early-return`, c.customer.auth).expect(200);
    expect((await calendar(id, c.customer.auth)).reportOfDay(7)).toMatchObject({
      status: 'OPEN',
      periodCode: expectedPeriodCode(id, 1),
    });

    await postOrder(`${id}/return/start`, c.provider.auth).expect(200);
    const cancelled = await calendar(id, c.customer.auth);
    expect(cancelled.reportOfDay(7)).toMatchObject({
      status: 'CANCELLED',
      periodCode: null,
    });
    expect(
      cancelled.days.every(
        (d) => d.report === null || d.report.periodCode === null,
      ),
    ).toBe(true);
  });

  it('E11: cửa sổ chưa mở / kỳ đã nộp → 409 như cũ, báo trước cả lỗi thiếu cam kết, verifier không được gọi lượt nào; vườn khác nộp hộ → 404, verifier cũng không được gọi', async () => {
    const c = await toInCare(['ROOT_PHOTO']);
    const id = c.order.orderId;
    const uploadedAt = enableVerifier();
    const full = (i: number) => [
      shot('OVERVIEW', `e11-o${i}`),
      shot('ROOT', `e11-r${i}`),
    ];
    // Báo cáo vừa thiếu ảnh rễ vừa sai host — nếu kiểm sai thứ tự sẽ ra 400 thay vì 409.
    const broken = () => [
      { evidenceType: 'OVERVIEW', photoUrl: 'https://example.com/o.jpg' },
    ];

    await setCareDay(id, 3);
    const early = await submit(c, reportBody(c, broken)).expect(409);
    expect(early.body.message).toBe('REPORT_WINDOW_NOT_OPEN');
    const earlyFull = await submit(c, reportBody(c, full)).expect(409);
    expect(earlyFull.body.message).toBe('REPORT_WINDOW_NOT_OPEN');
    expect(uploadedAt).not.toHaveBeenCalled();

    // Vườn khác (đã duyệt) nộp cho đơn không phải của mình.
    const otherProvider = await seed.provider();
    await setCareDay(id, 7);
    const stranger = await submit(
      c,
      reportBody(c, full),
      otherProvider.auth,
    ).expect(404);
    expect(stranger.body.message).toBe('SERVICE_ORDER_NOT_FOUND');
    expect(uploadedAt).not.toHaveBeenCalled();

    await submit(c, reportBody(c, full)).expect(201);
    expect(uploadedAt).toHaveBeenCalledTimes(1);
    uploadedAt.mockClear();

    // Ngày 8 vẫn trong cửa sổ kỳ 1 → kỳ đã nộp.
    await setCareDay(id, 8);
    const again = await submit(c, reportBody(c, broken)).expect(409);
    expect(again.body.message).toBe('PERIOD_ALREADY_SUBMITTED');
    const againNew = await submit(
      c,
      reportBody(c, (i) => [
        shot('OVERVIEW', `e11-moi-o${i}`),
        shot('ROOT', `e11-moi-r${i}`),
      ]),
    ).expect(409);
    expect(againNew.body.message).toBe('PERIOD_ALREADY_SUBMITTED');
    expect(uploadedAt).not.toHaveBeenCalled();
    expect(await reportCount(id)).toBe(1);
  });
});
