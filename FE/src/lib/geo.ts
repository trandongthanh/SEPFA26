/**
 * Vị trí điện thoại lúc chụp — BE cho phép bỏ trống (tắt định vị, mất sóng).
 * maximumAge 0: luôn đo vị trí MỚI cho từng ảnh. Ảnh báo vắng được BE tính khoảng cách tới nhà khách
 * (≤ 500 m); dùng lại vị trí cũ (trước đây cho tới 60 giây) làm ảnh chụp ngay cổng vẫn bị tính là xa.
 */
export function readGps(): Promise<{ gpsLat?: number; gpsLng?: number }> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          gpsLat: Number(pos.coords.latitude.toFixed(6)),
          gpsLng: Number(pos.coords.longitude.toFixed(6)),
        }),
      () => resolve({}),
      { timeout: 8000, maximumAge: 0 },
    );
  });
}

const EARTH_RADIUS_M = 6_371_000;
const toRadians = (deg: number) => (deg * Math.PI) / 180;

/** Khoảng cách (mét) giữa 2 toạ độ — cùng công thức BE (orders/cancel-rules.ts haversineMeters). */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Toạ độ của đơn (numeric → chuỗi). null / rỗng / không phải số → null — giống BE handover.service parseCoordinate. */
function parseCoordinate(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Mét (làm tròn) từ chỗ chụp ảnh tới điểm lấy cây của đơn — giống BE distanceToPickupMeters.
 * Thiếu toạ độ ở một trong hai đầu → null.
 */
export function distanceToPickupMeters(
  photo: { gpsLat?: number | null; gpsLng?: number | null },
  pickup: { gpsLat?: string | number | null; gpsLng?: string | number | null },
): number | null {
  if (photo.gpsLat == null || photo.gpsLng == null) return null;
  const lat = parseCoordinate(pickup.gpsLat);
  const lng = parseCoordinate(pickup.gpsLng);
  if (lat === null || lng === null) return null;
  return Math.round(haversineMeters(photo.gpsLat, photo.gpsLng, lat, lng));
}

/** Link mở Google Maps tại toạ độ (để vườn tự xem lại chỗ đã chụp). */
export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;
