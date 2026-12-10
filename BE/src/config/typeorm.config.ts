import { ConfigService } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import type { LoggerOptions } from 'typeorm';

export const buildTypeOrmOptions = (
  config: ConfigService,
): TypeOrmModuleOptions => {
  const nodeEnv = config.get<string>('NODE_ENV', 'development');
  const isProd = nodeEnv === 'production';
  const databaseUrl = config.get<string>('DATABASE_URL');
  const sslEnabled = config.get<string>('DB_SSL', 'false') === 'true';
  const logging: LoggerOptions =
    nodeEnv === 'test'
      ? false
      : nodeEnv === 'development'
        ? ['query', 'error', 'warn']
        : ['error'];

  const shared = {
    autoLoadEntities: true,
    // Chỉ tự đồng bộ khi đang dùng DB local dạng DB_*.
    // DATABASE_URL thường là DB dùng chung/production; không được để TypeORM tự ALTER
    // schema hoặc thêm CHECK constraint vào đó khi chạy BE local.
    synchronize: !isProd && !databaseUrl,
    // Log từng câu SQL chỉ khi dev; prod chỉ log lỗi; e2e tắt hẳn (test cố ý gây lỗi unique).
    logging,
    // ssl:true = bật TLS + kiểm chứng chỉ (Neon dùng CA công khai nên verify chạy được).
    ssl: sslEnabled ? true : false,
  };

  // Cloud (Vercel + Neon) tiêm 1 chuỗi DATABASE_URL duy nhất; local dev vẫn dùng bộ DB_* rời.
  if (databaseUrl) {
    return { type: 'postgres', url: databaseUrl, ...shared };
  }

  return {
    type: 'postgres',
    host: config.get<string>('DB_HOST'),
    port: config.get<number>('DB_PORT'),
    username: config.get<string>('DB_USERNAME'),
    password: config.get<string>('DB_PASSWORD'),
    database: config.get<string>('DB_NAME'),
    ...shared,
  };
};
