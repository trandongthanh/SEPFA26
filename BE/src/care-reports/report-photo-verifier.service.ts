import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';

// Mỗi lượt hỏi Cloudinary tối đa 50 id (lệnh GET, id nằm trên query). Báo cáo tối đa 50 cây × 8 ảnh = 8 lượt.
const BATCH_SIZE = 50;
// Timeout của SDK không huỷ được lệnh (chỉ setTimeout trên request) → tự cắt sau 10 giây cho cả lệnh.
const TIMEOUT_MS = 10_000;

interface CloudinaryCredentials {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

/**
 * Hỏi Cloudinary của sàn giờ tải từng ảnh báo cáo kỳ (giám sát cây, chốt 13/12) để chặn ảnh cũ
 * tải trước khi mở cửa sổ kỳ. Đọc CLOUDINARY_URL riêng và truyền khoá theo từng lệnh —
 * không đụng cấu hình toàn cục của module uploads (của VY).
 * Tắt khi không có CLOUDINARY_URL (dev) hoặc NODE_ENV=test (e2e spy service này, không gọi thật).
 */
@Injectable()
export class ReportPhotoVerifierService {
  private readonly logger = new Logger(ReportPhotoVerifierService.name);
  private readonly credentials: CloudinaryCredentials | null;
  private readonly enabled: boolean;

  constructor(config: ConfigService) {
    const raw = config.get<string>('CLOUDINARY_URL');
    this.credentials = parseCloudinaryUrl(raw);
    if (raw?.trim() && !this.credentials) {
      // Có biến mà sai dạng → kiểm link + giờ tải ảnh báo cáo bị tắt; báo to để không tắt âm thầm trên production.
      this.logger.error(
        'CLOUDINARY_URL sai dạng cloudinary://<key>:<secret>@<cloud> — tắt kiểm ảnh báo cáo kỳ',
      );
    }
    this.enabled =
      this.credentials !== null && config.get<string>('NODE_ENV') !== 'test';
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  cloudName(): string | null {
    return this.credentials?.cloudName ?? null;
  }

  /**
   * publicId → giờ tải lên. Id không có trên Cloudinary thì vắng trong Map (caller ra REPORT_PHOTO_NOT_FOUND).
   * Cloudinary lỗi / hết hạn mức (420) / quá 10 giây → 503 PHOTO_VERIFICATION_UNAVAILABLE.
   */
  async uploadedAt(
    publicIds: string[],
    orderId?: string,
  ): Promise<Map<string, Date>> {
    const result = new Map<string, Date>();
    if (publicIds.length === 0) {
      return result;
    }
    const credentials = this.credentials;
    if (!credentials) {
      throw new ServiceUnavailableException('PHOTO_VERIFICATION_UNAVAILABLE');
    }

    let timer: NodeJS.Timeout | undefined;
    // Hết 10 giây → dừng vòng lặp, không gọi tiếp các lô sau (đỡ tốn hạn mức Admin API lúc mạng nghẽn).
    let cancelled = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('CLOUDINARY_TIMEOUT')),
        TIMEOUT_MS,
      );
    });
    const work = (async () => {
      for (let i = 0; i < publicIds.length; i += BATCH_SIZE) {
        if (cancelled) {
          break;
        }
        const chunk = publicIds.slice(i, i + BATCH_SIZE);
        const response = (await cloudinary.api.resources_by_ids(chunk, {
          cloud_name: credentials.cloudName,
          api_key: credentials.apiKey,
          api_secret: credentials.apiSecret,
          resource_type: 'image',
          type: 'upload',
        })) as { resources?: { public_id: string; created_at: string }[] };
        for (const resource of response.resources ?? []) {
          result.set(resource.public_id, new Date(resource.created_at));
        }
      }
      return result;
    })();
    // Nhánh thua cuộc đua không được thành unhandled rejection.
    work.catch(() => undefined);

    try {
      return await Promise.race([work, timeout]);
    } catch (error: unknown) {
      // Lỗi SDK kèm request_options (có api_key:api_secret) → chỉ log mã + câu lỗi, đã che khoá.
      this.logger.warn(
        `PHOTO_VERIFICATION_UNAVAILABLE orderId=${orderId ?? '-'} ${describeError(error, credentials)}`,
      );
      throw new ServiceUnavailableException('PHOTO_VERIFICATION_UNAVAILABLE');
    } finally {
      cancelled = true;
      clearTimeout(timer);
    }
  }
}

/** cloudinary://<api_key>:<api_secret>@<cloud_name> → khoá; thiếu / sai dạng → null. */
function parseCloudinaryUrl(raw?: string): CloudinaryCredentials | null {
  if (!raw?.trim()) {
    return null;
  }
  const match = /^cloudinary:\/\/([^:@]+):([^@]+)@([^/?#]+)/.exec(raw.trim());
  if (!match) {
    return null;
  }
  return {
    apiKey: decodeURIComponent(match[1]),
    apiSecret: decodeURIComponent(match[2]),
    // Như UploadsService (new URL hạ host về chữ thường) → link ảnh trả về dùng cloud chữ thường.
    cloudName: match[3].toLowerCase(),
  };
}

function describeError(
  error: unknown,
  credentials: CloudinaryCredentials,
): string {
  let httpCode: unknown;
  let message: unknown;
  if (error instanceof Error) {
    message = error.message;
  } else if (error && typeof error === 'object') {
    const plain = error as {
      http_code?: unknown;
      message?: unknown;
      error?: { http_code?: unknown; message?: unknown };
    };
    httpCode = plain.http_code ?? plain.error?.http_code;
    message = plain.message ?? plain.error?.message;
  }
  let text = typeof message === 'string' ? message : 'unknown';
  // Che khoá ở cả dạng gốc lẫn dạng mã hoá URL, phần userinfo của URL và header Basic.
  for (const secret of [
    credentials.apiSecret,
    encodeURIComponent(credentials.apiSecret),
    credentials.apiKey,
    encodeURIComponent(credentials.apiKey),
  ]) {
    text = text.split(secret).join('***');
  }
  text = text
    .replace(/:\/\/[^/\s@]+@/g, '://***@')
    .replace(/Basic\s+[A-Za-z0-9+/=]+/g, 'Basic ***')
    .slice(0, 200);
  return `http_code=${typeof httpCode === 'number' ? httpCode : '-'} message=${text}`;
}
