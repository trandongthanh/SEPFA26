import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { ShippingRate } from '../orders/entities/shipping-rate.entity';
import {
  decideShippingRateSeed,
  NEW_DEFAULT_SHIPPING_TIERS,
} from './shipping-rate-defaults';

// Seed bảng giá đi lấy cây mặc định (xem shipping-rate-defaults.ts).
// Bảng trống hoặc đang là một bảng mặc định cũ (do seed này tạo trước đây, so đủ 6 cột) → ghi bảng
// mới; đã là bảng mới hoặc admin đã cấu hình riêng → bỏ qua. Chạy: npm run seed:shipping-rates
async function seedShippingRates() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const logger = new Logger('SeedShippingRates');

  try {
    // MỘT transaction cho đọc + xoá + ghi: không có lúc bảng trống (bảng trống = mọi request
    // xem phí / đặt đơn 503), và lỗi giữa chừng thì rollback về bảng cũ.
    const action = await app.get(DataSource).transaction(async (manager) => {
      // Khoá các dòng đang có: admin PUT bảng giá cùng lúc thì một bên chờ bên kia xong.
      const existing = await manager.find(ShippingRate, {
        order: { minKm: 'ASC', id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      const decided = decideShippingRateSeed(existing);
      if (decided === 'REPLACE_LEGACY') await manager.remove(existing);
      if (decided === 'INSERT' || decided === 'REPLACE_LEGACY') {
        await manager.save(
          manager.create(
            ShippingRate,
            NEW_DEFAULT_SHIPPING_TIERS.map((tier) => ({ ...tier })),
          ),
        );
      }
      return decided;
    });

    if (action === 'ALREADY_CURRENT') {
      logger.log(
        'shipping_rates đã là bảng giá mặc định hiện tại, bỏ qua seed.',
      );
    } else if (action === 'CUSTOM') {
      logger.log(
        'shipping_rates đang là cấu hình riêng của admin (không phải bảng mặc định cũ), bỏ qua seed.',
      );
    } else {
      logger.log(
        `${action === 'REPLACE_LEGACY' ? 'Đã thay bảng mặc định cũ bằng' : 'Đã seed'} 4 bậc giá ship ` +
          '(0-1km 10k / 1-5km 30k / 5-10km 100k / ≥10km 100k + 50k mỗi 5km).',
      );
    }
  } finally {
    await app.close();
  }
}

void seedShippingRates();
