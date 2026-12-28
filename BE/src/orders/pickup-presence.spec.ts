import {
  handoverOpenBeforeMs,
  handoverOpenFrom,
  hasPhotoAtPickup,
  photoDistanceM,
  pickupFeeComplaintMs,
  pickupPhotoMaxDistanceM,
} from './pickup-presence';

const config = (values: Record<string, number> = {}) => ({
  get: ((key: string) => values[key]) as never,
});
// Toạ độ lưu trong DB là chuỗi numeric.
const ORDER = { pickupGpsLat: '10.770000', pickupGpsLng: '106.700000' };

describe('pickup-presence', () => {
  it('mặc định: mở phiên trước 3 giờ, ảnh ≤ 500 m, khiếu nại 3 ngày; env ghi đè được, kể cả 0', () => {
    expect(handoverOpenBeforeMs(config())).toBe(3 * 60 * 60 * 1000);
    expect(pickupPhotoMaxDistanceM(config())).toBe(500);
    expect(pickupFeeComplaintMs(config())).toBe(3 * 24 * 60 * 60 * 1000);
    expect(
      pickupPhotoMaxDistanceM(config({ PICKUP_PHOTO_MAX_DISTANCE_M: 0 })),
    ).toBe(0);
    expect(
      pickupFeeComplaintMs(config({ PICKUP_FEE_COMPLAINT_MINUTES: 5 })),
    ).toBe(300_000);
  });

  it('hẹn 14:00 → mở nút từ 11:00', () => {
    expect(
      handoverOpenFrom(
        new Date('2026-12-28T14:00:00+07:00'),
        handoverOpenBeforeMs(config()),
      ),
    ).toEqual(new Date('2026-12-28T11:00:00+07:00'));
  });

  it('khoảng cách nhận cả số lẫn chuỗi; thiếu một toạ độ → null; toạ độ 0 vẫn là có vị trí', () => {
    expect(photoDistanceM({ gpsLat: 10.771, gpsLng: 106.7 }, ORDER)).toBe(111);
    expect(
      photoDistanceM({ gpsLat: '10.771000', gpsLng: '106.700000' }, ORDER),
    ).toBe(111);
    expect(photoDistanceM({ gpsLat: 10.771 }, ORDER)).toBeNull();
    expect(photoDistanceM({ gpsLat: null, gpsLng: null }, ORDER)).toBeNull();
    expect(photoDistanceM({ gpsLat: 0, gpsLng: 0 }, ORDER)).toBeGreaterThan(
      1_000_000,
    );
  });

  it('chỉ cần 1 ảnh gần; không ảnh / toàn ảnh xa hoặc không vị trí → không đạt; maxM = 0 → bỏ kiểm', () => {
    const near = { gpsLat: 10.774, gpsLng: 106.7 }; // ~445 m
    const far = { gpsLat: 10.7772, gpsLng: 106.7 }; // ~800 m
    expect(hasPhotoAtPickup([far, {}, near], ORDER, 500)).toBe(true);
    expect(hasPhotoAtPickup([far, {}], ORDER, 500)).toBe(false);
    expect(hasPhotoAtPickup([], ORDER, 500)).toBe(false);
    expect(hasPhotoAtPickup([], ORDER, 0)).toBe(true);
  });
});
