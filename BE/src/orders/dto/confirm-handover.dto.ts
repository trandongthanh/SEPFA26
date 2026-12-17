import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  ArrayUnique,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';

export const HANDOVER_OBJECTION_MAX_PHOTOS = 10;
// Giới hạn số cây khách giữ lại trong 1 lần đồng ý biên bản (đơn tối đa vài chục cây).
export const HANDOVER_KEEP_PLANTS_MAX = 50;

export class HandoverObjectionPhotoDto {
  @ApiProperty({ example: 'https://example.com/la-con-xanh.jpg' })
  @IsUrl({ require_protocol: true })
  @IsNotEmpty()
  @MaxLength(500)
  photoUrl!: string;

  @ApiPropertyOptional({ example: 'Lá cây A còn xanh lúc giao' })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(500)
  caption?: string;
}

/**
 * Body POST /orders/:id/handover/confirm — khách đồng ý biên bản nhận cây. Cả hai field đều tuỳ chọn:
 * khách vẫn giao cây nhưng không đồng ý với kết quả vườn khám thì ghi ý kiến + ảnh, khoá cùng biên bản
 * để làm bằng chứng nếu tranh chấp lúc trả cây. Không muốn giao cây thì gọi /handover/decline.
 */
export class ConfirmHandoverDto {
  @ApiPropertyOptional({
    example: 'Vườn ghi cây A lá vàng sẵn, thực tế lá còn xanh',
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(2000)
  objectionNote?: string;

  @ApiPropertyOptional({ type: [HandoverObjectionPhotoDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(HANDOVER_OBJECTION_MAX_PHOTOS)
  @ValidateNested({ each: true })
  @Type(() => HandoverObjectionPhotoDto)
  objectionPhotos?: HandoverObjectionPhotoDto[];

  // Cây vườn gắn cờ rủi ro mà khách KHÔNG giao (giữ lại nhà) — chốt 17/12/2026. Chỉ được chọn cây đang
  // ACCEPT_HIGH_RISK và phải còn ≥ 1 cây giao cho vườn (không giao cây nào thì gọi /handover/decline).
  // Cây giữ lại tính như cây bị từ chối (BR-119): giá công chốt giảm theo số cây, tiền bảo đảm vườn giảm theo,
  // phần tiền công cây đó hoàn cho khách lúc chia tiền cuối đơn.
  @ApiPropertyOptional({
    type: [String],
    example: ['8c1f2a52-6b0e-4d3f-9a51-0c7d3c2b9e10'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(HANDOVER_KEEP_PLANTS_MAX)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  keepPlantIds?: string[];
}
