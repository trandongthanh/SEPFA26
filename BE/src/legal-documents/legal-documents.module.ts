import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminLegalDocumentsController } from './admin-legal-documents.controller';
import { LegalDocumentSection } from './entities/legal-document-section.entity';
import { LegalDocument } from './entities/legal-document.entity';
import { LegalDocumentsController } from './legal-documents.controller';
import { LegalDocumentsService } from './legal-documents.service';

@Module({
  imports: [TypeOrmModule.forFeature([LegalDocument, LegalDocumentSection])],
  controllers: [LegalDocumentsController, AdminLegalDocumentsController],
  providers: [LegalDocumentsService],
  exports: [LegalDocumentsService],
})
export class LegalDocumentsModule {}
