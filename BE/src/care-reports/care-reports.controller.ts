import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { RATE_LIMIT_WINDOW_MS } from '../common/throttle';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUserData } from '../auth/types/current-user.type';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateCareReportDto } from './dto/create-care-report.dto';
import { QueryCareReportDto } from './dto/query-care-report.dto';
import { CareReportsService } from './care-reports.service';

@ApiTags('care-reports')
@ApiBearerAuth()
@Controller('care-reports')
export class CareReportsController {
  constructor(private readonly careReportsService: CareReportsService) {}

  @Roles('PROVIDER')
  @Post()
  @HttpCode(201)
  // Mỗi lần nộp có thể hỏi Cloudinary (hạn mức Admin API dùng chung cả sàn) → 10 lượt/phút.
  @Throttle({ default: { limit: 10, ttl: RATE_LIMIT_WINDOW_MS } })
  @ApiOperation({
    summary: 'Nhà vườn nộp báo cáo chăm sóc kỳ kế tiếp (server tự tính kỳ)',
    description:
      'Đơn có bản chụp gói (tạo từ 07/12/2026): chỉ nộp trong cửa sổ ngày báo cáo ±1 ngày (giờ VN; ngày trùng thuộc kỳ trước, ' +
      'không vượt ngày cuối gói; tần suất 1–2 ngày → đúng ngày), kỳ = cửa sổ chứa hôm nay; quá cửa sổ là bỏ lỡ (khoá); ' +
      'mỗi cây phải có đủ chỉ số gói cam kết. Đơn cũ: kỳ = số đã nộp + 1 như trước. ' +
      'Đơn đặt từ 13/12 (luật giám sát): đủ mục gói cam kết (ảnh cận lá/thân/rễ/giá thể từng cây, pH + EC), ' +
      'ảnh không trùng trong báo cáo, không dùng lại ảnh kỳ trước, link phải là ảnh Cloudinary của sàn và tải lên sau 00:00 ngày mở cửa sổ. ' +
      'Lỗi kèm chi tiết: REPORT_COMMITMENT_MISSING → details [{ item, plantId, plantName }]; ' +
      'REPORT_PHOTO_* → photoUrls [link lỗi]; REPORT_PHOTO_UPLOADED_BEFORE_WINDOW → details [{ photoUrl, uploadedAt, windowOpenAt }].',
  })
  @ApiResponse({
    status: 201,
    description:
      '{ id, serviceOrderId, periodIndex, periodStart, periodEnd, isLate, submittedAt, periodCode }',
  })
  @ApiResponse({
    status: 400,
    description:
      'ORDER_NOT_IN_CARE | REPORT_PLANTS_MISMATCH | PLANT_PHOTO_REQUIRED | CARE_ACTIVITY_INVALID | REPORT_METRIC_REQUIRED | ' +
      'REPORT_COMMITMENT_MISSING | REPORT_PHOTO_DUPLICATE | REPORT_PHOTO_HOST_NOT_ALLOWED | REPORT_PHOTO_NOT_FOUND | ' +
      'REPORT_PHOTO_REUSED | REPORT_PHOTO_UPLOADED_BEFORE_WINDOW',
  })
  @ApiResponse({
    status: 503,
    description:
      'PHOTO_VERIFICATION_UNAVAILABLE (Cloudinary lỗi / quá 10 giây — nộp lại sau)',
  })
  @ApiResponse({ status: 403, description: 'PROVIDER_NOT_ALLOWED' })
  @ApiResponse({ status: 404, description: 'SERVICE_ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'REPORT_PERIOD_NOT_STARTED | ALL_PERIODS_SUBMITTED | CARE_REPORT_DUPLICATE | REPORT_WINDOW_NOT_OPEN | PERIOD_ALREADY_SUBMITTED',
  })
  @ApiResponse({
    status: 429,
    description: 'Quá 10 lượt nộp / phút (ThrottlerException)',
  })
  createCareReport(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: CreateCareReportDto,
  ) {
    return this.careReportsService.createCareReport(
      user.accountId,
      user.role,
      dto,
    );
  }

  @Roles('PROVIDER', 'ADMIN', 'CUSTOMER')
  @Get(':id')
  @ApiOperation({ summary: 'Chi tiết báo cáo chăm sóc (kèm từng cây + ảnh)' })
  @ApiResponse({
    status: 200,
    description:
      '{ id, serviceOrderId, periodIndex, isLate, submittedAt, ..., plants: [{ plant, ..., photos }] } + ' +
      'periodCode (mã kỳ 4 số, null nếu đơn ngoài luật giám sát), commitmentCheck: [{ code, label, plantId, plantName, met }] ([] gói không cam kết, null đơn cũ), plants[].plant.tagCode (thẻ chậu), ' +
      'feedback: null | { id, createdAt, replyDueAt, repliedAt, awaitingReply, silent, plants: [{ plantId, parts, outcome, faultAt }] } (phản ánh của khách)',
  })
  @ApiResponse({ status: 404, description: 'CARE_REPORT_NOT_FOUND' })
  getCareReport(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.careReportsService.getCareReport(user.accountId, user.role, id);
  }

  @Roles('PROVIDER', 'ADMIN', 'CUSTOMER')
  @Get()
  @ApiOperation({
    summary: 'Danh sách báo cáo chăm sóc: phân trang, tìm, lọc nộp trễ',
    description:
      'Luôn trả { data, total, page, limit }. Có serviceOrderId → theo kỳ 1→n, limit mặc định 50; ' +
      'không có → mới nộp trước, limit mặc định 10 (tối đa 50). q tìm không dấu trong mã đơn, tên khách, ' +
      'ghi chú báo cáo, tên cây, ghi chú từng cây. late=true → chỉ báo cáo nộp trễ.',
  })
  @ApiResponse({
    status: 200,
    description:
      '{ data: [{ id, serviceOrderId, periodIndex, isLate, submittedAt, ..., plants: [{ plant, ..., photos }] }], total, page, limit }; ' +
      'mỗi báo cáo có periodCode (mã kỳ 4 số, null nếu đơn ngoài luật giám sát), commitmentCheck: [{ code, label, plantId, plantName, met }] ([] gói không cam kết, null đơn cũ), plants[].plant.tagCode (thẻ chậu)',
  })
  @ApiResponse({
    status: 403,
    description: 'PROVIDER_NOT_ALLOWED | CUSTOMER_NOT_ALLOWED',
  })
  listCareReports(
    @CurrentUser() user: CurrentUserData,
    @Query() query: QueryCareReportDto,
  ) {
    return this.careReportsService.listCareReports(
      user.accountId,
      user.role,
      query,
    );
  }
}
