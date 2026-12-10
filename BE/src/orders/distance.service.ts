import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GpsPoint, haversineKm, ROAD_FACTOR } from './shipping-fee';

// Goong DistanceMatrix — cùng nhà cung cấp bản đồ với FE/Mobile (điểm khách ghim trên bản đồ Goong).
export const GOONG_DISTANCE_MATRIX_URL =
  'https://rsapi.goong.io/DistanceMatrix';
const GOONG_TIMEOUT_MS = 5_000;

// Shape tối thiểu của response. Đo được: `rows[0].elements[0]` có `status: 'OK'` + `distance.value` (mét),
// KHÔNG có `status` cấp trên. Ghim chỗ không có đường bộ nối tới (giữa biển, nước ngoài) → HTTP 400
// `{"rows":[],"status":"NOT_FOUND"}`. Đảo có phà (Phú Quốc, Cát Bà, Lý Sơn) vẫn đo được bình thường.
interface DistanceMatrixResponse {
  status?: unknown;
  rows?: Array<{
    elements?: Array<{ status?: unknown; distance?: { value?: unknown } }>;
  }>;
}

// Trạng thái phần tử nghĩa là "không có đường giữa 2 điểm" → lỗi do điểm ghim, không phải lỗi dịch vụ.
const NO_ROUTE_ELEMENT_STATUSES = new Set(['ZERO_RESULTS', 'NOT_FOUND']);

// Goong nhận toạ độ dạng "lat,lng".
const toLatLng = (p: GpsPoint) => `${p.lat},${p.lng}`;

/**
 * Khoảng cách đường bộ giữa 2 điểm GPS (km, 2 số lẻ) — dùng tính phí đi lấy cây.
 * - Có GOONG_API_KEY → Goong DistanceMatrix, đi ô tô (`vehicle=car`). Gọi thử 08/12: cùng 2 điểm gọi lặp
 *   ra cùng số mét → phí xem trước khớp phí lúc tạo đơn (cả hai đều đo chiều khách → vườn).
 * - Thiếu key → chim bay × 1.3. Chỉ xảy ra ở development/test: production thiếu key thì BE không
 *   khởi động (env.validation.ts) — không bao giờ âm thầm tính sai phí trên môi trường thật.
 * - Goong lỗi → 503 (không đoán phí); không có đường đi → 422 (vị trí khách ghim sai chỗ).
 * - Goong tự kéo điểm ghim lệch vào con đường gần nhất rồi mới đo; điểm quá xa do trần km của
 *   bảng phí (admin chỉnh) chặn bằng PICKUP_TOO_FAR ở OrdersService, không xử lý ở đây.
 * - Key nằm trong query string → KHÔNG log URL, che key khỏi mọi chuỗi log.
 */
@Injectable()
export class DistanceService {
  private readonly logger = new Logger(DistanceService.name);

  constructor(private readonly config: ConfigService) {}

  async getKm(from: GpsPoint, to: GpsPoint): Promise<number> {
    // trim: secret dán từ dashboard hay dính khoảng trắng / xuống dòng → Goong báo key sai.
    const apiKey = this.config.get<string>('GOONG_API_KEY')?.trim();
    if (!apiKey) {
      this.logger.warn(
        'Thiếu GOONG_API_KEY — dùng đường chim bay × 1.3 (chỉ dev/test)',
      );
      return roundKm(haversineKm(from, to) * ROAD_FACTOR);
    }

    const query = new URLSearchParams({
      origins: toLatLng(from),
      destinations: toLatLng(to),
      vehicle: 'car',
      api_key: apiKey,
    });

    let status: number;
    let text: string;
    try {
      const res = await fetch(
        `${GOONG_DISTANCE_MATRIX_URL}?${query.toString()}`,
        { signal: AbortSignal.timeout(GOONG_TIMEOUT_MS) },
      );
      status = res.status;
      text = await res.text();
    } catch (err) {
      // Lỗi mạng/timeout (kể cả đứt giữa lúc đọc body).
      const detail =
        err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      return this.unavailable(detail, apiKey);
    }

    const body = parseObject(text);
    const ok2xx = status >= 200 && status < 300;

    // Goong báo không có đường (HTTP 400 + NOT_FOUND) → khách ghim sai chỗ, không phải lỗi dịch vụ.
    // Chỉ tin NOT_FOUND khi đi kèm 400/2xx: 404/5xx có body NOT_FOUND là lỗi hạ tầng → 503.
    if ((status === 400 || ok2xx) && body?.status === 'NOT_FOUND') {
      throw new UnprocessableEntityException('PICKUP_ROUTE_NOT_FOUND');
    }
    // 403 key sai/thiếu, 429/hết hạn mức, 5xx, body không phải JSON object, hoặc 2xx mà có
    // `status` cấp trên khác OK (vd OVER_QUERY_LIMIT) → lỗi phía dịch vụ, không đoán phí.
    if (
      !ok2xx ||
      !body ||
      (body.status !== undefined && body.status !== 'OK')
    ) {
      return this.unavailable(`HTTP ${status} ${text.slice(0, 300)}`, apiKey);
    }

    const element = body.rows?.[0]?.elements?.[0];
    if (
      typeof element?.status === 'string' &&
      NO_ROUTE_ELEMENT_STATUSES.has(element.status)
    ) {
      throw new UnprocessableEntityException('PICKUP_ROUTE_NOT_FOUND');
    }
    const meters = element?.distance?.value;
    if (
      element?.status !== 'OK' ||
      typeof meters !== 'number' ||
      !Number.isFinite(meters) ||
      meters < 0
    ) {
      // Thiếu phần tử, status lạ (UNKNOWN_ERROR...) hoặc số mét không hợp lệ → shape lạ, không đoán phí.
      return this.unavailable(
        `response lạ: HTTP ${status} ${text.slice(0, 300)}`,
        apiKey,
      );
    }
    return metersToKm(meters);
  }

  // Không đo được vì phía Goong — phí lệch âm thầm khó lần hơn lỗi rõ ràng.
  // Che key khỏi chuỗi log (phòng proxy/thư viện in lại URL có ?api_key=).
  private unavailable(detail: string, apiKey: string): never {
    this.logger.error(
      `Goong DistanceMatrix lỗi: ${detail.split(apiKey).join('***')}`,
    );
    throw new ServiceUnavailableException('DISTANCE_SERVICE_UNAVAILABLE');
  }
}

// JSON object (không phải mảng/số/chuỗi/null) → object; còn lại → undefined.
function parseObject(text: string): DistanceMatrixResponse | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

// Mét → km 2 số lẻ, làm tròn theo đơn vị 10 m để tránh sai số dấu phẩy động:
// 1005 / 1000 * 100 = 100.4999… → 1.00 (sai); 1005 / 10 = 100.5 → 1.01 (đúng).
// Bảng phí nhảy bậc đúng ở 1 km nên lệch 0,01 km có thể đổi tiền.
function metersToKm(meters: number): number {
  return Math.round(meters / 10) / 100;
}

// Làm tròn 2 số lẻ — khớp cột numeric(6,2). Dùng cho nhánh chim bay (km đã là số thực).
function roundKm(km: number): number {
  return Math.round(km * 100) / 100;
}
