import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { CurrentUserData } from '../auth/types/current-user.type';
import {
  QueryDashboardAnalyticsDto,
  QueryDashboardFinanceDto,
  QueryDashboardOverviewDto,
  QueryDashboardTasksDto,
} from './dto/query-dashboard.dto';
import { ProviderDashboardService } from './provider-dashboard.service';

@ApiTags('provider-dashboard')
@ApiBearerAuth()
@Roles('PROVIDER')
@Controller('providers/me/dashboard')
export class ProviderDashboardController {
  constructor(private readonly dashboardService: ProviderDashboardService) {}

  @Get()
  @ApiOperation({
    summary:
      'Tổng quan Dashboard nhà vườn (kiểu Shopee Seller Centre: việc cần làm, KPI, biểu đồ, tài chính, hiệu quả hoạt động, việc gấp, lịch lấy/trả)',
  })
  @ApiResponse({ status: 200, description: 'Dữ liệu tổng quan dashboard' })
  @ApiResponse({
    status: 400,
    description:
      'DATE_RANGE_REQUIRED | INVALID_DATE_FORMAT | INVALID_DATE_RANGE | DATE_RANGE_TOO_LARGE | INVALID_GRANULARITY',
  })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  @ApiResponse({ status: 403, description: 'Không phải vai trò PROVIDER' })
  getOverview(
    @CurrentUser() user: CurrentUserData,
    @Query() query: QueryDashboardOverviewDto,
  ) {
    return this.dashboardService.getOverview(user.accountId, query);
  }

  @Get('analytics')
  @ApiOperation({
    summary:
      'Phân tích bán hàng chi tiết (KPI so sánh kỳ trước, biểu đồ doanh thu/đơn, phễu trạng thái đơn, hiệu quả gói chăm sóc, chỉ số vận hành)',
  })
  @ApiResponse({ status: 200, description: 'Dữ liệu phân tích chi tiết' })
  @ApiResponse({
    status: 400,
    description:
      'DATE_RANGE_REQUIRED | INVALID_DATE_FORMAT | INVALID_DATE_RANGE | DATE_RANGE_TOO_LARGE | INVALID_GRANULARITY',
  })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  @ApiResponse({ status: 403, description: 'Không phải vai trò PROVIDER' })
  getAnalytics(
    @CurrentUser() user: CurrentUserData,
    @Query() query: QueryDashboardAnalyticsDto,
  ) {
    return this.dashboardService.getAnalytics(user.accountId, query);
  }

  @Get('tasks')
  @ApiOperation({
    summary:
      'Danh sách việc cần xử lý của nhà vườn (lọc theo loại, quá hạn, phân trang) kèm bộ đếm từng loại',
  })
  @ApiResponse({ status: 200, description: 'Danh sách việc cần làm' })
  @ApiResponse({ status: 400, description: 'Query không hợp lệ' })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  @ApiResponse({ status: 403, description: 'Không phải vai trò PROVIDER' })
  getTasks(
    @CurrentUser() user: CurrentUserData,
    @Query() query: QueryDashboardTasksDto,
  ) {
    return this.dashboardService.getTasks(user.accountId, query);
  }

  @Get('finance')
  @ApiOperation({
    summary:
      'Tài chính nhà vườn (số dư chờ giải ngân, ước tính ký quỹ, tiền bảo đảm, biểu đồ doanh thu/đã chi và lịch sử lệnh chi)',
  })
  @ApiResponse({
    status: 200,
    description: 'Tổng hợp tài chính và lịch sử chi',
  })
  @ApiResponse({
    status: 400,
    description:
      'DATE_RANGE_REQUIRED | INVALID_DATE_FORMAT | INVALID_DATE_RANGE | DATE_RANGE_TOO_LARGE | INVALID_GRANULARITY',
  })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  @ApiResponse({ status: 403, description: 'Không phải vai trò PROVIDER' })
  getFinance(
    @CurrentUser() user: CurrentUserData,
    @Query() query: QueryDashboardFinanceDto,
  ) {
    return this.dashboardService.getFinance(user.accountId, query);
  }
}
