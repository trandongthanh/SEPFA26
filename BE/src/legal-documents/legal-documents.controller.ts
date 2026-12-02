import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { LegalDocumentsService } from './legal-documents.service';

@ApiTags('legal-documents')
@Public()
@Controller('legal-documents')
export class LegalDocumentsController {
  constructor(private readonly legalDocumentsService: LegalDocumentsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Lấy danh sách Điều khoản dịch vụ và Chính sách bảo mật (công khai)',
  })
  listPublic() {
    return this.legalDocumentsService.listPublicDocuments();
  }

  @Get(':type')
  @ApiParam({ name: 'type', enum: ['TERMS', 'PRIVACY'] })
  @ApiOperation({
    summary:
      'Lấy chi tiết văn bản pháp lý công khai theo loại (TERMS | PRIVACY)',
  })
  @ApiResponse({
    status: 400,
    description: 'LEGAL_DOCUMENT_TYPE_INVALID',
  })
  getPublic(@Param('type') type: string) {
    return this.legalDocumentsService.getPublicDocument(type);
  }
}
