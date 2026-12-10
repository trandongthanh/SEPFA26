import { BadRequestException } from '@nestjs/common';

/**
 * Toán thuần cho phí đi lấy cây — không đụng DB/TypeORM để unit-test chạy độc lập
 * (chỉ dùng lớp exception của Nest cho luật kiểm bảng giá).
 * Khoảng cách (km) do DistanceService đo qua Goong DistanceMatrix; file này chỉ lo TIỀN
 * và luật hợp lệ của bảng bậc giá (bảng shipping_rates).
 */

export interface GpsPoint {
  lat: number;
  lng: number;
}

// Hệ số bù "đường chim bay → đường thực tế" khi fallback không có key Goong (SPEC_MASTER).
export const ROAD_FACTOR = 1.3;

// Khoảng cách đường chim bay (công thức haversine, bán kính Trái Đất 6371km).
export function haversineKm(from: GpsPoint, to: GpsPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(from.lat)) *
      Math.cos(toRad(to.lat)) *
      Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Bậc giá dạng đã load từ DB (numeric/bigint của TypeORM trả string).
export interface ShippingTier {
  minKm: string;
  maxKm: string | null;
  baseFee: string;
  perKmFee: string;
  billingUnitKm?: string | null;
}

// Tìm bậc chứa km theo nửa khoảng [minKm, maxKm) — km rơi đúng ranh thuộc bậc TRÊN.
// Bảng giá hiện tại NHẢY BẬC tại ranh giới (vd 0,99 km = 10.000đ nhưng 1 km = 30.000đ),
// nên chọn nửa khoảng nào sẽ đổi tiền: luật chốt là km đúng ranh tính theo bậc trên.
// km ≥ maxKm của bậc cuối (bậc cuối có trần) → undefined; service chặn trước bằng PICKUP_TOO_FAR.
export function pickTier<T extends ShippingTier>(
  tiers: T[],
  km: number,
): T | undefined {
  return tiers.find((tier) => {
    const min = Number(tier.minKm);
    const max = tier.maxKm === null ? Infinity : Number(tier.maxKm);
    return km >= min && km < max;
  });
}

// km → centi-km nguyên (cột km là numeric 2 số lẻ). Làm việc trên số nguyên để phép chia/so
// không dính sai số float (vd (1.1 − 0.5) / 0.2 = 3.0000000000000004 → Math.ceil ra 4).
export function toCentiKm(km: number): number {
  return Math.round(km * 100);
}

// Phí = baseFee + (km − minKm) × perKmFee, làm tròn HALF_UP về đồng nguyên (NĐ 174/2016).
// billingUnitKm > 0: phần km vượt làm tròn LÊN theo block, tính trên centi-km nguyên.
// Tính MỘT LẦN cho cả đơn (chốt 14/11/2026): vườn đi 1 chuyến lấy hết cây, không nhân số cây.
export function computeShippingFee(tier: ShippingTier, km: number): number {
  const perKmFee = Number(tier.perKmFee);
  const unitCenti = toCentiKm(Number(tier.billingUnitKm || 0));
  let extra: number;
  if (unitCenti > 0) {
    const exceededCenti = Math.max(
      0,
      toCentiKm(km) - toCentiKm(Number(tier.minKm)),
    );
    extra = Math.ceil(exceededCenti / unitCenti) * perKmFee;
  } else {
    extra = Math.max(0, km - Number(tier.minKm)) * perKmFee;
  }
  return Math.round(Number(tier.baseFee) + extra);
}

// Bậc giá dạng số do admin gửi lên (PUT /admin/shipping-rates); isActive vắng = bật.
export interface ShippingTierInput {
  minKm: number;
  maxKm?: number | null;
  isActive?: boolean;
}

/**
 * Luật hợp lệ của bảng giá admin gửi lên — ném 400 với mã lỗi đầu tiên gặp:
 * - mọi bậc (cả bậc tắt): minKm ≥ 0, có maxKm thì maxKm > minKm → SHIPPING_RATE_RANGE_INVALID
 * - không có bậc bật nào → SHIPPING_RATE_NO_ACTIVE_TIER
 * - bậc bật đầu tiên phải bắt đầu từ 0 km → SHIPPING_RATE_MUST_START_AT_ZERO
 * - các bậc bật nối liền: maxKm bậc trước = minKm bậc sau; bậc bật chưa phải cuối mà
 *   maxKm rỗng cũng là hở/chồng → SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS
 * Bậc tắt không tham gia kiểm "bắt đầu từ 0" và "liền nhau". Bậc bật cuối được có maxKm:
 * đó là trần khoảng cách nhận đơn (rỗng = không trần).
 * So sánh km trên centi-km nguyên (an toàn cả khi hàm được gọi ngoài DTO HTTP).
 */
export function validateShippingTiers(tiers: ShippingTierInput[]): void {
  for (const tier of tiers) {
    if (tier.minKm < 0) {
      throw new BadRequestException('SHIPPING_RATE_RANGE_INVALID');
    }
    if (tier.maxKm !== null && tier.maxKm !== undefined) {
      if (toCentiKm(tier.maxKm) <= toCentiKm(tier.minKm)) {
        throw new BadRequestException('SHIPPING_RATE_RANGE_INVALID');
      }
    }
  }

  const active = tiers
    .filter((tier) => tier.isActive ?? true)
    .sort((a, b) => a.minKm - b.minKm);
  if (active.length === 0) {
    throw new BadRequestException('SHIPPING_RATE_NO_ACTIVE_TIER');
  }
  if (toCentiKm(active[0].minKm) !== 0) {
    throw new BadRequestException('SHIPPING_RATE_MUST_START_AT_ZERO');
  }
  for (let index = 0; index < active.length - 1; index++) {
    const maxKm = active[index].maxKm;
    if (
      maxKm === null ||
      maxKm === undefined ||
      toCentiKm(maxKm) !== toCentiKm(active[index + 1].minKm)
    ) {
      throw new BadRequestException('SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS');
    }
  }
}

/**
 * Trần khoảng cách nhận đơn từ các bậc đang bật (bảng chuẩn: = maxKm của bậc bật cuối).
 * - Có bậc nào không trần (maxKm null) → null: luôn có bậc phủ km lớn, không chặn theo trần.
 * - Ngược lại → maxKm lớn nhất. Không phụ thuộc thứ tự dòng, kể cả DB lệch luật (bậc trùng
 *   minKm / chồng lấn do chèn SQL tay).
 * Danh sách rỗng cũng trả null; service tự báo SHIPPING_RATE_NOT_CONFIGURED trước khi gọi.
 */
export function maxPickupKm(
  activeTiers: Pick<ShippingTier, 'minKm' | 'maxKm'>[],
): number | null {
  if (activeTiers.length === 0) return null;
  if (activeTiers.some((tier) => tier.maxKm === null)) return null;
  return Math.max(...activeTiers.map((tier) => Number(tier.maxKm)));
}
