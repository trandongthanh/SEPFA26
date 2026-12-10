import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { ReplaceShippingRatesDto } from './dto/replace-shipping-rates.dto';
import { OrdersService } from './orders.service';

@ApiTags('admin-shipping-rates')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/shipping-rates')
export class AdminShippingRatesController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  @ApiOperation({ summary: 'Admin xem bảng phí lấy cây theo quãng đường' })
  list() {
    return this.ordersService.listShippingRatesForAdmin();
  }

  @Put()
  @ApiOperation({
    summary: 'Admin thay thế bảng phí lấy cây',
    description:
      'Kiểm trên các bậc đang bật: bắt đầu từ 0 km, nối liền nhau. Bậc bật cuối có maxKm = trần khoảng cách nhận đơn; maxKm null = không trần.',
  })
  @ApiResponse({
    status: 400,
    description:
      'SHIPPING_RATE_NO_ACTIVE_TIER | SHIPPING_RATE_MUST_START_AT_ZERO | SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS | SHIPPING_RATE_RANGE_INVALID | body sai kiểu/vượt 9999.99 km',
  })
  @ApiResponse({ status: 403, description: 'Không phải ADMIN' })
  replace(@Body() dto: ReplaceShippingRatesDto) {
    return this.ordersService.replaceShippingRates(dto.rates);
  }
}
