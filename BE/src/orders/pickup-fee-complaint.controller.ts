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
import { OpenPickupFeeComplaintDto } from './dto/open-pickup-fee-complaint.dto';
import { QueryPickupFeeComplaintDto } from './dto/query-pickup-fee-complaint.dto';
import { ResolvePickupFeeComplaintDto } from './dto/resolve-pickup-fee-complaint.dto';
import { PickupFeeComplaintService } from './pickup-fee-complaint.service';

/** Khách khiếu nại phí lấy cây của đơn đã huỷ — xem kết quả ở GET /orders/:id (`pickupFeeComplaint`). */
@ApiTags('orders')
@ApiBearerAuth()
@Controller('orders/:orderId/pickup-fee-complaint')
export class PickupFeeComplaintController {
  constructor(private readonly complaints: PickupFeeComplaintService) {}

  @Roles('CUSTOMER')
  @Post()
  @ApiOperation({
    summary:
      'Khách khiếu nại việc vườn giữ phí lấy cây (đơn CANCELLED, trong hạn pickupFeeComplaint.dueAt, mỗi đơn 1 lần) → khoản này bị giữ tới khi Admin phán',
  })
  @ApiResponse({ status: 403, description: 'INSUFFICIENT_ROLE' })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'COMPLAINT_NOT_ALLOWED (lần huỷ này không khiếu nại được) | COMPLAINT_ALREADY_EXISTS | COMPLAINT_WINDOW_CLOSED (quá hạn) | PICKUP_FEE_ALREADY_PAID (đã chuyển cho vườn)',
  })
  open(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: OpenPickupFeeComplaintDto,
  ) {
    return this.complaints.open(user.accountId, orderId, dto);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles('ADMIN') // cấp class: mọi route đều cần ADMIN
@ApiResponse({ status: 403, description: 'INSUFFICIENT_ROLE' })
@Controller('admin/pickup-fee-complaints')
export class AdminPickupFeeComplaintController {
  constructor(private readonly complaints: PickupFeeComplaintService) {}

  @Get()
  @ApiOperation({
    summary: 'Admin xem danh sách khiếu nại phí lấy cây, cũ nhất lên đầu',
  })
  list(@Query() query: QueryPickupFeeComplaintDto) {
    return this.complaints.list(query);
  }

  @Get(':complaintId')
  @ApiOperation({
    summary:
      'Hồ sơ so ảnh: ảnh khách lúc đặt đơn cạnh mọi lần vườn chấm (kèm khoảng cách tới nhà khách), ảnh vườn gửi lúc huỷ, giờ hẹn, giờ mở phiên',
  })
  @ApiResponse({ status: 404, description: 'COMPLAINT_NOT_FOUND' })
  get(@Param('complaintId', ParseUUIDPipe) complaintId: string) {
    return this.complaints.get(complaintId);
  }

  @Post(':complaintId/resolve')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Admin phán: UPHELD → phí lấy cây trả khách, vườn +1 lần bỏ đơn; REJECTED → vườn giữ. moneyOutcome = MANUAL: tiền đã chuyển cho vườn từ trước, phải xử lý tay',
  })
  @ApiResponse({ status: 404, description: 'COMPLAINT_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'COMPLAINT_ALREADY_RESOLVED' })
  resolve(
    @CurrentUser() user: CurrentUserData,
    @Param('complaintId', ParseUUIDPipe) complaintId: string,
    @Body() dto: ResolvePickupFeeComplaintDto,
  ) {
    return this.complaints.resolve(user.accountId, complaintId, dto);
  }
}
