import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  CreateLegalSectionDto,
  ReorderLegalSectionsDto,
  UpdateLegalDocumentDto,
  UpdateLegalSectionDto,
} from './dto/legal-documents.dto';
import { LegalDocumentsService } from './legal-documents.service';

@ApiTags('admin-legal-documents')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/legal-documents')
export class AdminLegalDocumentsController {
  constructor(private readonly legalDocumentsService: LegalDocumentsService) {}

  // Khai báo route `sections/:sectionId` trước `:type` để không trùng tham số động.
  @Patch('sections/:sectionId')
  @ApiOperation({ summary: 'Admin cập nhật một mục điều khoản' })
  @ApiResponse({ status: 404, description: 'LEGAL_SECTION_NOT_FOUND' })
  updateSection(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() dto: UpdateLegalSectionDto,
  ) {
    return this.legalDocumentsService.updateSection(sectionId, dto);
  }

  @Delete('sections/:sectionId')
  @ApiOperation({ summary: 'Admin xóa mềm một mục điều khoản' })
  @ApiResponse({ status: 404, description: 'LEGAL_SECTION_NOT_FOUND' })
  deleteSection(@Param('sectionId', ParseUUIDPipe) sectionId: string) {
    return this.legalDocumentsService.deleteSection(sectionId);
  }

  @Get()
  @ApiOperation({
    summary:
      'Admin xem cả Điều khoản dịch vụ và Chính sách bảo mật (gồm cả mục đang ẩn)',
  })
  listAdmin() {
    return this.legalDocumentsService.listAdminDocuments();
  }

  @Get(':type')
  @ApiParam({ name: 'type', enum: ['TERMS', 'PRIVACY'] })
  @ApiOperation({
    summary: 'Admin xem chi tiết văn bản theo loại (TERMS | PRIVACY)',
  })
  getAdmin(@Param('type') type: string) {
    return this.legalDocumentsService.getAdminDocument(type);
  }

  @Patch(':type')
  @ApiParam({ name: 'type', enum: ['TERMS', 'PRIVACY'] })
  @ApiOperation({
    summary: 'Admin cập nhật tiêu đề và đoạn mở đầu văn bản',
  })
  updateDocument(
    @Param('type') type: string,
    @Body() dto: UpdateLegalDocumentDto,
  ) {
    return this.legalDocumentsService.updateDocument(type, dto);
  }

  @Post(':type/sections')
  @ApiParam({ name: 'type', enum: ['TERMS', 'PRIVACY'] })
  @ApiOperation({ summary: 'Admin thêm một mục điều khoản mới' })
  createSection(
    @Param('type') type: string,
    @Body() dto: CreateLegalSectionDto,
  ) {
    return this.legalDocumentsService.createSection(type, dto);
  }

  @Put(':type/reorder')
  @ApiParam({ name: 'type', enum: ['TERMS', 'PRIVACY'] })
  @ApiOperation({ summary: 'Admin sắp xếp lại thứ tự các mục điều khoản' })
  @ApiResponse({ status: 400, description: 'LEGAL_SECTION_REORDER_INVALID' })
  reorderSections(
    @Param('type') type: string,
    @Body() dto: ReorderLegalSectionsDto,
  ) {
    return this.legalDocumentsService.reorderSections(type, dto.sectionIds);
  }

  @Post(':type/reset-defaults')
  @ApiParam({ name: 'type', enum: ['TERMS', 'PRIVACY'] })
  @ApiOperation({
    summary: 'Admin khôi phục nội dung mặc định ban đầu cho văn bản',
  })
  resetDefaults(@Param('type') type: string) {
    return this.legalDocumentsService.resetDefaults(type);
  }
}
