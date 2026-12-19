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
import { AbandonOrderDto } from './dto/abandon-order.dto';
import { QueryAbandonReviewDto } from './dto/query-abandon-review.dto';
import { OrderAbandonService } from './order-abandon.service';

@ApiTags('admin-orders')
@ApiBearerAuth()
@Roles('ADMIN') // cấp class: mọi route đều cần ADMIN
@ApiResponse({ status: 403, description: 'INSUFFICIENT_ROLE' })
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orderAbandon: OrderAbandonService) {}

  @Get('abandon-reviews')
  @ApiOperation({
    summary:
      'Admin xem danh sách đơn chờ xét "khách bỏ cây" (vắng 2 lần, hoặc vắng 1 lần quá 48 giờ chưa chọn giờ giao lại)',
  })
  @ApiResponse({ status: 400, description: 'page < 1, limit ngoài 1–50' })
  listAbandonReviews(@Query() query: QueryAbandonReviewDto) {
    return this.orderAbandon.listReviews(query);
  }

  @Get(':orderId/abandon-review')
  @ApiOperation({
    summary:
      'Admin xem hồ sơ xét bỏ cây: đơn, các lần khách vắng (ảnh, GPS, khoảng cách, ghi chú), số tiền dự kiến mỗi bên',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  getAbandonReview(@Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.orderAbandon.getReview(orderId);
  }

  @Post(':orderId/abandon')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Admin chốt "khách bỏ cây": đơn IN_CARE → COMPLETED, chia tiền, vườn giữ cây 14 ngày',
  })
  @ApiResponse({
    status: 400,
    description: 'note thiếu hoặc ngoài 10–500 ký tự',
  })
  @ApiResponse({ status: 404, description: 'ORDER_NOT_FOUND' })
  @ApiResponse({
    status: 409,
    description:
      'ABANDON_NOT_ALLOWED (chưa vắng 2 lần, hoặc vắng 1 lần mà chưa quá 48 giờ / khách đã chọn giờ giao lại) | INVALID_STATE_TRANSITION (đơn không còn IN_CARE hoặc đã chốt bỏ cây) | CARE_FEEDBACK_PENDING (còn dòng phản ánh báo cáo kỳ chờ vườn trả lời / chờ Admin phán — chưa chia tiền được)',
  })
  @ApiResponse({ status: 500, description: 'ESCROW_BALANCE_INSUFFICIENT' })
  abandon(
    @CurrentUser() user: CurrentUserData,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: AbandonOrderDto,
  ) {
    return this.orderAbandon.abandon(user.accountId, orderId, dto);
  }
}
