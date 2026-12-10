import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrchidSpecies } from '../src/orchid-species/entities/orchid-species.entity';
import { toSearchText } from '../src/orchid-species/search-text';

const API = '/api/v1';

// Dữ liệu riêng của test (mã bắt đầu "e2e-"), xoá trước và sau để không đụng danh mục thật.
const ROWS = [
  {
    code: 'e2e-phalaenopsis-hybrid',
    vietnameseName: 'Hồ điệp',
    otherNames: 'Lan hồ điệp lai',
    scientificName: 'Phalaenopsis (lai)',
    genus: 'Phalaenopsis',
    kind: 'HYBRID_GROUP' as const,
    sortOrder: 1,
  },
  {
    code: 'e2e-dendrobium-anosmum',
    vietnameseName: 'Phi điệp tím',
    otherNames: 'Giả hạc',
    scientificName: 'Dendrobium anosmum',
    genus: 'Dendrobium',
    kind: 'SPECIES' as const,
    sortOrder: 30,
  },
  {
    // Tên bắt đầu bằng "ho" → dùng để kiểm dòng khớp đầu tên đứng trước.
    code: 'e2e-dendrobium-aphyllum',
    vietnameseName: 'Hoàng thảo hạc vỹ',
    otherNames: null,
    scientificName: 'Dendrobium aphyllum',
    genus: 'Dendrobium',
    kind: 'SPECIES' as const,
    sortOrder: 40,
  },
  {
    code: 'e2e-hidden',
    vietnameseName: 'Phi điệp đã ẩn',
    otherNames: null,
    scientificName: 'Dendrobium hiddenum',
    genus: 'Dendrobium',
    kind: 'SPECIES' as const,
    sortOrder: 0,
    isActive: false,
  },
];

/** GET /orchid-species — danh mục loại lan cho ô chọn có tìm kiếm, không cần đăng nhập. */
describe('Danh mục loại lan (e2e)', () => {
  let ctx: AuthTestApp;
  let http: App;
  let dataSource: DataSource;

  const clean = () =>
    dataSource
      .createQueryBuilder()
      .delete()
      .from(OrchidSpecies)
      .where('code LIKE :prefix', { prefix: 'e2e-%' })
      .execute();

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer() as App;
    dataSource = ctx.app.get(DataSource);
    await clean();
    await dataSource.getRepository(OrchidSpecies).save(
      ROWS.map((row) => ({
        ...row,
        source: 'Kew POWO',
        searchText: toSearchText(
          row.vietnameseName,
          row.otherNames,
          row.scientificName,
        ),
      })),
    );
  });

  afterAll(async () => {
    if (dataSource) await clean();
    await ctx?.app.close();
  });

  const codes = (body: unknown) =>
    (body as { code: string }[])
      .map((item) => item.code)
      .filter((code) => code.startsWith('e2e-'));

  it('không token → 200, cache 1 giờ, chỉ trả cột công khai, ẩn dòng is_active = false', async () => {
    const res = await request(http)
      .get(`${API}/orchid-species`)
      .query({ limit: 100 })
      .expect(200);
    expect(res.headers['cache-control']).toBe('public, max-age=3600');
    const items = res.body as Record<string, unknown>[];
    expect(codes(items)).toEqual([
      'e2e-phalaenopsis-hybrid',
      'e2e-dendrobium-anosmum',
      'e2e-dendrobium-aphyllum',
    ]);
    expect(items.find((i) => i.code === 'e2e-dendrobium-anosmum')).toEqual({
      id: expect.any(String),
      code: 'e2e-dendrobium-anosmum',
      vietnameseName: 'Phi điệp tím',
      otherNames: 'Giả hạc',
      scientificName: 'Dendrobium anosmum',
      genus: 'Dendrobium',
      kind: 'SPECIES',
    });
  });

  it.each([
    ['không dấu', 'phi diep'],
    ['có dấu, viết hoa', 'PHI ĐIỆP'],
    ['tên gọi khác', 'gia hac'],
    ['tên khoa học', 'anosmum'],
  ])('tìm %s ("%s") → ra Phi điệp tím', async (_label, q) => {
    const res = await request(http)
      .get(`${API}/orchid-species`)
      .query({ q })
      .expect(200);
    expect(codes(res.body)).toContain('e2e-dendrobium-anosmum');
    expect(codes(res.body)).not.toContain('e2e-hidden');
  });

  it('dòng có tên bắt đầu bằng từ khoá đứng trước dòng chỉ chứa từ khoá', async () => {
    // "dendrobium" khớp giữa chuỗi cả hai dòng Dendrobium → cùng hạng, theo sort_order (30 trước 40).
    const res = await request(http)
      .get(`${API}/orchid-species`)
      .query({ q: 'dendrobium' })
      .expect(200);
    expect(codes(res.body)).toEqual([
      'e2e-dendrobium-anosmum',
      'e2e-dendrobium-aphyllum',
    ]);

    const prefix = await request(http)
      .get(`${API}/orchid-species`)
      .query({ q: 'ho' })
      .expect(200);
    // "Hồ điệp" và "Hoàng thảo hạc vỹ" khớp đầu tên → trước; Phi điệp không có "ho".
    expect(codes(prefix.body).slice(0, 2)).toEqual([
      'e2e-phalaenopsis-hybrid',
      'e2e-dendrobium-aphyllum',
    ]);
  });

  it('ký tự % không thành "khớp mọi thứ"', async () => {
    const res = await request(http)
      .get(`${API}/orchid-species`)
      .query({ q: '%' })
      .expect(200);
    expect(codes(res.body)).toEqual([]);
  });

  it('limit cắt số dòng; q dài hơn 100 ký tự hoặc limit ngoài 1–100 → 400', async () => {
    const res = await request(http)
      .get(`${API}/orchid-species`)
      .query({ limit: 1 })
      .expect(200);
    expect((res.body as unknown[]).length).toBe(1);

    await request(http)
      .get(`${API}/orchid-species`)
      .query({ q: 'a'.repeat(101) })
      .expect(400);
    await request(http)
      .get(`${API}/orchid-species`)
      .query({ limit: 0 })
      .expect(400);
    await request(http)
      .get(`${API}/orchid-species`)
      .query({ limit: 101 })
      .expect(400);
  });
});
