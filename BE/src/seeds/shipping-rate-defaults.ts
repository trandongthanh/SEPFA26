import type { ShippingRate } from '../orders/entities/shipping-rate.entity';

/**
 * Bảng giá ship mặc định + luật nhận diện cho seed-shipping-rates.ts — tách riêng (thuần, không
 * khởi động Nest) để unit-test và shipping-fee.spec.ts dùng CHUNG đúng hằng mà seed ghi vào DB.
 */

// Một bậc giá đúng như cột DB (numeric/bigint của TypeORM trả string).
export type ShippingTierRow = Pick<
  ShippingRate,
  'minKm' | 'maxKm' | 'baseFee' | 'perKmFee' | 'billingUnitKm' | 'isActive'
>;

// Bảng mặc định hiện tại (phí NHẢY BẬC tại ranh giới, km đúng ranh thuộc bậc trên):
//   [0, 1) km = 10.000đ · [1, 5) km = 30.000đ · [5, 10) km = 100.000đ
//   ≥ 10 km = 100.000đ + 50.000đ cho mỗi block 5 km vượt 10 (bậc cuối không trần).
export const NEW_DEFAULT_SHIPPING_TIERS: readonly ShippingTierRow[] = [
  {
    minKm: '0.00',
    maxKm: '1.00',
    baseFee: '10000',
    perKmFee: '0',
    billingUnitKm: null,
    isActive: true,
  },
  {
    minKm: '1.00',
    maxKm: '5.00',
    baseFee: '30000',
    perKmFee: '0',
    billingUnitKm: null,
    isActive: true,
  },
  {
    minKm: '5.00',
    maxKm: '10.00',
    baseFee: '100000',
    perKmFee: '0',
    billingUnitKm: null,
    isActive: true,
  },
  {
    minKm: '10.00',
    maxKm: null,
    baseFee: '100000',
    perKmFee: '50000',
    billingUnitKm: '5.00',
    isActive: true,
  },
];

// Các bảng mặc định cũ seed từng tạo — so ĐỦ 6 cột, lệch 1 cột là admin đã chỉnh → không đụng.
export const LEGACY_DEFAULT_SHIPPING_TIERS: readonly (readonly ShippingTierRow[])[] =
  [
    // Bộ cũ nhất: 3 bậc 0–5 / 5–15 / ≥ 15 km (20k; 20k + 3k/km; 50k + 2,5k/km).
    [
      {
        minKm: '0.00',
        maxKm: '5.00',
        baseFee: '20000',
        perKmFee: '0',
        billingUnitKm: null,
        isActive: true,
      },
      {
        minKm: '5.00',
        maxKm: '15.00',
        baseFee: '20000',
        perKmFee: '3000',
        billingUnitKm: null,
        isActive: true,
      },
      {
        minKm: '15.00',
        maxKm: null,
        baseFee: '50000',
        perKmFee: '2500',
        billingUnitKm: null,
        isActive: true,
      },
    ],
    // Bộ trước đợt giảm 10 lần: 100k / 300k / 1tr / 1tr + 500k mỗi 5 km.
    [
      {
        minKm: '0.00',
        maxKm: '1.00',
        baseFee: '100000',
        perKmFee: '0',
        billingUnitKm: null,
        isActive: true,
      },
      {
        minKm: '1.00',
        maxKm: '5.00',
        baseFee: '300000',
        perKmFee: '0',
        billingUnitKm: null,
        isActive: true,
      },
      {
        minKm: '5.00',
        maxKm: '10.00',
        baseFee: '1000000',
        perKmFee: '0',
        billingUnitKm: null,
        isActive: true,
      },
      {
        minKm: '10.00',
        maxKm: null,
        baseFee: '1000000',
        perKmFee: '500000',
        billingUnitKm: '5.00',
        isActive: true,
      },
    ],
  ];

const sameTier = (a: ShippingTierRow, b: ShippingTierRow): boolean =>
  a.minKm === b.minKm &&
  a.maxKm === b.maxKm &&
  a.baseFee === b.baseFee &&
  a.perKmFee === b.perKmFee &&
  a.billingUnitKm === b.billingUnitKm &&
  a.isActive === b.isActive;

// Hai bảng giống hệt nhau (đủ 6 cột), không phụ thuộc thứ tự dòng truyền vào.
export function sameTiers(
  existing: readonly ShippingTierRow[],
  expected: readonly ShippingTierRow[],
): boolean {
  if (existing.length !== expected.length) return false;
  const sorted = [...existing].sort(
    (a, b) => Number(a.minKm) - Number(b.minKm),
  );
  return expected.every((tier, index) => sameTier(sorted[index], tier));
}

/**
 * Seed nên làm gì với bảng shipping_rates đang có:
 * - INSERT: bảng trống → ghi bảng mặc định mới.
 * - ALREADY_CURRENT: đã đúng bảng mặc định mới → bỏ qua.
 * - REPLACE_LEGACY: đúng một bảng mặc định cũ (chưa ai chỉnh) → thay bằng bảng mới.
 * - CUSTOM: admin đã cấu hình riêng → bỏ qua.
 */
export type ShippingRateSeedAction =
  'INSERT' | 'ALREADY_CURRENT' | 'REPLACE_LEGACY' | 'CUSTOM';

export function decideShippingRateSeed(
  existing: readonly ShippingTierRow[],
): ShippingRateSeedAction {
  if (existing.length === 0) return 'INSERT';
  if (sameTiers(existing, NEW_DEFAULT_SHIPPING_TIERS)) return 'ALREADY_CURRENT';
  if (
    LEGACY_DEFAULT_SHIPPING_TIERS.some((legacy) => sameTiers(existing, legacy))
  ) {
    return 'REPLACE_LEGACY';
  }
  return 'CUSTOM';
}
