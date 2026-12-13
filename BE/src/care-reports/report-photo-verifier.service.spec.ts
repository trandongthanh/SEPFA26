/* eslint-disable @typescript-eslint/prefer-promise-reject-errors --
   SDK Cloudinary reject bằng object thường (không phải Error) — test phải giả đúng shape đó. */
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';
import { ReportPhotoVerifierService } from './report-photo-verifier.service';

const CLOUDINARY_URL = 'cloudinary://key123:secret456@lancare';
const API_SECRET = 'secret456';
const TIMEOUT_MS = 10_000;

const makeService = (env: Record<string, string | undefined>) =>
  new ReportPhotoVerifierService({
    get: jest.fn((key: string) => env[key]),
  } as unknown as ConfigService);

const enabledService = () =>
  makeService({ CLOUDINARY_URL, NODE_ENV: 'development' });

type SdkResource = { public_id: string; created_at: string };
type SdkCall = [ids: string[], options: Record<string, unknown>];

/** Thay `cloudinary.api.resources_by_ids` bằng hàm giả — không gọi mạng. */
const mockSdk = (
  impl: (ids: string[]) => Promise<{ resources: SdkResource[] }>,
) =>
  jest
    .spyOn(cloudinary.api, 'resources_by_ids')
    .mockImplementation(((ids: string[]) => impl(ids)) as never);

const callsOf = (spy: jest.SpyInstance): SdkCall[] => {
  const calls: unknown[] = spy.mock.calls;
  return calls as SdkCall[];
};

/** SDK trả đủ mọi id được hỏi, giờ tải cố định. */
const allFound =
  (createdAt = '2026-12-12T17:30:00Z') =>
  (ids: string[]) =>
    Promise.resolve({
      resources: ids.map((public_id) => ({
        public_id,
        created_at: createdAt,
      })),
    });

/** Bắt lỗi của promise để soi (không dùng `rejects` vì cần kiểm nhiều thứ trên cùng một lỗi). */
const catchError = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Mong đợi promise bị reject nhưng lại resolve');
};

const expectUnavailable = (error: unknown) => {
  expect(error).toBeInstanceOf(ServiceUnavailableException);
  const exception = error as ServiceUnavailableException;
  expect(exception.getStatus()).toBe(503);
  expect(exception.message).toBe('PHOTO_VERIFICATION_UNAVAILABLE');
  // Thân lỗi trả cho client không được chứa secret / key.
  const body = JSON.stringify(exception.getResponse());
  expect(body).not.toContain(API_SECRET);
  expect(body).not.toContain('key123');
};

describe('ReportPhotoVerifierService', () => {
  let logSpies: jest.SpyInstance[];

  beforeEach(() => {
    // Chặn log ra console + giữ lại để soi không lộ secret.
    logSpies = (['error', 'warn', 'log', 'debug', 'verbose'] as const).map(
      (level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const loggedText = () =>
    logSpies
      .flatMap((spy) => spy.mock.calls as unknown[][])
      .flat()
      .map((arg) => {
        if (arg instanceof Error) {
          return `${arg.message} ${arg.stack ?? ''} ${JSON.stringify(arg)}`;
        }
        return typeof arg === 'string' ? arg : JSON.stringify(arg);
      })
      .join('\n');

  describe('isEnabled / cloudName', () => {
    it('có CLOUDINARY_URL và NODE_ENV khác test → bật', () => {
      expect(
        makeService({ CLOUDINARY_URL, NODE_ENV: 'development' }).isEnabled(),
      ).toBe(true);
      expect(
        makeService({ CLOUDINARY_URL, NODE_ENV: 'production' }).isEnabled(),
      ).toBe(true);
    });

    it('NODE_ENV chưa đặt nhưng có CLOUDINARY_URL → vẫn bật (chỉ tắt đúng khi là test)', () => {
      expect(makeService({ CLOUDINARY_URL }).isEnabled()).toBe(true);
    });

    it('NODE_ENV = test → tắt dù có CLOUDINARY_URL (e2e dùng spy)', () => {
      expect(
        makeService({ CLOUDINARY_URL, NODE_ENV: 'test' }).isEnabled(),
      ).toBe(false);
    });

    it('không có CLOUDINARY_URL (thiếu / chuỗi rỗng) → tắt', () => {
      expect(makeService({ NODE_ENV: 'development' }).isEnabled()).toBe(false);
      expect(
        makeService({
          CLOUDINARY_URL: '',
          NODE_ENV: 'development',
        }).isEnabled(),
      ).toBe(false);
    });

    it('cloudName lấy từ phần sau @ của CLOUDINARY_URL', () => {
      expect(enabledService().cloudName()).toBe('lancare');
      expect(
        makeService({
          CLOUDINARY_URL: 'cloudinary://111:abc_DEF-xyz@other-cloud',
          NODE_ENV: 'production',
        }).cloudName(),
      ).toBe('other-cloud');
    });

    it('cloud viết hoa trong CLOUDINARY_URL → hạ chữ thường (khớp link ảnh UploadsService trả về)', () => {
      expect(
        makeService({
          CLOUDINARY_URL: 'cloudinary://key123:secret456@LanCare',
          NODE_ENV: 'development',
        }).cloudName(),
      ).toBe('lancare');
    });

    it('CLOUDINARY_URL có giá trị nhưng sai dạng → tắt + log error (không tắt âm thầm)', () => {
      const service = makeService({
        CLOUDINARY_URL: 'cloudinary://chi-co-cloud',
        NODE_ENV: 'production',
      });
      expect(service.isEnabled()).toBe(false);
      expect(logSpies[0]).toHaveBeenCalled();
    });

    it('không có CLOUDINARY_URL → cloudName null', () => {
      expect(makeService({ NODE_ENV: 'development' }).cloudName()).toBeNull();
      expect(
        makeService({
          CLOUDINARY_URL: '',
          NODE_ENV: 'development',
        }).cloudName(),
      ).toBeNull();
    });
  });

  describe('uploadedAt', () => {
    it('[] → không gọi SDK, trả Map rỗng', async () => {
      const sdk = mockSdk(allFound());

      const result = await enabledService().uploadedAt([]);

      expect(result).toBeInstanceOf(Map);
      expect(result.size).toBe(0);
      expect(sdk).not.toHaveBeenCalled();
    });

    it('gọi SDK với đúng id và cloud_name / api_key / api_secret parse từ CLOUDINARY_URL', async () => {
      const sdk = mockSdk(allFound());

      await enabledService().uploadedAt(['lancare-hub/a', 'lancare-hub/b']);

      expect(sdk).toHaveBeenCalledTimes(1);
      const [ids, options] = callsOf(sdk)[0];
      expect(ids).toEqual(['lancare-hub/a', 'lancare-hub/b']);
      expect(options).toMatchObject({
        cloud_name: 'lancare',
        api_key: 'key123',
        api_secret: 'secret456',
      });
    });

    it('trả Map publicId → Date đúng giờ created_at của Cloudinary', async () => {
      mockSdk(() =>
        Promise.resolve({
          resources: [
            { public_id: 'lancare-hub/a', created_at: '2026-12-12T16:59:59Z' },
            { public_id: 'lancare-hub/b', created_at: '2026-12-12T17:00:01Z' },
          ],
        }),
      );

      const result = await enabledService().uploadedAt([
        'lancare-hub/a',
        'lancare-hub/b',
      ]);

      expect(result.size).toBe(2);
      expect(result.get('lancare-hub/a')).toBeInstanceOf(Date);
      expect(result.get('lancare-hub/a')).toEqual(
        new Date('2026-12-12T16:59:59Z'),
      );
      expect(result.get('lancare-hub/b')?.toISOString()).toBe(
        '2026-12-12T17:00:01.000Z',
      );
    });

    it('id vắng trên Cloudinary → không có trong Map, KHÔNG ném lỗi (caller tự ra NOT_FOUND)', async () => {
      mockSdk(() =>
        Promise.resolve({
          resources: [
            { public_id: 'lancare-hub/a', created_at: '2026-12-12T17:30:00Z' },
          ],
        }),
      );

      const result = await enabledService().uploadedAt([
        'lancare-hub/a',
        'lancare-hub/khong-co',
      ]);

      expect([...result.keys()]).toEqual(['lancare-hub/a']);
      expect(result.has('lancare-hub/khong-co')).toBe(false);
    });

    it('mọi id đều vắng (resources rỗng) → Map rỗng, không ném lỗi', async () => {
      mockSdk(() => Promise.resolve({ resources: [] }));

      const result = await enabledService().uploadedAt(['lancare-hub/x']);

      expect(result.size).toBe(0);
    });

    it('đúng 50 id → 1 lượt gọi; 51 id → 2 lượt (50 + 1)', async () => {
      const sdk = mockSdk(allFound());
      const ids = Array.from({ length: 51 }, (_, i) => `lancare-hub/p${i}`);

      await enabledService().uploadedAt(ids.slice(0, 50));
      expect(sdk).toHaveBeenCalledTimes(1);
      expect(callsOf(sdk)[0][0]).toHaveLength(50);

      sdk.mockClear();
      await enabledService().uploadedAt(ids);
      expect(callsOf(sdk).map(([chunk]) => chunk.length)).toEqual([50, 1]);
    });

    it('105 id → 3 lượt gọi (50 / 50 / 5), không sót không lặp, lượt nào cũng kèm đủ khoá', async () => {
      const sdk = mockSdk(allFound('2026-12-12T18:00:00Z'));
      const ids = Array.from({ length: 105 }, (_, i) => `lancare-hub/p${i}`);

      const result = await enabledService().uploadedAt(ids);

      expect(sdk).toHaveBeenCalledTimes(3);
      const calls = callsOf(sdk);
      expect(calls.map(([chunk]) => chunk.length)).toEqual([50, 50, 5]);
      expect(calls.flatMap(([chunk]) => chunk)).toEqual(ids);
      for (const [, options] of calls) {
        expect(options).toMatchObject({
          cloud_name: 'lancare',
          api_key: 'key123',
          api_secret: 'secret456',
        });
      }
      // Gộp kết quả của cả 3 lô.
      expect(result.size).toBe(105);
      expect(result.get('lancare-hub/p0')).toEqual(
        new Date('2026-12-12T18:00:00Z'),
      );
      expect(result.get('lancare-hub/p104')).toEqual(
        new Date('2026-12-12T18:00:00Z'),
      );
    });

    it('SDK reject bằng object lỗi (http_code 420 — hết hạn mức) → 503 PHOTO_VERIFICATION_UNAVAILABLE', async () => {
      mockSdk(() =>
        // Shape lỗi thật của SDK Cloudinary: object thường, không phải Error.
        Promise.reject({
          error: { message: 'Rate Limit Exceeded', http_code: 420 },
        }),
      );

      const error = await catchError(
        enabledService().uploadedAt(['lancare-hub/a']),
      );

      expectUnavailable(error);
    });

    it('SDK reject bằng object phẳng { http_code, message } → 503', async () => {
      mockSdk(() =>
        Promise.reject({ http_code: 500, message: 'Internal Server Error' }),
      );

      expectUnavailable(
        await catchError(enabledService().uploadedAt(['lancare-hub/a'])),
      );
    });

    it('SDK reject bằng Error (rớt mạng) → 503', async () => {
      mockSdk(() => Promise.reject(new Error('getaddrinfo ENOTFOUND')));

      expectUnavailable(
        await catchError(enabledService().uploadedAt(['lancare-hub/a'])),
      );
    });

    it('SDK ném lỗi đồng bộ (không trả promise) → vẫn 503', async () => {
      jest.spyOn(cloudinary.api, 'resources_by_ids').mockImplementation((() => {
        throw new Error('Must supply api_key');
      }) as never);

      expectUnavailable(
        await catchError(enabledService().uploadedAt(['lancare-hub/a'])),
      );
    });

    it('một lô lỗi giữa chừng (lô 2 trong 3) → cả lệnh 503, không trả Map thiếu', async () => {
      let call = 0;
      mockSdk((ids) => {
        call += 1;
        return call === 2
          ? Promise.reject({
              error: { message: 'Server Error', http_code: 500 },
            })
          : allFound()(ids);
      });
      const ids = Array.from({ length: 105 }, (_, i) => `lancare-hub/p${i}`);

      expectUnavailable(await catchError(enabledService().uploadedAt(ids)));
    });

    it('lỗi SDK có chứa api_secret → không lộ ra thân lỗi lẫn log', async () => {
      mockSdk(() =>
        Promise.reject({
          error: { message: 'Unauthorized', http_code: 401 },
          // Lỗi SDK kèm cấu hình request (có key) — không được in / trả nguyên object này.
          request_options: {
            auth: `key123:${API_SECRET}`,
            url: `https://key123:${API_SECRET}@api.cloudinary.com/v1_1/lancare/resources/image/upload`,
          },
        }),
      );

      const error = await catchError(
        enabledService().uploadedAt(['lancare-hub/a']),
      );

      expectUnavailable(error);
      const exception = error as ServiceUnavailableException;
      expect(String(exception.stack ?? '')).not.toContain(API_SECRET);
      expect(JSON.stringify(exception.cause ?? null)).not.toContain(API_SECRET);
      expect(loggedText()).not.toContain(API_SECRET);
    });

    it('secret có ký tự mã hoá URL, câu lỗi in URL / header Basic → log không lộ khoá ở dạng nào; log có orderId', async () => {
      const rawSecret = 'se+cr@t/789';
      const encoded = encodeURIComponent(rawSecret);
      const basic = Buffer.from(`key123:${rawSecret}`).toString('base64');
      mockSdk(() =>
        Promise.reject(
          new Error(
            `connect ETIMEDOUT https://key123:${encoded}@api.cloudinary.com/x Authorization: Basic ${basic}`,
          ),
        ),
      );
      const service = makeService({
        CLOUDINARY_URL: `cloudinary://key123:${encoded}@lancare`,
        NODE_ENV: 'development',
      });

      expectUnavailable(
        await catchError(service.uploadedAt(['lancare-hub/a'], 'order-1')),
      );

      const logged = loggedText();
      expect(logged).toContain('orderId=order-1');
      expect(logged).not.toContain(rawSecret);
      expect(logged).not.toContain(encoded);
      expect(logged).not.toContain(basic);
      expect(logged).not.toContain('key123');
    });

    it('quá 10 giây → không gọi tiếp các lô sau', async () => {
      jest.useFakeTimers();
      const spy = mockSdk(
        (ids) =>
          new Promise((resolve) => {
            setTimeout(() => {
              void allFound()(ids).then(resolve);
            }, 10_500);
          }),
      );
      const ids = Array.from({ length: 120 }, (_, i) => `lancare-hub/p${i}`);

      const pending = catchError(enabledService().uploadedAt(ids));
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
      expectUnavailable(await pending);
      // Lô 1 trả lời muộn ở giây 10.5 → vòng lặp phải dừng, không gọi lô 2, 3.
      await jest.advanceTimersByTimeAsync(30_000);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('SDK treo → 503 sau đúng 10 giây (không chờ vô hạn)', async () => {
      jest.useFakeTimers();
      mockSdk(() => new Promise(() => undefined));

      let settled = false;
      const pending = catchError(
        enabledService().uploadedAt(['lancare-hub/a']),
      ).then((error) => {
        settled = true;
        return error;
      });

      await jest.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      expect(settled).toBe(false);

      await jest.advanceTimersByTimeAsync(1);
      expectUnavailable(await pending);
      expect(settled).toBe(true);
    });

    it('SDK trả lời trước 10 giây → kết quả bình thường, hết 10 giây không sinh lỗi muộn', async () => {
      jest.useFakeTimers();
      mockSdk(
        (ids) =>
          new Promise((resolve) => {
            setTimeout(() => {
              void allFound()(ids).then(resolve);
            }, 9_000);
          }),
      );

      const pending = enabledService().uploadedAt(['lancare-hub/a']);
      await jest.advanceTimersByTimeAsync(9_000);
      const result = await pending;

      expect(result.get('lancare-hub/a')).toEqual(
        new Date('2026-12-12T17:30:00Z'),
      );
      // Chạy nốt đồng hồ: không được có unhandled rejection từ nhánh timeout.
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
    });
  });
});
