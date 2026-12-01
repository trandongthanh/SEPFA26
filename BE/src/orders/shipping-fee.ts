import { BadRequestException } from '@nestjs/common';

/**
 * Toán thuần cho phí đi lấy cây — không đụng DB/TypeORM để unit-test chạy độc lập
 * (chỉ dùng lớp exception của Nest cho luật kiểm bảng giá).
 * Khoảng cách (km) do DistanceService đo qua Google Distance Matrix; file này chỉ lo TIỀN
 * và luật hợp lệ của bảng bậc giá (bảng shipping_rates).
 */

export interface GpsPoint {
  lat: number;
  lng: number;
}

// Hệ số bù "đường chim bay → đường thực tế" khi fallback không có Google key (SPEC_MASTER).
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

// Phí = baseFee + (km − minKm) × perKmFee, làm tròn HALF_UP về đồng nguyên (NĐ 174/2016).
// Tính MỘT LẦN cho cả đơn (chốt 14/11/2026): vườn đi 1 chuyến lấy hết cây, không nhân số cây.
export function computeShippingFee(tier: ShippingTier, km: number): number {
  const exceeded = Math.max(0, km - Number(tier.minKm));
  const unitKm = Number(tier.billingUnitKm || 0);
  const extra =
    unitKm > 0
      ? Math.ceil(exceeded / unitKm) * Number(tier.perKmFee)
      : exceeded * Number(tier.perKmFee);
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
 * - mọi bậc (cả bậc tắt) có maxKm thì maxKm > minKm → SHIPPING_RATE_RANGE_INVALID
 * - không có bậc bật nào → SHIPPING_RATE_NO_ACTIVE_TIER
 * - bậc bật đầu tiên phải bắt đầu từ 0 km → SHIPPING_RATE_MUST_START_AT_ZERO
 * - các bậc bật nối liền: maxKm bậc trước = minKm bậc sau; bậc bật chưa phải cuối mà
 *   maxKm rỗng cũng là hở/chồng → SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS
 * Bậc tắt không tham gia kiểm "bắt đầu từ 0" và "liền nhau". Bậc bật cuối được có maxKm:
 * đó là trần khoảng cách nhận đơn (rỗng = không trần).
 */
export function validateShippingTiers(tiers: ShippingTierInput[]): void {
  for (const tier of tiers) {
    if (tier.maxKm !== null && tier.maxKm !== undefined) {
      if (tier.maxKm <= tier.minKm) {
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
  if (active[0].minKm !== 0) {
    throw new BadRequestException('SHIPPING_RATE_MUST_START_AT_ZERO');
  }
  for (let index = 0; index < active.length - 1; index++) {
    const maxKm = active[index].maxKm;
    if (
      maxKm === null ||
      maxKm === undefined ||
      maxKm !== active[index + 1].minKm
    ) {
      throw new BadRequestException('SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS');
    }
  }
}

/**
 * Trần khoảng cách nhận đơn = maxKm của bậc bật cuối (bậc có minKm lớn nhất).
 * null = bậc cuối không có maxKm → không trần (danh sách rỗng cũng trả null; service tự báo
 * SHIPPING_RATE_NOT_CONFIGURED trước khi gọi hàm này).
 */
export function maxPickupKm(
  activeTiers: Pick<ShippingTier, 'minKm' | 'maxKm'>[],
): number | null {
  if (activeTiers.length === 0) return null;
  const last = [...activeTiers].sort(
    (a, b) => Number(a.minKm) - Number(b.minKm),
  )[activeTiers.length - 1];
  return last.maxKm === null ? null : Number(last.maxKm);
}
