import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { BANKS } from '../common/banks';

@ApiTags('banks')
@Controller('banks')
export class BanksController {
  @Public()
  @Get()
  @ApiOperation({
    summary: 'Danh sách ngân hàng (chọn bankBin cho tài khoản nhận tiền)',
    description:
      'Danh sách tĩnh chép từ VietQR, không cần đăng nhập. Mỗi phần tử: bin (6 số, gửi lên làm bankBin), code, shortName, name, logo.',
  })
  @ApiResponse({
    status: 200,
    description: 'Mảng ngân hàng, sắp theo shortName',
  })
  list() {
    return BANKS;
  }
}
