import {
  Body,
  Controller,
  Get,
  HttpCode,
  Ip,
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
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RATE_LIMIT_WINDOW_MS } from '../common/throttle';
import { Roles } from '../auth/decorators/roles.decorator';
import type { CurrentUserData } from '../auth/types/current-user.type';
import { AddInitialPhotoDto } from './dto/add-initial-photo.dto';
import { AssessPlantDto } from './dto/assess-plant.dto';
import { AssessReturnPlantDto } from './dto/assess-return-plant.dto';
import { CancelHandoverDto } from './dto/cancel-handover.dto';
import { CancelOrderDto } from './dto/cancel-order.dto';
import { CancelReturnDto } from './dto/cancel-return.dto';
import { CompleteHandoverDto } from './dto/complete-handover.dto';
import { ConfirmHandoverDto } from './dto/confirm-handover.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import { DeclineHandoverDto } from './dto/decline-handover.dto';
import { QueryOrderDto } from './dto/query-order.dto';
import { QueryPickupFeeQuoteDto } from './dto/query-pickup-fee-quote.dto';
import { RequestEarlyReturnDto } from './dto/request-early-return.dto';
import { RescheduleReturnDto } from './dto/reschedule-return.dto';
import { RespondNegotiationDto } from './dto/respond-negotiation.dto';
import { ContractTemplateService } from './contract-template.service';
import { EarlyReturnService } from './early-return.service';
import { HandoverService } from './handover.service';
import { OrderAbandonService } from './order-abandon.service';
import { OrderCancelService } from './order-cancel.service';
import { OrdersService } from './orders.service';

@ApiTags('orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly handoverService: HandoverService,
    private readonly contractTemplate: ContractTemplateService,
    private readonly orderCancel: OrderCancelService,
    private readonly earlyReturn: EarlyReturnService,
    private readonly orderAbandon: OrderAbandonService,
  ) {}

  @Roles('CUSTOMER')
  @Post()
  @ApiOperation({ summary: 'Khách tạo đơn nháp (DRAFT) — server tự tính phí' })
  @ApiResponse({
    status: 400,
    description:
      'PICKUP_TIME_IN_PAST | PICKUP_TOO_SOON (giờ hẹn còn không quá 3 giờ) | scheduledPickupAt sai định dạng hoặc không phải ngày giờ có thật',
  })
  @ApiResponse({
    status: 403,
    description:
      'PROFILE_NOT_APPROVED (khách chưa được duyệt hoặc chưa có SĐT)',
  })
  @ApiResponse({
    status: 409,
    description:
      'REFUND_BANK_ACCOUNT_REQUIRED (khách chưa khai đủ tên ngân hàng, số tài khoản, chủ tài khoản)',
  })
  @ApiResponse({
    status: 422,
    description:
      'PICKUP_ROUTE_NOT_FOUND | PICKUP_TOO_FAR (km ≥ maxKm của bậc bật cuối)',
  })
  @ApiResponse({
    status: 503,
    description:
      'DISTANCE_SERVICE_UNAVAILABLE | PROVIDER_GPS_MISSING | SHIPPING_RATE_NOT_CONFIGURED (chưa có bậc giá bật)',
  })
  createOrder(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: CreateOrderDto,
  ) {
    return this.ordersService.createOrder(user.accountId, dto);
  }

  @Roles('CUSTOMER')
  @Post(':orderId/plants/:plantId/initial-photos')
  @ApiOperation({
    summary: 'Khách thêm ảnh hiện trạng cho từng cây (đơn DRAFT)',
  })
  addInitialPhoto(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('plantId', ParseUUIDPipe) plantId: string,
    @Body() dto: AddInitialPhotoDto,
  ) {
    return this.ordersService.addInitialPhoto(
      user.accountId,
      orderId,
      plantId,
      dto,
    );
  }

  @Roles('CUSTOMER')
  @Post(':orderId/submit')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Khách gửi đơn cho nhà vườn (DRAFT → PENDING_PROVIDER)',
  })
  submitOrder(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.ordersService.submitOrder(user.accountId, orderId);
  }

  @Roles('PROVIDER')
  @Post(':orderId/negotiation/respond')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Vườn quyết đơn: ACCEPT → AGREEMENT_PENDING / REJECT → REJECTED',
    description:
      'Nhận đơn KHÔNG kèm giá: giá gói đã khoá (chốt 01/12/2026), giá công luôn = giá gói × số cây. Body chỉ có response, pickupLocation, providerNote; gửi thêm trường khác (vd proposedTotal) → 400.',
  })
  @ApiResponse({
    status: 400,
    description: 'Body sai (gửi proposedTotal hoặc trường lạ)',
  })
  @ApiResponse({
    status: 403,
    description:
      'PROFILE_NOT_APPROVED | PROVIDER_IDENTITY_INCOMPLETE (ACCEPT khi vườn chưa đủ SĐT/Địa chỉ/Ngày sinh/Quê quán)',
  })
  @ApiResponse({
    status: 409,
    description:
      'PROVIDER_BANK_INFO_REQUIRED (ACCEPT khi vườn chưa khai đủ tên ngân hàng, số tài khoản, chủ tài khoản)',
  })
  respondNegotiation(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: RespondNegotiationDto,
  ) {
    return this.ordersService.respondNegotiation(user.accountId, orderId, dto);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Post(':orderId/agreement/sign')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Ký hợp đồng online (vai từ JWT) — đủ 2 chữ ký → AWAITING_PAYMENT',
  })
  signAgreement(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Ip() ip: string,
  ) {
    return this.ordersService.signAgreement(
      user.accountId,
      user.role,
      orderId,
      ip,
    );
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Post(':orderId/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Khách hoặc vườn huỷ đơn khi vườn chưa mở phiên nhận cây (→ CANCELLED): server tự quyết mã lý do và tiền hoàn theo giờ hẹn',
  })
  @ApiResponse({
    status: 200,
    description:
      'Khách: { status, cancelCode, refundAmount, declaredDepositReturned }. Vườn: { status, cancelCode }. cancelCode: CUSTOMER_WITHDREW | CUSTOMER_CANCELLED_FREE | CUSTOMER_CANCELLED_LATE | PROVIDER_NO_SHOW | PROVIDER_CANCELLED. Đơn đã quá hạn chờ mà hệ thống chưa kịp đóng → đóng ngay như hệ thống: status EXPIRED + cancelCode null (khách huỷ đơn chờ vườn trả lời), hoặc status CANCELLED + cancelCode SIGN_TIMEOUT | PAYMENT_TIMEOUT (không tiền, refundAmount "0")',
  })
  @ApiResponse({ status: 403, description: 'PROFILE_NOT_APPROVED' })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION (đơn Nháp / đã kết thúc / vườn đã mở phiên nhận cây; vườn huỷ đơn chưa nhận thì dùng nút Từ chối)',
  })
  @ApiResponse({ status: 500, description: 'ESCROW_BALANCE_INSUFFICIENT' })
  cancelOrder(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.orderCancel.cancel(user.accountId, user.role, orderId, dto);
  }

  @Roles('PROVIDER')
  @Post(':orderId/handover/start')
  @ApiOperation({
    summary:
      'Vườn mở phiên bàn giao (PAID → HANDOVER_IN_PROGRESS); mở được từ giờ hẹn − 3 giờ (deadlines.handoverOpenFrom)',
  })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION | HANDOVER_TOO_EARLY (chưa tới deadlines.handoverOpenFrom) | ORDER_DEADLINE_PASSED (quá giờ hẹn 24 giờ — đơn chờ hệ thống tự huỷ vì vườn không tới)',
  })
  startHandover(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.handoverService.startHandover(user.accountId, orderId);
  }

  @Roles('PROVIDER')
  @Post(':orderId/handover/plants/:plantId/assess')
  @ApiOperation({
    summary:
      'Vườn thẩm định từng cây: chấm Lá / Thân / Rễ (GOOD | NORMAL | POOR), ACCEPT | ACCEPT_HIGH_RISK (ghi 1–2 bộ phận Xấu) | REJECT (kèm rejectReason POOR_CONDITION | WRONG_PLANT | CANNOT_CARE); ảnh bắt buộc, gửi gpsLat/gpsLng để tính vị trí, bộ phận Xấu cần ảnh cận đúng loại; re-assess được trước complete',
  })
  @ApiResponse({
    status: 400,
    description:
      'HIGH_RISK_FLAG_MISMATCH | ASSESSMENT_CONDITIONS_REQUIRED (đơn từ 13/12 thiếu 1 trong 3 mức) | PART_PHOTO_REQUIRED (bộ phận Xấu thiếu ảnh cận đúng loại) | RISK_PARTS_REQUIRED | RISK_PARTS_TOO_MANY (cả 3 bộ phận → nên Từ chối) | RISK_PART_NOT_POOR | RISK_PARTS_NOT_ALLOWED | REJECT_REASON_NOT_ALLOWED (không từ chối mà gửi lý do) | REJECT_REASON_NOT_POOR (POOR_CONDITION mà không bộ phận nào Xấu) | decision không hợp lệ (ADJUST đã bỏ) | thiếu ảnh',
  })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION | ORDER_DEADLINE_PASSED (quá giờ hẹn 24 giờ — đơn chờ hệ thống tự huỷ vì vườn không tới)',
  })
  assessPlant(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('plantId', ParseUUIDPipe) plantId: string,
    @Body() dto: AssessPlantDto,
  ) {
    return this.handoverService.assessPlant(
      user.accountId,
      orderId,
      plantId,
      dto,
    );
  }

  @Roles('PROVIDER')
  @Post(':orderId/handover/complete')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Vườn chốt thẩm định (→ HANDOVER_AWAITING_CONFIRM): giá công = giá gói × số cây nhận, trả kèm mức đền từng cây và tổng tiền bảo đảm. pickupPresenceVerified = false: không ảnh khám nào chụp cách nhà khách ≤ 500 m, khách không giao cây thì vườn không giữ được phí lấy cây',
  })
  @ApiResponse({
    status: 400,
    description:
      'UNASSESSED_PLANTS | ALL_PLANTS_REJECTED (từ chối hết → dùng /handover/cancel) | body có field lạ (proposedFinalTotal đã bỏ)',
  })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION | ORDER_DEADLINE_PASSED (quá giờ hẹn 24 giờ — đơn chờ hệ thống tự huỷ vì vườn không tới)',
  })
  completeHandover(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    // Body không còn field nào; giữ DTO rỗng để field lạ (proposedFinalTotal cũ) bị 400.
    @Body() _dto: CompleteHandoverDto,
  ) {
    return this.handoverService.completeHandover(user.accountId, orderId);
  }

  @Roles('CUSTOMER')
  @Post(':orderId/handover/confirm')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Khách đồng ý biên bản nhận cây (có thể kèm ý kiến phản đối + ảnh, keepPlantIds = cây gắn cờ khách giữ lại) → phiên chờ vườn nộp tiền bảo đảm trong 2 giờ; đơn chỉ sang IN_CARE khi tiền bảo đảm về',
  })
  @ApiResponse({
    status: 400,
    description:
      'PLANT_NOT_FLAGGED (cây giữ lại không gắn cờ rủi ro) | ALL_PLANTS_WITHDRAWN (giữ lại hết — dùng /handover/decline)',
  })
  @ApiResponse({
    status: 404,
    description: 'ORDER_NOT_FOUND | PLANT_NOT_FOUND',
  })
  @ApiResponse({
    status: 409,
    description: 'INVALID_STATE_TRANSITION (sai chặng hoặc bấm lần 2)',
  })
  confirmHandover(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: ConfirmHandoverDto,
    @Ip() ip: string,
  ) {
    return this.handoverService.confirmHandover(
      user.accountId,
      orderId,
      dto,
      ip,
    );
  }

  @Roles('CUSTOMER')
  @Post(':orderId/handover/decline')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Khách không giao cây sau khi xem biên bản (→ CANCELLED): hoàn giá gói + 6%, vườn giữ phí lấy cây (kể cả khi mọi cây đều gắn cờ rủi ro); không ảnh khám nào gần nhà khách → hoàn 100%',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION (sai chặng, hoặc khách đã đồng ý biên bản và vườn đang chờ nộp tiền bảo đảm)',
  })
  @ApiResponse({ status: 500, description: 'ESCROW_BALANCE_INSUFFICIENT' })
  declineHandover(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: DeclineHandoverDto,
  ) {
    return this.handoverService.declineHandover(user.accountId, orderId, dto);
  }

  @Roles('PROVIDER')
  @Post(':orderId/handover/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Vườn huỷ tại cửa (→ CANCELLED). reasonCode CUSTOMER_ABSENT / PLANTS_REJECTED: vườn giữ phí lấy cây; PROVIDER_CANNOT_SERVE hoặc không nộp tiền bảo đảm: hoàn khách 100%',
  })
  @ApiResponse({
    status: 400,
    description:
      'REASON_CODE_REQUIRED | ABSENCE_PHOTO_REQUIRED | ABSENCE_GPS_TOO_FAR | REJECT_EVIDENCE_REQUIRED (cây bị từ chối thiếu lý do POOR_CONDITION / WRONG_PLANT) | PICKUP_GPS_TOO_FAR',
  })
  @ApiResponse({ status: 403, description: 'PROFILE_NOT_APPROVED' })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'SECURITY_DEPOSIT_NOT_PENDING (khách chưa đồng ý biên bản, khoản đã nộp hoặc đã huỷ) | CUSTOMER_ABSENT_TOO_EARLY | PLANTS_NOT_ALL_REJECTED | ORDER_DEADLINE_PASSED (báo khách vắng sau giờ hẹn 24 giờ)',
  })
  @ApiResponse({ status: 500, description: 'ESCROW_BALANCE_INSUFFICIENT' })
  cancelHandover(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CancelHandoverDto,
  ) {
    return this.handoverService.cancelHandover(user.accountId, orderId, dto);
  }

  // ---- Trả cây (IN_CARE → COMPLETED) ----

  @Roles('PROVIDER')
  @Post(':orderId/return/start')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Vườn bắt đầu trả cây khi đã hết hạn chăm (IN_CARE → RETURN_IN_PROGRESS)',
  })
  @ApiResponse({
    status: 409,
    description:
      'CARE_NOT_DUE (đơn thường chưa tới hạn chăm; đơn lấy sớm / đã chọn lại giờ giao thì không chặn) | INVALID_STATE_TRANSITION | ADDON_OPEN (đơn thường còn add-on khách đã trả tiền mà vườn chưa báo xong hoặc trả lại; đơn lấy sớm thì tự hoàn) | ADDON_AWAITING_PAYMENT (còn add-on khách đã đồng ý, đang trong 24 giờ trả tiền) | AWAITING_REDELIVERY_TIME (khách vắng 1 lần, chưa chọn lại giờ giao) | AWAITING_ADMIN_REVIEW (khách vắng 2 lần, chờ Admin xét "khách bỏ cây") | FINAL_REPORT_REQUIRED (đơn có gói chi tiết: hết hạn chăm mà kỳ báo cáo cuối còn mở, chưa nộp — nộp rồi mới trả; xem careReportSchedule.finalReportRequired)',
  })
  @ApiResponse({ status: 403, description: 'PROFILE_NOT_APPROVED' })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  startReturn(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.handoverService.startReturn(user.accountId, orderId);
  }

  @Roles('PROVIDER')
  @Post(':orderId/return/plants/:plantId/assess')
  @ApiOperation({
    summary: 'Vườn ghi tình trạng từng cây lúc trả (ảnh bắt buộc)',
  })
  @ApiResponse({ status: 400, description: 'PLANT_NOT_IN_CARE' })
  @ApiResponse({
    status: 404,
    description: 'ORDER_NOT_FOUND | PLANT_NOT_FOUND',
  })
  @ApiResponse({ status: 409, description: 'INVALID_STATE_TRANSITION' })
  assessReturnPlant(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('plantId', ParseUUIDPipe) plantId: string,
    @Body() dto: AssessReturnPlantDto,
  ) {
    return this.handoverService.assessReturnPlant(
      user.accountId,
      orderId,
      plantId,
      dto,
    );
  }

  @Roles('PROVIDER')
  @Post(':orderId/return/complete')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Vườn chốt trả cây (→ RETURN_AWAITING_CONFIRM, hẹn khách 48h)',
  })
  @ApiResponse({ status: 400, description: 'UNASSESSED_PLANTS' })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION | CARE_FEEDBACK_PENDING (còn phản ánh báo cáo kỳ chờ vườn trả lời)',
  })
  completeReturn(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.handoverService.completeReturn(user.accountId, orderId);
  }

  @Roles('PROVIDER')
  @Post(':orderId/return/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Vườn huỷ phiên trả (RETURN_IN_PROGRESS → IN_CARE): lý do khác, hoặc khách vắng (reasonCode CUSTOMER_ABSENT, kèm 1–5 ảnh có GPS)',
  })
  @ApiResponse({
    status: 400,
    description:
      'ABSENCE_PHOTO_REQUIRED (khách vắng mà không có ảnh) | ABSENCE_GPS_TOO_FAR (không ảnh nào cách địa chỉ ≤ 500 m) | reason thiếu, reasonCode / ảnh sai, quá 5 ảnh',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION | CUSTOMER_ABSENT_OUTSIDE_WINDOW (vắng lần 2 chỉ báo được từ giờ giao lại khách chọn trở đi; chưa chọn giờ → cũng lỗi này) | ABSENCE_LIMIT_REACHED (đã vắng 2 lần)',
  })
  cancelReturn(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CancelReturnDto,
  ) {
    return this.handoverService.cancelReturn(user.accountId, orderId, dto);
  }

  // ---- Lấy cây về sớm / khách vắng lúc trả / khách bỏ cây ----

  @Roles('CUSTOMER')
  @Post(':orderId/early-return')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Khách lấy cây về sớm: chốt số ngày đã dùng, vườn có 24 giờ để trả; add-on đã trả tiền phải chọn giữ hoặc huỷ (huỷ → hoàn ngay). Đang có quyền "lấy cây về vì vườn có lỗi" thì tính như đi qua cửa đó',
  })
  @ApiResponse({
    status: 400,
    description:
      'ADDON_DECISION_REQUIRED (thiếu quyết định cho add-on đã trả tiền mà vườn chưa làm xong) | addonDecisions sai dạng, quá 20 phần tử',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION (đơn không đang chăm) | EARLY_RETURN_ALREADY_REQUESTED | CARE_ALREADY_DUE (đã tới hạn chăm và không còn quyền lấy về vì vườn có lỗi, chờ vườn trả như thường) | RETURN_ABSENCE_PENDING (vườn đã báo khách vắng, chọn lại giờ giao)',
  })
  requestEarlyReturn(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: RequestEarlyReturnDto,
  ) {
    return this.earlyReturn.request(user.accountId, orderId, dto);
  }

  @Roles('CUSTOMER')
  @Post(':orderId/provider-fault-termination')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Khách lấy cây về vì vườn có lỗi (bỏ báo cáo kỳ liên tiếp ≥ 6 ngày, hoặc trong 48 giờ từ lúc phản ánh báo cáo kỳ thành lỗi vườn, trước hạn chăm): vườn có 24 giờ để trả cây; lúc chia tiền vườn không được trả công các ô (cây, ngày) bị gạch và mất phí lấy cây cho khách; vườn +1 lần bỏ đơn',
  })
  @ApiResponse({
    status: 400,
    description:
      'ADDON_DECISION_REQUIRED (thiếu quyết định cho add-on đã trả tiền mà vườn chưa làm xong) | addonDecisions sai dạng, quá 20 phần tử',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION (đơn không đang chăm) | EARLY_RETURN_ALREADY_REQUESTED (đã lấy sớm / đã chấm dứt) | RETURN_ABSENCE_PENDING | PROVIDER_FAULT_NOT_SUPPORTED (đơn không có luật giám sát và không có phản ánh nào đang cho quyền lấy về) | PROVIDER_FAULT_NOT_REACHED (chuỗi kỳ bỏ lỡ liên tiếp chưa đủ 6 ngày và không có phản ánh nào đang cho quyền lấy về)',
  })
  requestProviderFaultTermination(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: RequestEarlyReturnDto,
  ) {
    return this.earlyReturn.requestProviderFault(user.accountId, orderId, dto);
  }

  @Roles('CUSTOMER')
  @Post(':orderId/return/reschedule')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Khách chọn giờ giao lại sau khi vườn báo vắng (1 lần, trong 48 giờ; giờ chọn trong [lúc chọn + 3 giờ, lúc báo vắng + 48 giờ])',
  })
  @ApiResponse({
    status: 400,
    description:
      'REDELIVERY_TOO_SOON (sớm hơn lúc chọn + 3 giờ) | REDELIVERY_TOO_LATE (muộn hơn lúc báo vắng + 48 giờ) | redeliveryAt sai định dạng hoặc thiếu múi giờ',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'RESCHEDULE_NOT_AVAILABLE (đơn không đang chăm hoặc chưa có lần vắng nào) | RESCHEDULE_ALREADY_USED (đã chọn 1 lần, hoặc đã vắng 2 lần) | RESCHEDULE_WINDOW_CLOSED (quá 48 giờ kể từ lúc báo vắng)',
  })
  rescheduleReturn(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: RescheduleReturnDto,
  ) {
    return this.earlyReturn.reschedule(user.accountId, orderId, dto);
  }

  @Roles('PROVIDER')
  @Post(':orderId/plants-collected')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Vườn ghi "khách đã tới lấy cây" cho đơn Admin chốt bỏ cây',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description: 'NOT_ABANDONED | ALREADY_COLLECTED',
  })
  markPlantsCollected(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.orderAbandon.markPlantsCollected(user.accountId, orderId);
  }

  @Roles('CUSTOMER')
  @Post(':orderId/return/confirm')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Khách xác nhận đã nhận lại cây (RETURN_AWAITING_CONFIRM → COMPLETED), chia tiền + tạo lệnh chi cho vườn; settlement trả về chỉ gồm phần của khách',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_STATE_TRANSITION | CARE_FEEDBACK_PENDING (còn dòng phản ánh báo cáo kỳ chờ vườn trả lời / chờ Admin phán — chưa chia tiền được)',
  })
  @ApiResponse({ status: 500, description: 'ESCROW_BALANCE_INSUFFICIENT' })
  confirmReturn(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.handoverService.confirmReturn(user.accountId, orderId);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get(':orderId/agreement/contract')
  @ApiOperation({
    summary:
      'Xem hợp đồng điện tử đầy đủ (điều khoản, cây, bồi thường 100%, chữ ký)',
  })
  getContract(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.ordersService.getContractDetail(
      user.accountId,
      user.role,
      orderId,
    );
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get(':orderId/care-calendar')
  @ApiOperation({
    summary:
      'Lịch chăm của đơn theo ngày thật: việc từng ngày (từ bản chụp gói) + ngày báo cáo và trạng thái',
    description:
      'Ngày 1 = ngày nhận cây (giờ VN); nhận từ 12:00 → ngày 1 là hôm sau. { configured, durationDays, reportFrequencyDays, note, startDate, today, serviceEndDay, ' +
      'days: [{ day, date, isToday, isPast, isCancelled, tasks: [{ category, detail }], ' +
      'report: { periodIndex, status, cancelReason, openDate, closeDate, reportId, submittedAt, isLate, periodCode } | null }], ' +
      'reportRequirements: [{ code, label, scope: PLANT | REPORT, source: SYSTEM | PACKAGE }] }. ' +
      'report.periodCode: mã kỳ 4 số (chuỗi) vườn viết cạnh thẻ chậu khi chụp — chỉ có khi đơn trong luật giám sát và kỳ OPEN / SUBMITTED, còn lại null. ' +
      'report.status: SUBMITTED | OPEN (đang trong cửa sổ, nộp được) | MISSED (cửa sổ đã đóng, vườn bị ghi bỏ lỡ) | UPCOMING | ' +
      'CANCELLED (không bắt nộp; cancelReason EARLY_RETURN = khách lấy sớm → FE hiện "Chưa nộp – không tính do khách lấy sớm", ' +
      'ORDER_ENDED = đơn kết thúc khi cửa sổ chưa đóng) | OVERDUE (chỉ đơn cũ không gói chi tiết). ' +
      'days[].isCancelled (ngày sau mốc lấy sớm) độc lập với report.status.',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  getCareCalendar(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.ordersService.getCareCalendar(
      user.accountId,
      user.role,
      orderId,
    );
  }

  // PHẢI đứng trước @Get(':orderId') — không thì 'pickup-fee-quote' bị hiểu là orderId (400 UUID).
  @Roles('CUSTOMER')
  @Get('pickup-fee-quote')
  // Mỗi lần gọi = 1 lượt gọi Goong (ăn hạn mức key) → giới hạn chặt hơn mức chung 100/phút.
  @Throttle({ default: { limit: 20, ttl: RATE_LIMIT_WINDOW_MS } })
  @ApiOperation({
    summary: 'Xem trước phí lấy cây (đo km đường bộ, tính 1 lần cho cả đơn)',
    description:
      'Chỉ để hiển thị trước khi đặt đơn, không giữ chỗ. POST /orders đo và tính lại rồi chụp vào đơn.',
  })
  @ApiResponse({
    status: 200,
    description: '{ distanceKm: number, pickupFee: string (VNĐ) }',
  })
  @ApiResponse({ status: 400, description: 'Query sai (UUID, toạ độ)' })
  @ApiResponse({ status: 404, description: 'SERVICE_PACKAGE_NOT_FOUND' })
  @ApiResponse({
    status: 422,
    description:
      'PICKUP_ROUTE_NOT_FOUND | PICKUP_TOO_FAR (km ≥ maxKm của bậc bật cuối)',
  })
  @ApiResponse({ status: 429, description: 'Quá 20 lần/phút' })
  @ApiResponse({
    status: 503,
    description:
      'DISTANCE_SERVICE_UNAVAILABLE | PROVIDER_GPS_MISSING | SHIPPING_RATE_NOT_CONFIGURED (chưa có bậc giá bật)',
  })
  quotePickupFee(@Query() query: QueryPickupFeeQuoteDto) {
    return this.ordersService.quotePickupFee(query);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get()
  @ApiOperation({
    summary:
      'Danh sách đơn phía mình: tìm, lọc trạng thái, sắp xếp, phân trang',
    description:
      'q tìm không dấu trong mã đơn, tên khách, tên gói, tên cây. sort: newest (mặc định) | oldest | pickupSoon. ' +
      'statusCounts đếm theo q, KHÔNG theo status (để hiện số trên các tab). Vườn không thấy đơn DRAFT.',
  })
  @ApiResponse({
    status: 200,
    description:
      '{ data: [{ ...đơn, customer, provider, servicePackageName, customerName, gardenName, plantNames, handoverStatus, deadlines, isOverdue }], total, page, limit, statusCounts: { PENDING_PROVIDER: 3, ... } }. isOverdue = đơn đã qua hạn mà hệ thống (1 phút/lần) chưa kịp xử → hiện "Đã hết hạn – đang xử lý", khoá nút.',
  })
  listOrders(
    @CurrentUser() user: CurrentUserData,
    @Query() query: QueryOrderDto,
  ) {
    return this.ordersService.listOrders(user.accountId, user.role, query);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get(':orderId')
  @ApiOperation({
    summary: 'Chi tiết đơn kèm cây + ảnh + negotiation',
    description:
      'Khách gọi thì có thêm customerDisbursements (ngang hàng settlement): các lệnh chi trả về khách của đơn ' +
      '{ id, type, amount, status, eligibleAt, paidAt, receiptUrl }, xếp theo lúc tạo; chưa có → []. Vườn gọi không có khoá này. ' +
      'Vườn gọi thì có providerDisbursements cùng hình dạng: lệnh chi trả về vườn (PAYOUT, SECURITY_RETURN, ' +
      'DECLARED_FORFEIT, OVERPAY_RETURN), mọi trạng thái đơn; khách gọi không có khoá này. ' +
      'isOverdue (cả hai vai): đơn đã qua một trong 8 hạn mà hệ thống chưa kịp xử → hiện "Đã hết hạn – đang xử lý", khoá nút. ' +
      'careReportSchedule: { nextReportDueAt, isReportOverdue, submittedCount, expectedCount, totalPeriods, missedCount, finalReportRequired } | null — ' +
      'đơn có gói chi tiết: missedCount = số kỳ bỏ lỡ, kỳ huỷ do lấy sớm không tính vào totalPeriods; finalReportRequired = vườn phải nộp báo cáo cuối trước khi trả cây; isReportOverdue = đã bỏ lỡ ≥ 1 kỳ (giữ tới hết đơn). Đơn cũ: missedCount null, finalReportRequired false. ' +
      'nextAction (cả hai vai, "Việc của bạn"): { actor: YOU | OTHER_PARTY | ADMIN | SYSTEM, code, message (câu tiếng Việt, giờ VN HH:mm dd/MM), ' +
      'dueAt | null (đếm ngược), onTimeout | null (quá hạn thì sao) } | null — đơn đã đóng (huỷ / hết hạn / từ chối / xong) → null, ' +
      'trừ đơn xong do bỏ cây mà khách chưa lấy (COLLECT_PLANTS / HOLD_PLANTS). Danh sách mã: NEXT_ACTION_CODES trong src/orders/order-next-action.ts.',
  })
  getOrderDetail(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.ordersService.getOrderDetail(
      user.accountId,
      user.role,
      orderId,
    );
  }
}
