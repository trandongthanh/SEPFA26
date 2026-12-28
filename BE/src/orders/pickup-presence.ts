import type { ConfigService } from '@nestjs/config';
import { distanceToPickupMeters } from './cancel-rules';
import { ABSENCE_MAX_DISTANCE_M, hasPhotoWithin } from './return-deadlines';

// "Vườn có tới nơi thật không" — chốt 28/12/2026: vườn giữ phí lấy cây khi từ chối hết cây / khách vắng nhà /
// khách không giao cây, nên phải chặn việc bấm từ nhà. Ba số dưới đây đọc từ env để máy demo chỉnh được.

const MINUTE_MS = 60 * 1000;
export const DEFAULT_HANDOVER_OPEN_BEFORE_MINUTES = 180;
export const DEFAULT_PICKUP_FEE_COMPLAINT_MINUTES = 4320;

type Config = Pick<ConfigService, 'get'>;

/** Vườn bấm "Bắt đầu bàn giao cây" được từ giờ hẹn trừ bao lâu (ms). Trùng mốc khách hết huỷ miễn phí. */
export function handoverOpenBeforeMs(config: Config): number {
  return (
    Number(
      config.get<number>('HANDOVER_OPEN_BEFORE_MINUTES') ??
        DEFAULT_HANDOVER_OPEN_BEFORE_MINUTES,
    ) * MINUTE_MS
  );
}

/** Mốc mở nút bàn giao: hẹn 14:00, mở trước 180 phút → 11:00. */
export function handoverOpenFrom(pickupAt: Date, openBeforeMs: number): Date {
  return new Date(pickupAt.getTime() - openBeforeMs);
}

/** Ảnh tại chỗ phải cách điểm lấy cây tối đa bao nhiêu mét; 0 = tắt kiểm. */
export function pickupPhotoMaxDistanceM(config: Config): number {
  return Number(
    config.get<number>('PICKUP_PHOTO_MAX_DISTANCE_M') ?? ABSENCE_MAX_DISTANCE_M,
  );
}

/** Khách khiếu nại việc vườn giữ phí lấy cây trong bao lâu kể từ lúc đơn huỷ (ms). */
export function pickupFeeComplaintMs(config: Config): number {
  return (
    Number(
      config.get<number>('PICKUP_FEE_COMPLAINT_MINUTES') ??
        DEFAULT_PICKUP_FEE_COMPLAINT_MINUTES,
    ) * MINUTE_MS
  );
}

export interface GpsPhoto {
  // Số (từ DTO) hoặc chuỗi numeric (đọc từ DB).
  gpsLat?: number | string | null;
  gpsLng?: number | string | null;
}

export interface PickupPoint {
  pickupGpsLat: string | number;
  pickupGpsLng: string | number;
}

const toNumber = (value: number | string | null | undefined) =>
  value === null || value === undefined || value === '' ? null : Number(value);

/** Khoảng cách (mét) từ chỗ chụp tới điểm lấy cây của đơn; ảnh không có vị trí → null. */
export function photoDistanceM(
  photo: GpsPhoto,
  order: PickupPoint,
): number | null {
  return distanceToPickupMeters(
    { gpsLat: toNumber(photo.gpsLat), gpsLng: toNumber(photo.gpsLng) },
    { gpsLat: order.pickupGpsLat, gpsLng: order.pickupGpsLng },
  );
}

/** Có ít nhất 1 ảnh chụp gần điểm lấy cây. `maxM` = 0 → không kiểm. */
export function hasPhotoAtPickup(
  photos: readonly GpsPhoto[],
  order: PickupPoint,
  maxM: number,
): boolean {
  if (maxM === 0) return true;
  return hasPhotoWithin(
    photos.map((photo) => photoDistanceM(photo, order)),
    maxM,
  );
}
