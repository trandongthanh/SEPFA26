import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import { CareReportPhotoDto } from './create-care-report.dto';

/** Body POST /care-report-feedbacks/:id/reply — vườn giải trình 1 lần trước hạn (48 giờ sau lúc khách gửi). */
export class ReplyCareReportFeedbackDto {
  @ApiProperty({
    example:
      'Rễ thâm do giá thể cũ giữ nước lâu ngày mưa; vườn đã thay dớn mới và giảm tưới, ảnh chụp sau khi thay.',
    minLength: 10,
    maxLength: 2000,
  })
  @Transform(toTrimmed)
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  note!: string;

  // Ảnh tải lên SAU lúc khách gửi phản ánh (kiểm như ảnh báo cáo kỳ).
  @ApiProperty({ type: [CareReportPhotoDto], minItems: 1, maxItems: 5 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => CareReportPhotoDto)
  photos!: CareReportPhotoDto[];

  // Cây vườn kháng (tập con các cây bị phản ánh) → chờ Admin phán.
  @ApiPropertyOptional({
    example: ['1b1d1ea8-1454-4e2a-8db1-3aa6c4f1e7f2'],
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  appealPlantIds?: string[];
}
