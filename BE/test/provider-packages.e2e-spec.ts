import request from 'supertest';
import type { App } from 'supertest/types';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';

const API = '/api/v1';

// BR-37: admin duyệt gói → gói được bán; từ chối → bắt buộc kèm lý do.
// Quyết định phải tường minh: body rỗng không được hiểu là từ chối.
describe('Admin duyệt gói dịch vụ (e2e)', () => {
  let ctx: AuthTestApp;
  let http: App;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer() as App;
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  const session = async (email: string, role: 'CUSTOMER' | 'PROVIDER') => {
    await request(http)
      .post(`${API}/auth/register`)
      .send({ email, password: 'matkhau123', fullName: 'Nguyễn Văn Lan', role })
      .expect(201);
    const res = await request(http)
      .post(`${API}/auth/login`)
      .send({ email, password: 'matkhau123' })
      .expect(200);
    return { Authorization: `Bearer ${res.body.accessToken as string}` };
  };

  // ADMIN không tự đăng ký được → đăng ký account thường, nâng quyền trong DB rồi mới đăng nhập.
  const adminAuth = async () => {
    await request(http)
      .post(`${API}/auth/register`)
      .send({
        email: 'admin@example.com',
        password: 'matkhau123',
        fullName: 'Admin',
        role: 'CUSTOMER',
      })
      .expect(201);
    await ctx.dataSource.query(
      `UPDATE accounts SET role = 'ADMIN', status = 'ACTIVE' WHERE email = 'admin@example.com'`,
    );
    const res = await request(http)
      .post(`${API}/auth/login`)
      .send({ email: 'admin@example.com', password: 'matkhau123' })
      .expect(200);
    return { Authorization: `Bearer ${res.body.accessToken as string}` };
  };

  // Vườn có hồ sơ + 1 gói đang chờ duyệt (PENDING, chưa bán).
  const seedPendingPackage = async () => {
    const providerAuth = await session('vuon@example.com', 'PROVIDER');
    const profile = await request(http)
      .put(`${API}/providers/me/profile`)
      .set(providerAuth)
      .send({ providerType: 'NURSERY', displayName: 'Vườn Lan A' })
      .expect(200);
    const [{ id: packageId }] = (await ctx.dataSource.query(
      `INSERT INTO service_packages
         (provider_id, name, duration_days, report_frequency_days, max_plants, base_price,
          is_active, approval_status)
       VALUES ($1, 'Gói thường', 30, 7, 5, 200000, false, 'PENDING') RETURNING id`,
      [profile.body.id as string],
    )) as { id: string }[];
    return { providerAuth, packageId };
  };

  const verify = (
    auth: Record<string, string>,
    packageId: string,
    body: Record<string, unknown>,
  ) =>
    request(http)
      .post(`${API}/admin/providers/packages/${packageId}/verify`)
      .set(auth)
      .send(body);

  const packageRow = async (packageId: string) => {
    const [row] = (await ctx.dataSource.query(
      `SELECT approval_status, rejection_reason, is_active
         FROM service_packages WHERE id = $1`,
      [packageId],
    )) as {
      approval_status: string;
      rejection_reason: string | null;
      is_active: boolean;
    }[];
    return row;
  };

  it('body rỗng → 400 PACKAGE_DECISION_REQUIRED, gói vẫn PENDING', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    const res = await verify(admin, packageId, {}).expect(400);
    expect(res.body.message).toBe('PACKAGE_DECISION_REQUIRED');
    expect(await packageRow(packageId)).toMatchObject({
      approval_status: 'PENDING',
      is_active: false,
    });
  });

  it('REJECTED + isActive true → 400 PACKAGE_DECISION_CONFLICT', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    const res = await verify(admin, packageId, {
      decision: 'REJECTED',
      isActive: true,
      note: 'Mô tả gói chưa ghi rõ tần suất tưới',
    }).expect(400);
    expect(res.body.message).toBe('PACKAGE_DECISION_CONFLICT');
  });

  it('tạm ngưng gói đang PENDING (APPROVED + isActive false) → 400 PACKAGE_DECISION_CONFLICT, gói vẫn PENDING', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    const res = await verify(admin, packageId, {
      decision: 'APPROVED',
      isActive: false,
    }).expect(400);
    expect(res.body.message).toBe('PACKAGE_DECISION_CONFLICT');
    expect(await packageRow(packageId)).toMatchObject({
      approval_status: 'PENDING',
      is_active: false,
    });
  });

  it('duyệt → tạm ngưng (giữ APPROVED, không bán) → mở bán lại', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    await verify(admin, packageId, {
      decision: 'APPROVED',
      isActive: true,
    }).expect(200);

    const paused = await verify(admin, packageId, {
      decision: 'APPROVED',
      isActive: false,
      note: 'Vườn đang sửa nhà kính',
    }).expect(200);
    expect(paused.body).toMatchObject({
      approvalStatus: 'APPROVED',
      isActive: false,
      rejectionReason: null,
    });
    expect(await packageRow(packageId)).toEqual({
      approval_status: 'APPROVED',
      rejection_reason: null,
      is_active: false,
    });

    await verify(admin, packageId, {
      decision: 'APPROVED',
      isActive: true,
    }).expect(200);
    expect(await packageRow(packageId)).toEqual({
      approval_status: 'APPROVED',
      rejection_reason: null,
      is_active: true,
    });
  });

  it('packageId không phải UUID → 400 (không lỗi 500 từ Postgres)', async () => {
    const admin = await adminAuth();
    const res = await verify(admin, 'khong-phai-uuid', {
      decision: 'APPROVED',
    }).expect(400);
    expect(String(res.body.message)).toContain('uuid');
  });

  it('gói không tồn tại → 404 PACKAGE_NOT_FOUND', async () => {
    const admin = await adminAuth();
    const res = await verify(admin, '00000000-0000-4000-8000-000000000000', {
      decision: 'APPROVED',
    }).expect(404);
    expect(res.body.message).toBe('PACKAGE_NOT_FOUND');
  });

  it('từ chối thiếu lý do → 400 REJECTION_REASON_REQUIRED, gói vẫn PENDING', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    for (const body of [
      { decision: 'REJECTED' },
      { decision: 'REJECTED', isActive: false, note: '   ' },
      { isActive: false, note: 'abc' },
    ]) {
      const res = await verify(admin, packageId, body).expect(400);
      expect(res.body.message).toBe('REJECTION_REASON_REQUIRED');
    }
    expect((await packageRow(packageId)).approval_status).toBe('PENDING');
  });

  it('từ chối có lý do → 200, REJECTED, lưu lý do đã trim, không bán', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    const res = await verify(admin, packageId, {
      decision: 'REJECTED',
      isActive: false,
      note: '  Mô tả gói chưa ghi rõ tần suất tưới  ',
    }).expect(200);
    expect(res.body).toMatchObject({
      approvalStatus: 'REJECTED',
      isActive: false,
      rejectionReason: 'Mô tả gói chưa ghi rõ tần suất tưới',
    });
    expect(await packageRow(packageId)).toEqual({
      approval_status: 'REJECTED',
      rejection_reason: 'Mô tả gói chưa ghi rõ tần suất tưới',
      is_active: false,
    });
  });

  it('duyệt → 200, APPROVED, mở bán, rejection_reason null', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    const res = await verify(admin, packageId, {
      decision: 'APPROVED',
      isActive: true,
    }).expect(200);
    expect(res.body).toMatchObject({
      approvalStatus: 'APPROVED',
      isActive: true,
    });
    expect(await packageRow(packageId)).toEqual({
      approval_status: 'APPROVED',
      rejection_reason: null,
      is_active: true,
    });
  });

  it('duyệt bằng cách cũ isActive: true → 200 APPROVED', async () => {
    const { packageId } = await seedPendingPackage();
    const admin = await adminAuth();
    await verify(admin, packageId, { isActive: true }).expect(200);
    expect((await packageRow(packageId)).approval_status).toBe('APPROVED');
  });

  it('role không phải ADMIN (vườn) → 403', async () => {
    const { providerAuth, packageId } = await seedPendingPackage();
    await verify(providerAuth, packageId, { decision: 'APPROVED' }).expect(403);
    expect((await packageRow(packageId)).approval_status).toBe('PENDING');
  });

  it('vườn gọi me/packages/<không phải uuid> (GET/PUT/DELETE) → 400 từ ParseUUIDPipe', async () => {
    const { providerAuth } = await seedPendingPackage();
    const url = `${API}/providers/me/packages/khong-phai-uuid`;
    const responses = [
      await request(http).get(url).set(providerAuth).expect(400),
      await request(http)
        .put(url)
        .set(providerAuth)
        .send({
          name: 'Gói chăm Hồ Điệp 30 ngày',
          description: 'Tưới, bón, báo cáo 7 ngày/lần',
          durationDays: 30,
          reportFrequencyDays: 7,
          maxPlants: 5,
          basePrice: 200000,
          minDeclaredValue: 100000,
          maxDeclaredValue: 5000000,
          // Body hợp lệ đủ trường gói chi tiết → 400 chắc chắn đến từ ParseUUIDPipe, không phải DTO.
          careSchedule: [
            { category: 'WATERING', everyDays: 2, startDay: 1, detail: 'Tưới' },
          ],
          inclusions: ['Tưới theo lộ trình'],
          acceptanceConditions: ['Cây không thối nhũn'],
          careEnvironment: {
            tempMinC: 22,
            tempMaxC: 32,
            humidityMinPct: 65,
            humidityMaxPct: 80,
            lightMinLux: 10000,
            lightMaxLux: 20000,
          },
        })
        .expect(400),
      await request(http).delete(url).set(providerAuth).expect(400),
    ];
    for (const res of responses) {
      expect(String(res.body.message)).toContain('uuid');
    }
  });
});
