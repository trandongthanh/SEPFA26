import request from 'supertest';
import type { App } from 'supertest/types';
import { CryptoService } from '../src/crypto/crypto.service';
import { DistanceService } from '../src/orders/distance.service';
import { haversineKm, ROAD_FACTOR } from '../src/orders/shipping-fee';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import {
  OrderSeed,
  type OrderActor,
  type OrderProvider,
} from './orders/order-seed';

const API = '/api/v1';
const QUOTE = `${API}/orders/pickup-fee-quote`;

// Nhà khách (Q1) và vườn (Tân Bình). E2E để trống GOONG_API_KEY → km = chim bay × 1.3.
const HOME = { lat: 10.7769, lng: 106.7009 };
const GARDEN = { lat: 10.8231, lng: 106.6297 };
const KM = Math.round(haversineKm(HOME, GARDEN) * ROAD_FACTOR * 100) / 100;

/**
 * Xem trước phí lấy cây + phí lấy cây 1 lần cho cả đơn (chốt 14/11/2026), trên Postgres thật.
 * Bảng phí: [0, 5) km = 100.000đ; ≥ 5 km = 100.000đ + 10.000đ mỗi km vượt 5.
 * Bảng không có bậc bật → 503 SHIPPING_RATE_NOT_CONFIGURED; bậc bật cuối có maxKm = trần
 * → km ≥ trần là 422 PICKUP_TOO_FAR. Kèm luật kiểm bảng giá ở PUT /admin/shipping-rates.
 */
describe('Phí lấy cây — xem trước + 1 lần cho cả đơn (e2e)', () => {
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

  const sql = (query: string, params: unknown[] = []) =>
    ctx.dataSource.query(query, params) as Promise<Record<string, any>[]>;

  const seedRates = () =>
    sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, 5, 100000, 0, true), (5, NULL, 100000, 10000, true)`,
    );

  // ctx.reset() chỉ xoá accounts (CASCADE) — bảng phí phải tự dọn.
  beforeEach(async () => {
    await ctx.reset();
    await sql('DELETE FROM shipping_rates');
  });

  const providerWithGps = async (): Promise<OrderProvider> => {
    const provider = await seed.provider();
    await sql(
      'UPDATE provider_profiles SET gps_lat = $2, gps_lng = $3 WHERE id = $1',
      [provider.profileId, GARDEN.lat, GARDEN.lng],
    );
    return provider;
  };

  const quote = (
    auth: OrderActor['auth'],
    query: Record<string, string | number>,
  ) => request(http).get(QUOTE).set(auth).query(query);

  const homeQuery = (servicePackageId: string) => ({
    servicePackageId,
    pickupGpsLat: HOME.lat,
    pickupGpsLng: HOME.lng,
  });

  // Bậc bật cuối có trần 5 km (< KM) → nhà khách quá xa.
  const seedCappedRates = () =>
    sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, 2, 10000, 0, true), (2, 5, 30000, 0, true), (5, NULL, 100000, 0, false)`,
    );

  // Km lưu ở service_orders.pickup_distance_km (numeric(7,2) → pg trả chuỗi 2 số lẻ).
  const storedDistance = async (orderId: string) => {
    const [order] = await sql(
      'SELECT pickup_distance_km FROM service_orders WHERE id = $1',
      [orderId],
    );
    return order.pickup_distance_km as string | null;
  };

  // Phí đúng công thức bậc 2: 100.000 + (km − 5) × 10.000, làm tròn về đồng.
  const expectedFee = () => String(Math.round(100000 + (KM - 5) * 10000));

  it('200: trả km đường bộ + phí theo bảng bậc', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await seedRates();

    const res = await quote(
      customer.auth,
      homeQuery(provider.packageId),
    ).expect(200);

    expect(KM).toBeGreaterThan(5);
    expect(res.body).toEqual({ distanceKm: KM, pickupFee: expectedFee() });
  });

  it('POST /orders 3 cây: pickupFeeSnapshot = số đã xem trước (không nhân số cây)', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await seedRates();
    await verifyCustomer(customer);

    const quoted = await quote(
      customer.auth,
      homeQuery(provider.packageId),
    ).expect(200);

    const created = await createOrder(customer, provider).expect(201);

    const [order] = await sql(
      'SELECT plant_count, pickup_fee_snapshot FROM service_orders WHERE id = $1',
      [(created.body as { id: string }).id],
    );
    expect(order.plant_count).toBe(3);
    expect(order.pickup_fee_snapshot).toBe(
      (quoted.body as { pickupFee: string }).pickupFee,
    );
    // Km lưu vào đơn = đúng km đã dùng tính phí (cũng là km API xem trước trả về).
    expect(await storedDistance((created.body as { id: string }).id)).toBe(
      KM.toFixed(2),
    );
  });

  // Luật 21/11: khách phải khai tài khoản nhận tiền hoàn trước khi đặt đơn.
  it('POST /orders khi khách chưa khai ngân hàng → 409 REFUND_BANK_ACCOUNT_REQUIRED, không tạo đơn; khai xong → 201', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await seedRates();
    await verifyCustomer(customer, { bank: false });

    const blocked = await createOrder(customer, provider).expect(409);
    expect(blocked.body.message).toBe('REFUND_BANK_ACCOUNT_REQUIRED');
    expect(await sql('SELECT id FROM service_orders')).toHaveLength(0);

    await request(http)
      .put(`${API}/customers/me/profile`)
      .set(customer.auth)
      .send({
        bankName: 'MBBank',
        bankAccount: '0123456789',
        bankHolder: 'NGUYEN VAN MINH',
      })
      .expect(200);
    const created = await createOrder(customer, provider).expect(201);
    expect(await storedDistance((created.body as { id: string }).id)).toBe(
      KM.toFixed(2),
    );
  });

  it('POST /orders khi khách chưa được duyệt → 403 PROFILE_NOT_APPROVED', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await seedRates();

    const res = await createOrder(customer, provider).expect(403);
    expect(res.body.message).toBe('PROFILE_NOT_APPROVED');
  });

  it('bảng phí rỗng / chỉ có bậc tắt → 503 SHIPPING_RATE_NOT_CONFIGURED (xem trước + tạo đơn), không tạo đơn', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await verifyCustomer(customer);

    await quote(customer.auth, homeQuery(provider.packageId)).expect(
      503,
      /SHIPPING_RATE_NOT_CONFIGURED/,
    );
    await createOrder(customer, provider).expect(
      503,
      /SHIPPING_RATE_NOT_CONFIGURED/,
    );

    await sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, NULL, 10000, 0, false)`,
    );
    await quote(customer.auth, homeQuery(provider.packageId)).expect(
      503,
      /SHIPPING_RATE_NOT_CONFIGURED/,
    );
    await createOrder(customer, provider).expect(
      503,
      /SHIPPING_RATE_NOT_CONFIGURED/,
    );
    expect(await sql('SELECT id FROM service_orders')).toHaveLength(0);
  });

  it('bảng rỗng → 503 ngay, KHÔNG gọi đo km (Goong tốn lượt gọi); có bảng thì mới đo', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await verifyCustomer(customer);
    const getKm = jest.spyOn(ctx.app.get(DistanceService), 'getKm');
    try {
      await quote(customer.auth, homeQuery(provider.packageId)).expect(
        503,
        /SHIPPING_RATE_NOT_CONFIGURED/,
      );
      await createOrder(customer, provider).expect(
        503,
        /SHIPPING_RATE_NOT_CONFIGURED/,
      );
      expect(getKm).not.toHaveBeenCalled();

      await seedRates();
      await quote(customer.auth, homeQuery(provider.packageId)).expect(200);
      expect(getKm).toHaveBeenCalledTimes(1);
    } finally {
      getKm.mockRestore();
    }
  });

  it('POST /orders: giờ hẹn sai lịch / đã qua / còn không quá 3 giờ → 400, không đo km, không tạo đơn; hơn 3 giờ → 201', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await verifyCustomer(customer);
    await seedRates();
    const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
    const HOUR = 3_600_000;
    const getKm = jest.spyOn(ctx.app.get(DistanceService), 'getKm');
    try {
      // 31/02 bị JS lặng lẽ đổi thành 03/03; tháng 13 + 25 giờ ra NaN (trước đây lọt xuống DB thành 500).
      for (const day of [
        '2027-02-31T09:00:00+07:00',
        '2027-13-45T25:00:00+07:00',
      ]) {
        const res = await createOrder(customer, provider, day).expect(400);
        expect(res.body.message).toEqual([
          'scheduledPickupAt phải là ISO 8601 kèm múi giờ và là ngày giờ có thật (vd 2026-08-05T08:00:00+07:00)',
        ]);
      }
      await createOrder(customer, provider, inMs(-HOUR)).expect(
        400,
        /PICKUP_TIME_IN_PAST/,
      );
      // Trước đây tạo được rồi mới bị chặn lúc gửi đơn → đơn nháp chết.
      await createOrder(customer, provider, inMs(2.5 * HOUR)).expect(
        400,
        /PICKUP_TOO_SOON/,
      );
      expect(getKm).not.toHaveBeenCalled();
      expect(
        (await sql('SELECT COUNT(*)::int AS n FROM service_orders'))[0].n,
      ).toBe(0);

      await createOrder(customer, provider, inMs(3 * HOUR + 5 * 60_000)).expect(
        201,
      );
    } finally {
      getKm.mockRestore();
    }
  });

  it('km đúng bằng trần (bậc bật cuối maxKm = km) → 422 PICKUP_TOO_FAR', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await verifyCustomer(customer);
    await sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, $1, 10000, 0, true)`,
      [KM],
    );

    await quote(customer.auth, homeQuery(provider.packageId)).expect(
      422,
      /PICKUP_TOO_FAR/,
    );
    await createOrder(customer, provider).expect(422, /PICKUP_TOO_FAR/);
    expect(await sql('SELECT id FROM service_orders')).toHaveLength(0);
  });

  it('DB lệch luật: bảng bị hở đúng chỗ km rơi vào → 503 SHIPPING_RATE_NOT_CONFIGURED', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, 2, 10000, 0, true), ($1, NULL, 30000, 0, true)`,
      [Math.ceil(KM) + 1],
    );

    await quote(customer.auth, homeQuery(provider.packageId)).expect(
      503,
      /SHIPPING_RATE_NOT_CONFIGURED/,
    );
  });

  it('bậc bật cuối có trần 5 km, nhà khách xa hơn → 422 PICKUP_TOO_FAR (xem trước + tạo đơn), không tạo đơn', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await verifyCustomer(customer);
    await seedCappedRates();

    expect(KM).toBeGreaterThanOrEqual(5);
    await quote(customer.auth, homeQuery(provider.packageId)).expect(
      422,
      /PICKUP_TOO_FAR/,
    );
    await createOrder(customer, provider).expect(422, /PICKUP_TOO_FAR/);
    expect(await sql('SELECT id FROM service_orders')).toHaveLength(0);
  });

  it('trần lớn hơn km → vẫn tính phí bình thường, lưu đúng km', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();
    await verifyCustomer(customer);
    await sql(
      `INSERT INTO shipping_rates (min_km, max_km, base_fee, per_km_fee, is_active)
       VALUES (0, 5, 10000, 0, true), (5, 200, 30000, 0, true)`,
    );

    const res = await quote(
      customer.auth,
      homeQuery(provider.packageId),
    ).expect(200);
    expect(res.body).toEqual({ distanceKm: KM, pickupFee: '30000' });

    const created = await createOrder(customer, provider).expect(201);
    expect(await storedDistance((created.body as { id: string }).id)).toBe(
      KM.toFixed(2),
    );
  });

  it('404: gói không tồn tại / vườn chưa duyệt / gói ngừng bán', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();

    await quote(
      customer.auth,
      homeQuery('6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f'),
    ).expect(404, /SERVICE_PACKAGE_NOT_FOUND/);

    await sql(
      `UPDATE provider_profiles SET verification_status = 'PENDING' WHERE id = $1`,
      [provider.profileId],
    );
    await quote(customer.auth, homeQuery(provider.packageId)).expect(404);

    await sql(
      `UPDATE provider_profiles SET verification_status = 'APPROVED' WHERE id = $1`,
      [provider.profileId],
    );
    await sql('UPDATE service_packages SET is_active = false WHERE id = $1', [
      provider.packageId,
    ]);
    await quote(customer.auth, homeQuery(provider.packageId)).expect(404);
  });

  it('503 PROVIDER_GPS_MISSING khi vườn chưa ghim vị trí', async () => {
    const customer = await seed.customer();
    const provider = await seed.provider();

    await quote(customer.auth, homeQuery(provider.packageId)).expect(
      503,
      /PROVIDER_GPS_MISSING/,
    );
  });

  it('400: thiếu / sai query', async () => {
    const customer = await seed.customer();
    const provider = await providerWithGps();

    await quote(customer.auth, {}).expect(400);
    await quote(customer.auth, {
      ...homeQuery('khong-phai-uuid'),
    }).expect(400);
    await quote(customer.auth, {
      ...homeQuery(provider.packageId),
      pickupGpsLat: 91,
    }).expect(400);
    await quote(customer.auth, {
      ...homeQuery(provider.packageId),
      pickupGpsLng: 'abc',
    }).expect(400);
  });

  it('401 không token · 403 vườn gọi', async () => {
    const provider = await providerWithGps();

    await request(http)
      .get(QUOTE)
      .query(homeQuery(provider.packageId))
      .expect(401);
    await quote(provider.auth, homeQuery(provider.packageId)).expect(403);
  });

  describe('PUT /admin/shipping-rates — luật kiểm bảng giá', () => {
    const ADMIN_RATES = `${API}/admin/shipping-rates`;

    type RateBody = {
      minKm: number;
      maxKm?: number | null;
      baseFee: number;
      perKmFee: number;
      billingUnitKm?: number | null;
      isActive?: boolean;
    };
    const tier = (
      minKm: number,
      maxKm: number | null,
      extra: Partial<RateBody> = {},
    ): RateBody => ({ minKm, maxKm, baseFee: 10000, perKmFee: 0, ...extra });

    const put = (auth: OrderActor['auth'], rates: RateBody[]) =>
      request(http).put(ADMIN_RATES).set(auth).send({ rates });

    it.each<[string, RateBody[]]>([
      [
        'SHIPPING_RATE_NO_ACTIVE_TIER',
        [tier(0, 5, { isActive: false }), tier(5, null, { isActive: false })],
      ],
      ['SHIPPING_RATE_MUST_START_AT_ZERO', [tier(1, null)]],
      [
        'SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS',
        [tier(0, 1), tier(1, 5, { isActive: false }), tier(5, null)],
      ],
      [
        'SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS',
        [tier(0, null), tier(5, null)],
      ],
      ['SHIPPING_RATE_RANGE_INVALID', [tier(0, 5), tier(5, 5)]],
    ])('400 %s, bảng cũ giữ nguyên', async (codeName, rates) => {
      const admin = await seed.admin();
      await seedRates();

      const res = await put(admin.auth, rates).expect(400);
      expect(res.body.message).toBe(codeName);
      expect(await sql('SELECT id FROM shipping_rates')).toHaveLength(2);
    });

    it('400 khi km vượt cột numeric(6,2) (> 9999.99)', async () => {
      const admin = await seed.admin();

      await put(admin.auth, [tier(0, 10000)]).expect(400);
    });

    it('200: bậc cuối có maxKm (trần) được nhận, bậc tắt bỏ qua khi kiểm; GET trả lại đúng', async () => {
      const admin = await seed.admin();
      await seedRates();

      await put(admin.auth, [
        tier(5, 30, { baseFee: 30000 }),
        tier(0, 5),
        tier(3, 40, { baseFee: 99999, isActive: false }),
      ]).expect(200);

      const res = await request(http)
        .get(ADMIN_RATES)
        .set(admin.auth)
        .expect(200);
      const rows = res.body as Array<Record<string, unknown>>;
      expect(
        rows.map((row) => [row.minKm, row.maxKm, row.baseFee, row.isActive]),
      ).toEqual([
        ['0.00', '5.00', '10000', true],
        ['3.00', '40.00', '99999', false],
        ['5.00', '30.00', '30000', true],
      ]);
    });

    it('200: bậc cuối maxKm null (không trần) được nhận, GET trả null', async () => {
      const admin = await seed.admin();

      await put(admin.auth, [
        tier(0, 5),
        tier(5, null, { baseFee: 30000, perKmFee: 5000, billingUnitKm: 2 }),
      ]).expect(200);

      const res = await request(http)
        .get(ADMIN_RATES)
        .set(admin.auth)
        .expect(200);
      const rows = res.body as Array<Record<string, unknown>>;
      expect(
        rows.map((row) => [
          row.minKm,
          row.maxKm,
          row.baseFee,
          row.billingUnitKm,
          row.isActive,
        ]),
      ).toEqual([
        ['0.00', '5.00', '10000', null, true],
        ['5.00', null, '30000', '2.00', true],
      ]);
    });

    it('403 khi không phải ADMIN (khách, vườn)', async () => {
      const customer = await seed.customer();
      const provider = await seed.provider();

      await put(customer.auth, [tier(0, null)]).expect(403);
      await put(provider.auth, [tier(0, null)]).expect(403);
      await request(http).get(ADMIN_RATES).set(customer.auth).expect(403);
    });
  });

  function createOrder(
    customer: OrderActor,
    provider: OrderProvider,
    scheduledPickupAt = new Date(Date.now() + 3 * 86_400_000).toISOString(),
  ) {
    return request(http)
      .post(`${API}/orders`)
      .set(customer.auth)
      .send({
        servicePackageId: provider.packageId,
        scheduledPickupAt,
        pickupGpsLat: HOME.lat,
        pickupGpsLng: HOME.lng,
        plants: [{ name: 'Lan 1' }, { name: 'Lan 2' }, { name: 'Lan 3' }],
      });
  }

  // Khách đủ điều kiện đặt đơn: hồ sơ APPROVED + đủ thông tin cơ bản + SĐT (mã hoá như code thật)
  // + tài khoản ngân hàng (luật 21/11; `bank: false` để thử ca chưa khai).
  async function verifyCustomer(customer: OrderActor, { bank = true } = {}) {
    await sql(
      `UPDATE customer_profiles
          SET verification_status = 'APPROVED',
              address = '25 Lê Lợi, Q1, TP.HCM',
              date_of_birth = '15/05/1992',
              place_of_origin = 'Quận 1, TP.HCM'
        WHERE id = $1`,
      [customer.profileId],
    );
    if (bank) {
      await sql(
        `UPDATE customer_profiles
            SET bank_name = 'MBBank', bank_account = '0123456789', bank_holder = 'NGUYEN VAN MINH'
          WHERE id = $1`,
        [customer.profileId],
      );
    }
    await sql('UPDATE accounts SET phone = $2 WHERE id = $1', [
      customer.accountId,
      ctx.app.get(CryptoService).encrypt('0909000001'),
    ]);
  }
});
