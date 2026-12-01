import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { ShippingRate } from '../orders/entities/shipping-rate.entity';

// Seed 4 bậc giá đi lấy cây (phí NHẢY BẬC tại ranh giới, km đúng ranh thuộc bậc trên):
//   [0, 1) km = 10.000đ · [1, 5) km = 30.000đ · [5, 10) km = 100.000đ
//   ≥ 10 km = 100.000đ + 50.000đ cho mỗi block 5 km vượt 10 (bậc cuối không trần).
// Bảng trống hoặc đang là một bảng mặc định cũ (do seed này tạo trước đây) → thay bằng bảng mới.
// Bảng khác = admin đã cấu hình riêng → bỏ qua. Chạy: npm run seed:shipping-rates

const NEW_DEFAULT = [
  {
    minKm: '0.00',
    maxKm: '1.00',
    baseFee: '10000',
    perKmFee: '0',
    billingUnitKm: null,
  },
  {
    minKm: '1.00',
    maxKm: '5.00',
    baseFee: '30000',
    perKmFee: '0',
    billingUnitKm: null,
  },
  {
    minKm: '5.00',
    maxKm: '10.00',
    baseFee: '100000',
    perKmFee: '0',
    billingUnitKm: null,
  },
  {
    minKm: '10.00',
    maxKm: null,
    baseFee: '100000',
    perKmFee: '50000',
    billingUnitKm: '5.00',
  },
];

// perKmFee vắng = không so (bộ cũ nhất chỉ còn biết chắc minKm/maxKm/baseFee, đúng như luật nhận
// diện cũ của seed này).
type TierKey = Pick<ShippingRate, 'minKm' | 'maxKm' | 'baseFee'> & {
  perKmFee?: string;
};

// Các bảng mặc định cũ seed từng tạo.
const LEGACY_DEFAULTS: TierKey[][] = [
  // Bộ cũ nhất: 3 bậc 0–5 / 5–15 / ≥ 15 km.
  [
    { minKm: '0.00', maxKm: '5.00', baseFee: '20000' },
    { minKm: '5.00', maxKm: '15.00', baseFee: '20000' },
    { minKm: '15.00', maxKm: null, baseFee: '50000' },
  ],
  // Bộ trước đợt giảm 10 lần: 100k / 300k / 1tr / 1tr + 500k mỗi 5 km.
  [
    { minKm: '0.00', maxKm: '1.00', baseFee: '100000', perKmFee: '0' },
    { minKm: '1.00', maxKm: '5.00', baseFee: '300000', perKmFee: '0' },
    { minKm: '5.00', maxKm: '10.00', baseFee: '1000000', perKmFee: '0' },
    { minKm: '10.00', maxKm: null, baseFee: '1000000', perKmFee: '500000' },
  ],
];

function sameTiers(existing: ShippingRate[], expected: TierKey[]): boolean {
  return (
    existing.length === expected.length &&
    expected.every(
      (tier, index) =>
        existing[index].minKm === tier.minKm &&
        existing[index].maxKm === tier.maxKm &&
        existing[index].baseFee === tier.baseFee &&
        (tier.perKmFee === undefined ||
          existing[index].perKmFee === tier.perKmFee),
    )
  );
}

async function seedShippingRates() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const logger = new Logger('SeedShippingRates');

  try {
    const rates = app.get(DataSource).getRepository(ShippingRate);
    const existing = await rates.find({ order: { minKm: 'ASC' } });
    const isLegacyDefault = LEGACY_DEFAULTS.some((legacy) =>
      sameTiers(existing, legacy),
    );
    if (existing.length > 0 && !isLegacyDefault) {
      logger.log(
        'shipping_rates đang là cấu hình riêng (không phải bảng mặc định cũ), bỏ qua seed.',
      );
      return;
    }
    if (isLegacyDefault) await rates.remove(existing);

    await rates.save(rates.create(NEW_DEFAULT));
    logger.log(
      'Đã seed 4 bậc giá ship (0-1km 10k / 1-5km 30k / 5-10km 100k / ≥10km 100k + 50k mỗi 5km).',
    );
  } finally {
    await app.close();
  }
}

void seedShippingRates();
