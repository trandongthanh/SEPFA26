import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { LegalDocumentsService } from '../legal-documents/legal-documents.service';

// Seed Điều khoản dịch vụ (TERMS) và Chính sách bảo mật (PRIVACY) mặc định vào DB nếu chưa có.
// An toàn chạy lại nhiều lần: nếu bảng đã có bản ghi thì service giữ nguyên chỉnh sửa của admin.
// Chạy: npm run seed:legal-documents
async function seedLegalDocuments() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const logger = new Logger('SeedLegalDocuments');

  try {
    const docs = await app.get(LegalDocumentsService).listAdminDocuments();
    for (const doc of docs) {
      logger.log(
        `${doc.type} (${doc.title}): ${doc.sections.length} mục đã sẵn sàng trong database.`,
      );
    }
  } finally {
    await app.close();
  }
}

void seedLegalDocuments();
