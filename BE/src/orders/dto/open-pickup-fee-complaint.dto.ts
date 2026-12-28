import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';

export const PICKUP_FEE_COMPLAINT_MAX_PHOTOS = 5;

/** Body POST /orders/:orderId/pickup-fee-complaint — khách nêu lý do, ảnh kèm không bắt buộc. */
export class OpenPickupFeeComplaintDto {
  @ApiProperty({
    example: 'Cây vẫn khoẻ, ảnh rễ thối không phải cây của tôi',
  })
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;

  @ApiPropertyOptional({
    type: [String],
    example: ['https://example.com/cay-that.jpg'],
    description: 'Tối đa 5 ảnh.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PICKUP_FEE_COMPLAINT_MAX_PHOTOS)
  @IsUrl({ require_protocol: true }, { each: true })
  @MaxLength(500, { each: true })
  photoUrls?: string[];
}
