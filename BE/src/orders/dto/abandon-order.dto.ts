import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { toTrimmed } from '../../common/transforms';

/** Body POST /admin/orders/:orderId/abandon — Admin chốt "khách bỏ cây"; ghi chú bắt buộc, hai bên đọc được. */
export class AbandonOrderDto {
  @ApiProperty({
    example: 'Khách vắng 2 lần (01/12 và 02/12), gọi điện không nghe máy',
    description: 'Lý do chốt (10–500 ký tự)',
  })
  @Transform(toTrimmed)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  note!: string;
}
