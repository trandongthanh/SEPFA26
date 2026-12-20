import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';

/** Admin phán một cây: fault = true → vườn lỗi, false → không lỗi. */
export class ResolveFeedbackPlantDto {
  @ApiProperty({ example: '1b1d1ea8-1454-4e2a-8db1-3aa6c4f1e7f2' })
  @IsUUID()
  plantId!: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  fault!: boolean;
}

/** Body POST /admin/care-report-feedbacks/:id/resolve — Admin phán dòng vườn kháng / lật dòng im lặng. */
export class ResolveCareReportFeedbackDto {
  @ApiProperty({ type: [ResolveFeedbackPlantDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ResolveFeedbackPlantDto)
  plants!: ResolveFeedbackPlantDto[];

  @ApiProperty({
    example:
      'Ảnh kỳ 1 rễ còn trắng, kỳ 2 thâm đen trong khi cờ nhận cây chỉ ghi lá — vườn lỗi',
    minLength: 10,
    maxLength: 2000,
  })
  @Transform(toTrimmed)
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  note!: string;
}
