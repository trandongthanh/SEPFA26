import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { BANKS } from '../common/banks';

@ApiTags('banks')
@Controller('banks')
export class BanksController {
  @Public()
  @Get()
  // Dữ liệu tĩnh (đổi khi deploy) → cho client/CDN giữ 1 ngày, đỡ tốn hạn mức throttle 100 req/phút/IP.
  @Header('Cache-Control', 'public, max-age=86400')
  @ApiOperation({
    summary: 'Danh sách ngân hàng (chọn bankBin cho tài khoản nhận tiền)',
    description:
      'Danh sách tĩnh chép từ VietQR, không cần đăng nhập. Mỗi phần tử: bin (6 số, gửi lên làm bankBin), code, shortName, name, logo, transferSupported (false = VietQR báo chưa hỗ trợ chuyển nhanh; hiện vẫn liệt kê). Header Cache-Control: public, max-age=86400.',
  })
  @ApiResponse({
    status: 200,
    description: 'Mảng ngân hàng, sắp theo shortName',
  })
  list() {
    return BANKS;
  }
}
