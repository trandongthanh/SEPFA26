import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { ProvidersService } from './providers.service';
import { VerifyProviderDto } from './dto/verify-provider.dto';
import { VerifyPackageDto } from './dto/verify-package.dto';

@ApiTags('admin-providers')
@ApiBearerAuth()
@Roles('ADMIN') // cấp class: mọi route đều cần ADMIN
@Controller('admin/providers')
export class AdminProvidersController {
  constructor(private readonly providersService: ProvidersService) {}

  @Get()
  @ApiOperation({
    summary:
      'Admin lấy danh sách tất cả provider (PENDING, APPROVED, REJECTED)',
  })
  listAll() {
    return this.providersService.listAllForAdmin();
  }

  @Post(':providerId/verify')
  @ApiOperation({ summary: 'Admin duyệt/từ chối hồ sơ provider' })
  @ApiResponse({
    status: 400,
    description:
      'PROVIDER_PROFILE_NOT_SUBMITTED (APPROVED khi thiếu Họ tên/SĐT/Địa chỉ/Ngày sinh/Quê quán) | PROVIDER_BANK_INFO_REQUIRED (APPROVED khi thiếu tài khoản ngân hàng)',
  })
  @ApiResponse({ status: 404, description: 'PROVIDER_NOT_FOUND' })
  verify(
    @Param('providerId') providerId: string,
    @Body() dto: VerifyProviderDto,
  ) {
    return this.providersService.verifyProvider(providerId, dto);
  }

  @Get('packages')
  @ApiOperation({ summary: 'Admin xem tất cả service package để duyệt' })
  listPackages() {
    return this.providersService.listAllPackagesForAdmin();
  }

  @Get(':providerId')
  @ApiOperation({
    summary: 'Admin xem đầy đủ hồ sơ Provider và toàn bộ gói dịch vụ',
  })
  getProviderDetail(@Param('providerId') providerId: string) {
    return this.providersService.getAdminProviderDetail(providerId);
  }

  @Post('packages/:packageId/verify')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Admin duyệt (mở bán), từ chối (kèm lý do), tạm ngưng hoặc mở bán lại một service package',
    description:
      'APPROVED (hoặc isActive: true) → duyệt / mở bán lại; REJECTED (hoặc chỉ isActive: false) → từ chối, bắt buộc note; APPROVED + isActive: false → tạm ngưng, chỉ với gói đang APPROVED.',
  })
  @ApiResponse({ status: 200, description: 'Trả về gói sau khi cập nhật' })
  @ApiResponse({
    status: 400,
    description:
      'PACKAGE_DECISION_REQUIRED (không có decision lẫn isActive) | PACKAGE_DECISION_CONFLICT (REJECTED + isActive true, hoặc tạm ngưng gói chưa APPROVED) | REJECTION_REASON_REQUIRED (REJECTED thiếu note 5–500 ký tự) | packageId không phải UUID',
  })
  @ApiResponse({ status: 404, description: 'PACKAGE_NOT_FOUND' })
  verifyPackage(
    @Param('packageId', ParseUUIDPipe) packageId: string,
    @Body() dto: VerifyPackageDto,
  ) {
    return this.providersService.setPackageActive(packageId, dto);
  }

  @Post(':providerId/reset-password')
  @ApiOperation({
    summary: 'Admin reset mật khẩu provider, trả về mật khẩu tạm thời',
  })
  @ApiResponse({ status: 201, description: 'Trả về { tempPassword }' })
  resetPassword(@Param('providerId') providerId: string) {
    return this.providersService.resetProviderPassword(providerId);
  }

  @Delete(':providerId')
  @ApiOperation({ summary: 'Admin xóa hoàn toàn hồ sơ và tài khoản provider' })
  remove(@Param('providerId') providerId: string) {
    return this.providersService.deleteProviderForAdmin(providerId);
  }
}
