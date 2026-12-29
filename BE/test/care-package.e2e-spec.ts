import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrchidSpecies } from '../src/orchid-species/entities/orchid-species.entity';
import { toSearchText } from '../src/orchid-species/search-text';

const API = '/api/v1';

// Gói chăm sóc chi tiết (mentor 07/12): lộ trình lặp, gồm / không gồm, điều kiện nhận cây,
// môi trường cam kết, chỉ số cam kết, loại lan phù hợp + lịch dự kiến từng ngày.
describe('Gói chăm sóc chi tiết (e2e)', () => {
  let ctx: AuthTestApp;
  let http: App;
  let dataSource: DataSource;

  // Loại lan riêng của test (mã "e2e-cp-"), xoá trước và sau để không đụng danh mục thật.
  const clean = () =>
    dataSource
      .createQueryBuilder()
      .delete()
      .from(OrchidSpecies)
      .where('code LIKE :prefix', { prefix: 'e2e-cp-%' })
      .execute();

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer() as App;
    dataSource = ctx.app.get(DataSource);
    await clean();
    await dataSource.getRepository(OrchidSpecies).save(
      [
        { code: 'e2e-cp-ho-diep', vietnameseName: 'Hồ điệp', isActive: true },
        {
          code: 'e2e-cp-da-tat',
          vietnameseName: 'Loài đã tắt',
          isActive: false,
        },
      ].map((row) => ({
        ...row,
        otherNames: null,
        scientificName: 'Phalaenopsis (lai)',
        genus: 'Phalaenopsis',
        kind: 'HYBRID_GROUP' as const,
        source: 'Kew POWO',
        searchText: toSearchText(row.vietnameseName),
      })),
    );
  });

  afterAll(async () => {
    if (dataSource) await clean();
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

  // Vườn có hồ sơ đã duyệt (tạo gói cần APPROVED).
  const approvedProvider = async () => {
    const auth = await session('vuon@example.com', 'PROVIDER');
    const profile = await request(http)
      .put(`${API}/providers/me/profile`)
      .set(auth)
      .send({ providerType: 'NURSERY', displayName: 'Vườn Lan A' })
      .expect(200);
    const profileId = profile.body.id as string;
    await ctx.dataSource.query(
      `UPDATE provider_profiles SET verification_status = 'APPROVED' WHERE id = $1`,
      [profileId],
    );
    return { auth, profileId };
  };

  // Gói mẫu "Chăm Hồ điệp 30 ngày" (cùng payload đưa vào artifact cho FE).
  const fullPackage = (): Record<string, unknown> => ({
    name: 'Chăm Hồ điệp 30 ngày',
    description: 'Chăm Hồ điệp trong nhà lưới, báo cáo ảnh 7 ngày/lần',
    durationDays: 30,
    reportFrequencyDays: 7,
    maxPlants: 10,
    basePrice: 200000,
    careSchedule: [
      {
        category: 'WATERING',
        everyDays: 2,
        startDay: 1,
        detail: '  Sáng sớm, tưới đẫm giá thể, không để đọng nước ở nách lá  ',
      },
      {
        category: 'FERTILIZING',
        everyDays: 7,
        startDay: 3,
        detail: 'NPK 20-20-20, 1 g pha 1 lít nước, phun lá',
      },
      {
        category: 'REPOTTING',
        everyDays: null,
        startDay: 1,
        detail: 'Thay vỏ thông mới nếu giá thể cũ mục',
      },
    ],
    inclusions: [
      ' Tưới, bón phân, phun thuốc theo lộ trình ',
      'Báo cáo ảnh 7 ngày/lần',
    ],
    exclusions: ['Chữa bệnh nặng phát sinh'],
    acceptanceConditions: ['Cây không thối nhũn', 'Chậu có lỗ thoát nước'],
    careEnvironment: {
      tempMinC: 22,
      tempMaxC: 32,
      humidityMinPct: 65,
      humidityMaxPct: 80,
      lightMinLux: 10000,
      lightMaxLux: 20000,
    },
    committedMetrics: ['newRootLengthCm', 'newShootCount'],
    suitableSpeciesCodes: ['e2e-cp-ho-diep'],
    customSpeciesNames: ['Lan kiếm đột biến'],
  });

  const createPackage = (
    auth: Record<string, string>,
    body: Record<string, unknown>,
  ) => request(http).post(`${API}/providers/me/packages`).set(auth).send(body);

  const approve = async (packageId: string) => {
    const admin = await adminAuth();
    await request(http)
      .post(`${API}/admin/providers/packages/${packageId}/verify`)
      .set(admin)
      .send({ decision: 'APPROVED' })
      .expect(200);
  };

  const calendarUrl = (packageId: string) =>
    `${API}/providers/packages/${packageId}/care-calendar`;

  it('tạo gói đủ trường → 201, lưu đủ 7 cột (bỏ khoảng trắng, 1 lần = null, tên lan lấy từ danh mục, tự nhập code null)', async () => {
    const { auth } = await approvedProvider();
    const res = await createPackage(auth, fullPackage()).expect(201);
    expect(res.body).toMatchObject({
      approvalStatus: 'PENDING',
      isActive: false,
      inclusions: [
        'Tưới, bón phân, phun thuốc theo lộ trình',
        'Báo cáo ảnh 7 ngày/lần',
      ],
      exclusions: ['Chữa bệnh nặng phát sinh'],
      acceptanceConditions: ['Cây không thối nhũn', 'Chậu có lỗ thoát nước'],
      committedMetrics: ['newRootLengthCm', 'newShootCount'],
      suitableSpecies: [
        { code: 'e2e-cp-ho-diep', name: 'Hồ điệp' },
        { code: null, name: 'Lan kiếm đột biến' },
      ],
    });
    const [row] = (await ctx.dataSource.query(
      `SELECT care_schedule, care_environment FROM service_packages WHERE id = $1`,
      [res.body.id as string],
    )) as {
      care_schedule: { detail: string; everyDays: number | null }[];
      care_environment: Record<string, number>;
    }[];
    expect(row.care_schedule).toHaveLength(3);
    expect(row.care_schedule[0].detail).toBe(
      'Sáng sớm, tưới đẫm giá thể, không để đọng nước ở nách lá',
    );
    expect(row.care_schedule[2].everyDays).toBeNull();
    expect(row.care_environment).toEqual({
      tempMinC: 22,
      tempMaxC: 32,
      humidityMinPct: 65,
      humidityMaxPct: 80,
      lightMinLux: 10000,
      lightMaxLux: 20000,
    });
  });

  it('chưa khai loại lan nào → 400 SUITABLE_SPECIES_REQUIRED, cả khi tạo lẫn khi sửa gói', async () => {
    const { auth } = await approvedProvider();
    const empty = {
      ...fullPackage(),
      suitableSpeciesCodes: [],
      customSpeciesNames: [],
    };
    const created = await createPackage(auth, empty).expect(400);
    expect(created.body.message).toBe('SUITABLE_SPECIES_REQUIRED');

    const ok = await createPackage(auth, fullPackage()).expect(201);
    const updated = await request(http)
      .put(`${API}/providers/me/packages/${ok.body.id}`)
      .set(auth)
      .send(empty)
      .expect(400);
    expect(updated.body.message).toBe('SUITABLE_SPECIES_REQUIRED');
  });

  it('không gửi "không gồm" / chỉ số, chỉ tự nhập tên loại lan → vẫn tạo được', async () => {
    const { auth } = await approvedProvider();
    const body = fullPackage();
    delete body.exclusions;
    delete body.committedMetrics;
    delete body.suitableSpeciesCodes;
    const res = await createPackage(auth, body).expect(201);
    expect(res.body).toMatchObject({
      exclusions: null,
      committedMetrics: [],
      suitableSpecies: [{ code: null, name: 'Lan kiếm đột biến' }],
    });
  });

  it.each([
    ['gói 366 ngày (tối đa 365)', { durationDays: 366 }],
    ['thiếu lộ trình', { careSchedule: undefined }],
    ['lộ trình rỗng', { careSchedule: [] }],
    ['thiếu "gồm"', { inclusions: undefined }],
    ['"gồm" rỗng', { inclusions: [] }],
    ['thiếu điều kiện nhận cây', { acceptanceConditions: undefined }],
    ['thiếu môi trường', { careEnvironment: undefined }],
    [
      'môi trường thiếu ánh sáng',
      {
        careEnvironment: {
          tempMinC: 22,
          tempMaxC: 32,
          humidityMinPct: 65,
          humidityMaxPct: 80,
        },
      },
    ],
    [
      'nhóm việc lạ',
      {
        careSchedule: [
          {
            category: 'DANCING',
            everyDays: 1,
            startDay: 1,
            detail: 'Hát cho cây',
          },
        ],
      },
    ],
    [
      '16 việc',
      {
        careSchedule: Array.from({ length: 16 }, () => ({
          category: 'WATERING',
          everyDays: 2,
          startDay: 1,
          detail: 'Tưới',
        })),
      },
    ],
    ['dòng "gồm" 151 ký tự', { inclusions: ['a'.repeat(151)] }],
    ['chỉ số lạ', { committedMetrics: ['rootColor'] }],
    ['chỉ số trùng', { committedMetrics: ['leafCount', 'leafCount'] }],
  ])('%s → 400, không tạo gói', async (_name, patch) => {
    const { auth } = await approvedProvider();
    await createPackage(auth, { ...fullPackage(), ...patch }).expect(400);
    const [{ count }] = (await ctx.dataSource.query(
      `SELECT count(*)::int AS count FROM service_packages`,
    )) as { count: number }[];
    expect(count).toBe(0);
  });

  it.each([
    [
      'ngày bắt đầu 31 với gói 30 ngày',
      {
        careSchedule: [
          {
            category: 'WATERING',
            everyDays: null,
            startDay: 31,
            detail: 'Tưới',
          },
        ],
      },
      'CARE_TASK_DAY_OUT_OF_RANGE',
    ],
    [
      'lặp mỗi 31 ngày với gói 30 ngày',
      {
        careSchedule: [
          { category: 'WATERING', everyDays: 31, startDay: 1, detail: 'Tưới' },
        ],
      },
      'CARE_TASK_INTERVAL_OUT_OF_RANGE',
    ],
    [
      'độ ẩm min > max',
      {
        careEnvironment: {
          tempMinC: 22,
          tempMaxC: 32,
          humidityMinPct: 85,
          humidityMaxPct: 80,
          lightMinLux: 10000,
          lightMaxLux: 20000,
        },
      },
      'CARE_ENVIRONMENT_RANGE_INVALID',
    ],
    [
      'báo cáo 31 ngày/lần với gói 30 ngày',
      { reportFrequencyDays: 31 },
      'REPORT_FREQUENCY_OUT_OF_RANGE',
    ],
    [
      'mã loại lan không có',
      { suitableSpeciesCodes: ['e2e-cp-khong-co'] },
      'ORCHID_SPECIES_NOT_FOUND',
    ],
    [
      'mã loại lan đã tắt',
      { suitableSpeciesCodes: ['e2e-cp-da-tat'] },
      'ORCHID_SPECIES_NOT_FOUND',
    ],
  ])('%s → 400 đúng mã lỗi', async (_name, patch, code) => {
    const { auth } = await approvedProvider();
    const res = await createPackage(auth, {
      ...fullPackage(),
      ...patch,
    }).expect(400);
    expect(res.body.message).toBe(code);
  });

  it('lịch dự kiến: vườn xem trước lúc chờ duyệt; khách 404 tới khi Admin duyệt, sau đó ra đúng ngày việc + ngày báo cáo', async () => {
    const { auth } = await approvedProvider();
    const created = await createPackage(auth, fullPackage()).expect(201);
    const packageId = created.body.id as string;

    const mine = await request(http)
      .get(`${API}/providers/me/packages/${packageId}`)
      .set(auth)
      .expect(200);
    expect(mine.body.careCalendar.configured).toBe(true);

    const notYet = await request(http).get(calendarUrl(packageId)).expect(404);
    expect(notYet.body.message).toBe('PACKAGE_NOT_FOUND');

    await approve(packageId);
    const res = await request(http).get(calendarUrl(packageId)).expect(200);
    const cal = res.body as {
      configured: boolean;
      durationDays: number;
      note: string;
      days: {
        day: number;
        isReportDay: boolean;
        tasks: { category: string; detail: string }[];
      }[];
    };
    expect(cal.configured).toBe(true);
    expect(cal.durationDays).toBe(30);
    expect(cal.note).toContain('±1 ngày');
    expect(cal).toEqual(mine.body.careCalendar);

    const byDay = new Map(cal.days.map((d) => [d.day, d]));
    // Ngày 1: tưới + thay giá thể; ngày 3: tưới + bón phân; ngày 10: chỉ bón phân.
    expect(byDay.get(1)!.tasks.map((t) => t.category)).toEqual([
      'WATERING',
      'REPOTTING',
    ]);
    expect(byDay.get(3)!.tasks.map((t) => t.category)).toEqual([
      'WATERING',
      'FERTILIZING',
    ]);
    expect(byDay.get(10)!.tasks.map((t) => t.category)).toEqual([
      'FERTILIZING',
    ]);
    expect(cal.days.filter((d) => d.isReportDay).map((d) => d.day)).toEqual([
      7, 14, 21, 28, 30,
    ]);
    // Thay giá thể chỉ 1 lần.
    expect(
      cal.days.filter((d) => d.tasks.some((t) => t.category === 'REPOTTING')),
    ).toHaveLength(1);
  });

  it('gói cũ (chưa có cột mới) vẫn bán: lịch configured=false; vườn sửa không khai lộ trình → 400, khai đủ → 200 và về chờ duyệt', async () => {
    const { auth, profileId } = await approvedProvider();
    const [{ id: packageId }] = (await ctx.dataSource.query(
      `INSERT INTO service_packages
         (provider_id, name, duration_days, report_frequency_days, max_plants, base_price,
          is_active, approval_status)
       VALUES ($1, 'Gói cũ', 30, 7, 5, 200000, true, 'APPROVED') RETURNING id`,
      [profileId],
    )) as { id: string }[];

    const old = await request(http).get(calendarUrl(packageId)).expect(200);
    expect(old.body).toMatchObject({
      configured: false,
      durationDays: 30,
      days: [],
    });

    const oldFields = {
      name: 'Gói cũ',
      description: 'Gói cũ đổi giá',
      durationDays: 30,
      reportFrequencyDays: 7,
      maxPlants: 5,
      basePrice: 250000,
    };
    await request(http)
      .put(`${API}/providers/me/packages/${packageId}`)
      .set(auth)
      .send(oldFields)
      .expect(400);

    const updated = await request(http)
      .put(`${API}/providers/me/packages/${packageId}`)
      .set(auth)
      .send({ ...fullPackage(), ...oldFields })
      .expect(200);
    expect(updated.body).toMatchObject({
      approvalStatus: 'PENDING',
      isActive: false,
      basePrice: '250000',
    });
    expect(updated.body.careSchedule).toHaveLength(3);
    // Đang chờ duyệt lại → khách không xem được lịch.
    await request(http).get(calendarUrl(packageId)).expect(404);
  });

  it('packageId không phải uuid → 400', async () => {
    await request(http)
      .get(`${API}/providers/packages/khong-phai-uuid/care-calendar`)
      .expect(400);
  });
});
