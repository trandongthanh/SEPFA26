import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { QueryOrchidSpeciesDto } from './dto/query-orchid-species.dto';
import { OrchidSpeciesService } from './orchid-species.service';

@ApiTags('orchid-species')
@Controller('orchid-species')
export class OrchidSpeciesController {
  constructor(private readonly orchidSpecies: OrchidSpeciesService) {}

  @Public()
  @Get()
  // Danh mục ít đổi → cho client/CDN giữ 1 giờ, đỡ tốn hạn mức throttle khi khách gõ tìm.
  @Header('Cache-Control', 'public, max-age=3600')
  @ApiOperation({
    summary: 'Danh mục loại lan (ô chọn có tìm kiếm khi đặt đơn)',
    description:
      'Không cần đăng nhập. q tìm theo tên Việt, tên gọi khác, tên khoa học; không phân biệt dấu và hoa/thường ("phi diep" = "Phi điệp"). ' +
      'Dòng có tên bắt đầu bằng từ khoá đứng trước, rồi theo thứ tự hay gửi chăm. Không có q → các loại phổ biến nhất. ' +
      'Đặt đơn vẫn gửi speciesName là chữ: FE gửi vietnameseName của dòng đã chọn; khách chọn "Khác" ở FE thì gửi chữ tự nhập.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Mảng { id, code, vietnameseName, otherNames, scientificName, genus, kind: SPECIES | HYBRID_GROUP }',
  })
  @ApiResponse({
    status: 400,
    description: 'q dài hơn 100 ký tự hoặc limit ngoài 1–100',
  })
  list(@Query() query: QueryOrchidSpeciesDto) {
    return this.orchidSpecies.list(query);
  }
}
