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

  it('GET /banks không token → 200, mảng có bin/code/shortName/name/logo/transferSupported, cache 1 ngày', async () => {
    const res = await request(http).get(`${API}/banks`).expect(200);
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    const banks = res.body as Record<string, unknown>[];
    expect(Array.isArray(banks)).toBe(true);
    expect(banks.length).toBeGreaterThan(0);
    for (const bank of banks) {
      expect(bank).toEqual({
        bin: expect.stringMatching(/^\d{6}$/),
        code: expect.any(String),
        shortName: expect.any(String),
        name: expect.any(String),
        logo: expect.stringMatching(/^https:\/\//),
        transferSupported: expect.any(Boolean),
      });
    }
    expect(banks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bin: '970422',
          code: 'MB',
          shortName: 'MBBank',
          logo: 'https://cdn.vietqr.io/img/MB.png',
        }),
        expect.objectContaining({
          bin: '970436',
          code: 'VCB',
          shortName: 'Vietcombank',
          logo: 'https://cdn.vietqr.io/img/VCB.png',
        }),
      ]),
    );
  });
});
