import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import {
  RETURN_CANCEL_REASON_CODES,
  type ReturnCancelReasonCode,
} from '../entities/handover.entity';
import {
  HANDOVER_CANCEL_MAX_PHOTOS,
  HandoverCancelPhotoDto,
} from './cancel-handover.dto';

/**
 * Body POST /orders/:id/return/cancel — vườn huỷ phiên trả (RETURN_IN_PROGRESS → IN_CARE).
 *   - `reasonCode` bỏ trống = OTHER (như cũ: chỉ cần `reason`).
 *   - `CUSTOMER_ABSENT`: bắt buộc 1–5 ảnh, ít nhất 1 ảnh cách địa chỉ ≤ 500 m (service kiểm).
 */
export class CancelReturnDto {
  @ApiProperty({ example: 'Khách vắng nhà, gọi 3 cuộc không nghe máy' })
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    enum: RETURN_CANCEL_REASON_CODES,
    example: 'CUSTOMER_ABSENT',
    description: 'Bỏ trống = OTHER',
  })
  @IsOptional()
  @IsIn(RETURN_CANCEL_REASON_CODES)
  reasonCode?: ReturnCancelReasonCode;

  @ApiPropertyOptional({ type: [HandoverCancelPhotoDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(HANDOVER_CANCEL_MAX_PHOTOS)
  @ValidateNested({ each: true })
  @Type(() => HandoverCancelPhotoDto)
  photos?: HandoverCancelPhotoDto[];
}
