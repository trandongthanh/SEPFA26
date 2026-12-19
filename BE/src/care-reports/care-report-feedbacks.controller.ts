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
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { CurrentUserData } from '../auth/types/current-user.type';
import { CareReportFeedbacksService } from './care-report-feedbacks.service';
import { CreateCareReportFeedbackDto } from './dto/create-care-report-feedback.dto';
import { QueryCareReportFeedbackDto } from './dto/query-care-report-feedback.dto';
import { ReplyCareReportFeedbackDto } from './dto/reply-care-report-feedback.dto';
import { ResolveCareReportFeedbackDto } from './dto/resolve-care-report-feedback.dto';

const FEEDBACK_VIEW =
  '{ id, serviceOrderId, careReportId, periodIndex, note, createdAt, replyDueAt, repliedAt, replyNote, awaitingReply, silent, ' +
  'photos: [{ id, evidenceType, photoUrl, caption }], plants: [{ plantId, plantName, parts, inScope, appealed, ' +
  'outcome (PENDING_REPLY | NO_DEDUCTION | FAULT | PENDING_ADMIN | NOT_FAULT — kết quả có hiệu lực theo giờ), faultAt (null khi outcome ≠ FAULT), ' +
  'exitRightUntil (dòng FAULT: F + 48 giờ, không quá hạn chăm; khác → null), ' +
  'periodFromDay, periodToDay, adminDueAt, resolvedAt, adminNote }] }';

/** Khách phản ánh báo cáo kỳ, vườn trả lời, xem phản ánh của đơn (PR2: dòng lỗi vườn → ô không trả công + quyền lấy về 48 giờ). */
@ApiTags('care-report-feedbacks')
@ApiBearerAuth()
@Controller()
export class CareReportFeedbacksController {
  constructor(private readonly feedbacks: CareReportFeedbacksService) {}

  @Roles('CUSTOMER')
  @Post('care-reports/:reportId/feedback')
  @HttpCode(201)
  @ApiOperation({
    summary:
      'Khách phản ánh báo cáo kỳ mới nhất (trong 48 giờ sau lúc vườn nộp): chọn cây + bộ phận Lá/Thân/Rễ',
    description:
      'Đơn đang chăm, khách chưa bấm lấy về, đơn có luật giám sát. Mỗi báo cáo 1 phản ánh, mỗi đơn tối đa 3; ' +
      'còn phản ánh chờ vườn trả lời thì chưa gửi được cái mới (dòng chờ Admin không chặn). Vườn có 48 giờ để trả lời.',
  })
  @ApiResponse({ status: 201, description: FEEDBACK_VIEW })
  @ApiResponse({
    status: 400,
    description:
      'CARE_FEEDBACK_PLANT_INVALID (cây trùng / không thuộc đơn / không đang chăm) | lỗi validate',
  })
  @ApiResponse({ status: 404, description: 'CARE_REPORT_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'CARE_FEEDBACK_ORDER_NOT_IN_CARE | CARE_FEEDBACK_NOT_SUPPORTED | CARE_FEEDBACK_NOT_LATEST_REPORT | ' +
      'CARE_FEEDBACK_WINDOW_CLOSED | CARE_FEEDBACK_ALREADY_EXISTS | CARE_FEEDBACK_AWAITING_REPLY | CARE_FEEDBACK_LIMIT_REACHED',
  })
  create(
    @CurrentUser() user: CurrentUserData,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Body() dto: CreateCareReportFeedbackDto,
  ) {
    return this.feedbacks.create(user.accountId, reportId, dto);
  }

  @Roles('PROVIDER')
  @Post('care-report-feedbacks/:id/reply')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Vườn trả lời phản ánh (1 lần, trước hạn 48 giờ): giải trình + 1–5 ảnh, tuỳ chọn kháng một số cây lên Admin',
    description:
      'Đơn đang chăm hoặc vườn đã mở phiên trả cây. Phân loại từng cây: mọi bộ phận phản ánh nằm trong cờ rủi ro lúc nhận → ' +
      'NO_DEDUCTION; cây trong appealPlantIds → PENDING_ADMIN (Admin có 72 giờ); còn lại → FAULT. ' +
      'Ảnh kiểm như ảnh báo cáo kỳ, phải tải lên sau lúc khách gửi phản ánh.',
  })
  @ApiResponse({ status: 200, description: FEEDBACK_VIEW })
  @ApiResponse({
    status: 400,
    description:
      'CARE_FEEDBACK_PLANT_INVALID (appealPlantIds ngoài các cây bị phản ánh) | REPORT_PHOTO_DUPLICATE | ' +
      'REPORT_PHOTO_HOST_NOT_ALLOWED | REPORT_PHOTO_NOT_FOUND | REPORT_PHOTO_REUSED | REPORT_PHOTO_UPLOADED_BEFORE_WINDOW | lỗi validate',
  })
  @ApiResponse({ status: 403, description: 'PROVIDER_NOT_ALLOWED' })
  @ApiResponse({ status: 404, description: 'CARE_FEEDBACK_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'CARE_FEEDBACK_ORDER_NOT_IN_CARE | CARE_FEEDBACK_ALREADY_REPLIED | CARE_FEEDBACK_REPLY_CLOSED',
  })
  @ApiResponse({ status: 503, description: 'PHOTO_VERIFICATION_UNAVAILABLE' })
  reply(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplyCareReportFeedbackDto,
  ) {
    return this.feedbacks.reply(user.accountId, id, dto);
  }

  @Roles('CUSTOMER', 'PROVIDER', 'ADMIN')
  @Get('orders/:orderId/care-report-feedbacks')
  @ApiOperation({
    summary:
      'Danh sách phản ánh báo cáo kỳ của đơn (khách / vườn của đơn, Admin), cũ trước',
  })
  @ApiResponse({ status: 200, description: `[${FEEDBACK_VIEW}]` })
  @ApiResponse({ status: 403, description: 'PROVIDER_NOT_ALLOWED' })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  listForOrder(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.feedbacks.listForOrder(user.accountId, user.role, orderId);
  }
}

/** Admin xem hàng chờ + phán phản ánh báo cáo kỳ. */
@ApiTags('admin-care-report-feedbacks')
@ApiBearerAuth()
@Roles('ADMIN') // cấp class: mọi route đều cần ADMIN
@ApiResponse({ status: 403, description: 'INSUFFICIENT_ROLE' })
@Controller('admin/care-report-feedbacks')
export class AdminCareReportFeedbacksController {
  constructor(private readonly feedbacks: CareReportFeedbacksService) {}

  @Get()
  @ApiOperation({
    summary:
      'Admin xem phản ánh: status=PENDING_ADMIN (còn cây vườn kháng chờ phán) | SILENT (vườn im lặng quá hạn)',
  })
  @ApiResponse({
    status: 200,
    description: `{ data: [${FEEDBACK_VIEW} + orderCode], total, page, limit }`,
  })
  list(@Query() query: QueryCareReportFeedbackDto) {
    return this.feedbacks.listForAdmin(query);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Admin phán từng cây (fault true/false + ghi chú ≥ 10 ký tự): dòng vườn kháng, hoặc lật dòng im lặng khi đơn còn chăm',
    description:
      'PENDING_ADMIN → FAULT (mốc lỗi = lúc phán) | NOT_FAULT; phán sau hạn 72 giờ vẫn được. ' +
      'Dòng lỗi do im lặng: lật NOT_FAULT chỉ khi đơn còn IN_CARE và khách chưa bấm lấy về; phán lỗi thì giữ nguyên. ' +
      'Mỗi dòng phán 1 lần. Vườn kháng thua không ghi hồ sơ vườn.',
  })
  @ApiResponse({ status: 200, description: `${FEEDBACK_VIEW} + orderCode` })
  @ApiResponse({
    status: 400,
    description:
      'CARE_FEEDBACK_PLANT_INVALID (cây trùng / không có trong phản ánh) | lỗi validate',
  })
  @ApiResponse({ status: 404, description: 'CARE_FEEDBACK_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'CARE_FEEDBACK_AWAITING_REPLY | CARE_FEEDBACK_SILENCE_LOCKED | CARE_FEEDBACK_LINE_FINAL | CARE_FEEDBACK_ORDER_COMPLETED (đơn đã hoàn tất, tiền đã chia — dòng chờ Admin không phán được nữa)',
  })
  resolve(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveCareReportFeedbackDto,
  ) {
    return this.feedbacks.resolve(user.accountId, id, dto);
  }
}
