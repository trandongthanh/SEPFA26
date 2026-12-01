import request from 'supertest';
import type { App } from 'supertest/types';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';

const API = '/api/v1';

/** GET /banks — danh sách ngân hàng tĩnh cho ô chọn bankBin, không cần đăng nhập. */
describe('Banks: danh sách ngân hàng (e2e)', () => {
  let ctx: AuthTestApp;
  let http: App;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer() as App;
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  it('GET /banks không token → 200, mảng có bin/shortName/name', async () => {
    const res = await request(http).get(`${API}/banks`).expect(200);
    const banks = res.body as Record<string, unknown>[];
    expect(Array.isArray(banks)).toBe(true);
    expect(banks.length).toBeGreaterThan(0);
    for (const bank of banks) {
      expect(bank).toEqual(
        expect.objectContaining({
          bin: expect.stringMatching(/^\d{6}$/),
          shortName: expect.any(String),
          name: expect.any(String),
        }),
      );
    }
    expect(banks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ bin: '970422', shortName: 'MBBank' }),
        expect.objectContaining({ bin: '970436', shortName: 'Vietcombank' }),
      ]),
    );
  });
});
