import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import { FEEDBACK_PARTS, type FeedbackPart } from '../feedback.rules';

/** Một cây bị phản ánh + bộ phận (1–3, không trùng, LEAF / STEM / ROOT). */
export class CareReportFeedbackPlantDto {
  @ApiProperty({ example: '1b1d1ea8-1454-4e2a-8db1-3aa6c4f1e7f2' })
  @IsUUID()
  plantId!: string;

  @ApiProperty({ example: ['ROOT'], enum: FEEDBACK_PARTS, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FEEDBACK_PARTS.length)
  @ArrayUnique()
  @IsIn(FEEDBACK_PARTS, { each: true })
  parts!: FeedbackPart[];
}

/** Body POST /care-reports/:reportId/feedback — khách phản ánh báo cáo kỳ mới nhất (trong 48 giờ sau lúc nộp). */
export class CreateCareReportFeedbackDto {
  @ApiProperty({ type: [CareReportFeedbackPlantDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CareReportFeedbackPlantDto)
  plants!: CareReportFeedbackPlantDto[];

  @ApiPropertyOptional({
    example: 'Ảnh rễ kỳ này thâm đen hơn kỳ trước, giá thể có vẻ úng',
    maxLength: 500,
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(500)
  note?: string;
}
