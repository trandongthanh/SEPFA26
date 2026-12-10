import {
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DistanceService, GOONG_DISTANCE_MATRIX_URL } from './distance.service';
import { haversineKm, ROAD_FACTOR } from './shipping-fee';

const HOME = { lat: 10.7769, lng: 106.7009 };
const GARDEN = { lat: 10.8231, lng: 106.6297 };
const KEY = 'test-goong-key';

const makeService = (apiKey: string | undefined) =>
  new DistanceService({
    get: jest.fn((key: string) =>
      key === 'GOONG_API_KEY' ? apiKey : undefined,
    ),
  } as unknown as ConfigService);

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// Response đo được của Goong (đúng shape gọi thật 08/12).
const okMeters = (value: unknown) =>
  jsonResponse({
    rows: [
      {
        elements: [
          {
            distance: { text: 'x km', value },
            duration: { text: 'x phút', value: 60 },
            status: 'OK',
          },
        ],
      },
    ],
  });

const ROUTE_NOT_FOUND = new UnprocessableEntityException(
  'PICKUP_ROUTE_NOT_FOUND',
);
const UNAVAILABLE = new ServiceUnavailableException(
  'DISTANCE_SERVICE_UNAVAILABLE',
);

describe('DistanceService', () => {
  let fetchMock: jest.SpyInstance;
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('thiếu key (dev/test) → chim bay × 1.3, làm tròn 2 số lẻ, không gọi Goong', async () => {
    const km = await makeService('').getKm(HOME, GARDEN);

    const expected =
      Math.round(haversineKm(HOME, GARDEN) * ROAD_FACTOR * 100) / 100;
    expect(km).toBe(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('có key → GET DistanceMatrix đúng query (lat,lng, vehicle=car, key), có timeout', async () => {
    fetchMock.mockResolvedValue(okMeters(10595));

    const km = await makeService(KEY).getKm(HOME, GARDEN);

    expect(km).toBe(10.6);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(
      GOONG_DISTANCE_MATRIX_URL,
    );
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      origins: '10.7769,106.7009',
      destinations: '10.8231,106.6297',
      vehicle: 'car',
      api_key: KEY,
    });
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('12.345 m → 12.35 km (làm tròn 2 số lẻ)', async () => {
    fetchMock.mockResolvedValue(okMeters(12345));

    await expect(makeService(KEY).getKm(HOME, GARDEN)).resolves.toBe(12.35);
  });

  it.each([
    [995, 1.0],
    [1005, 1.01],
    [1015, 1.02],
    [4995, 5.0],
    [9995, 10.0],
  ])(
    '%i m → %d km: làm tròn từ mét, không lệch 0,01 km do dấu phẩy động (ranh bậc phí)',
    async (meters, km) => {
      fetchMock.mockResolvedValue(okMeters(meters));

      await expect(makeService(KEY).getKm(HOME, GARDEN)).resolves.toBe(km);
    },
  );

  it('key có khoảng trắng / xuống dòng → gửi key đã trim', async () => {
    fetchMock.mockResolvedValue(okMeters(10595));

    await makeService(`  ${KEY}\n`).getKm(HOME, GARDEN);

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(new URL(url).searchParams.get('api_key')).toBe(KEY);
  });

  it('key chỉ toàn khoảng trắng → coi như thiếu key (chim bay, không gọi Goong)', async () => {
    await makeService('   ').getKm(HOME, GARDEN);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('2 điểm trùng nhau: Goong trả value 0 → 0 km', async () => {
    fetchMock.mockResolvedValue(okMeters(0));

    await expect(makeService(KEY).getKm(HOME, HOME)).resolves.toBe(0);
  });

  it('HTTP 400 {"rows":[],"status":"NOT_FOUND"} (ghim giữa biển) → 422', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ rows: [], status: 'NOT_FOUND' }, 400),
    );

    await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
      ROUTE_NOT_FOUND,
    );
  });

  it.each(['ZERO_RESULTS', 'NOT_FOUND'])(
    '200 nhưng element status %s → 422',
    async (elementStatus) => {
      fetchMock.mockResolvedValue(
        jsonResponse({ rows: [{ elements: [{ status: elementStatus }] }] }),
      );

      await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
        ROUTE_NOT_FOUND,
      );
    },
  );

  it('200 + status cấp trên NOT_FOUND → 422', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ rows: [], status: 'NOT_FOUND' }),
    );

    await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
      ROUTE_NOT_FOUND,
    );
  });

  it.each([
    ['rows rỗng', { rows: [] }],
    ['object rỗng', {}],
    ['hết hạn mức kiểu 200', { rows: [], status: 'OVER_QUERY_LIMIT' }],
    ['bị từ chối kiểu 200', { status: 'REQUEST_DENIED' }],
    ['error object', { error: { message: 'x' } }],
    ['element không có status', { rows: [{ elements: [{}] }] }],
    [
      'element OVER_QUERY_LIMIT',
      { rows: [{ elements: [{ status: 'OVER_QUERY_LIMIT' }] }] },
    ],
    [
      'element UNKNOWN_ERROR',
      { rows: [{ elements: [{ status: 'UNKNOWN_ERROR' }] }] },
    ],
    [
      'element OK không có distance',
      { rows: [{ elements: [{ status: 'OK' }] }] },
    ],
  ])(
    '200 nhưng %s → 503 (lỗi dịch vụ, không bắt khách ghim lại)',
    async (_, body) => {
      fetchMock.mockResolvedValue(jsonResponse(body));

      await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
        UNAVAILABLE,
      );
    },
  );

  it.each([['[]'], ['"ok"'], ['123'], ['null'], ['']])(
    '200 body %s (không phải JSON object) → 503',
    async (raw) => {
      fetchMock.mockResolvedValue(new Response(raw, { status: 200 }));

      await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
        UNAVAILABLE,
      );
    },
  );

  it.each([404, 500, 502])(
    'HTTP %i kèm body NOT_FOUND → 503 (lỗi hạ tầng, không đổ cho khách)',
    async (status) => {
      fetchMock.mockResolvedValue(
        jsonResponse({ rows: [], status: 'NOT_FOUND' }, status),
      );

      await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
        UNAVAILABLE,
      );
    },
  );

  it.each([
    [
      403,
      { error: { code: 'API_KEY_INVALID', message: 'An invalid api_key' } },
    ],
    [429, { error: { code: 'RATE_LIMIT', message: 'Too many requests' } }],
    [500, { error: { message: 'internal' } }],
    [400, { error: { message: 'bad request' } }],
  ])('HTTP %i không phải NOT_FOUND → 503', async (status, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body, status));

    await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
      UNAVAILABLE,
    );
  });

  it('timeout / lỗi mạng → 503', async () => {
    fetchMock.mockRejectedValue(
      new DOMException('The operation timed out', 'TimeoutError'),
    );

    await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
      UNAVAILABLE,
    );
  });

  it('body không phải JSON → 503', async () => {
    fetchMock.mockResolvedValue(new Response('<html>', { status: 200 }));

    await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
      UNAVAILABLE,
    );
  });

  it.each([undefined, null, '10595', -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'element OK nhưng distance.value lạ (%p) → 503, không đoán phí',
    async (value) => {
      fetchMock.mockResolvedValue(okMeters(value));

      await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
        UNAVAILABLE,
      );
    },
  );

  it('log lỗi không bao giờ chứa key, kể cả khi body/lỗi in lại URL có key', async () => {
    const leakedUrl = `${GOONG_DISTANCE_MATRIX_URL}?api_key=${KEY}`;
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'API_KEY_INVALID' } }, 403),
      )
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(
        new Response(`502 upstream ${leakedUrl}`, { status: 502 }),
      )
      .mockRejectedValueOnce(new Error(`Request to ${leakedUrl} failed`))
      .mockResolvedValueOnce(
        jsonResponse({ rows: [{ elements: [{ status: 'OK' }] }], echo: KEY }),
      );
    const service = makeService(KEY);

    for (let i = 0; i < 5; i++) {
      await expect(service.getKm(HOME, GARDEN)).rejects.toThrow(UNAVAILABLE);
    }

    expect(errorLog).toHaveBeenCalledTimes(5);
    for (const [message] of errorLog.mock.calls as [string][]) {
      expect(message).not.toContain(KEY);
      expect(message).toContain('Goong DistanceMatrix lỗi');
    }
  });
});

describe('DistanceService — lỗi không phải Error', () => {
  afterEach(() => jest.restoreAllMocks());

  it('fetch ném giá trị không phải Error → 503', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(global, 'fetch').mockRejectedValue('boom');

    await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
      UNAVAILABLE,
    );
  });

  it('header 200 về nhưng đọc body bị đứt (res.text() reject) → 503', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const res = new Response('{}', { status: 200 });
    jest.spyOn(res, 'text').mockRejectedValue(new TypeError('terminated'));
    jest.spyOn(global, 'fetch').mockResolvedValue(res);

    await expect(makeService(KEY).getKm(HOME, GARDEN)).rejects.toThrow(
      UNAVAILABLE,
    );
  });
});
