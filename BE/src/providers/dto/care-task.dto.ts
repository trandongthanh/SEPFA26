import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import {
  CARE_TASK_CATEGORIES,
  CARE_TASK_DETAIL_MAX,
  type CareTaskCategory,
} from '../care-plan';

// 1 dòng lộ trình. Luật chéo với số ngày gói (startDay/everyDays ≤ số ngày) kiểm ở service (checkCarePlan).
export class CareTaskDto {
  @ApiProperty({
    enum: CARE_TASK_CATEGORIES,
    example: 'WATERING',
    description:
      'Nhóm việc: WATERING Tưới, FERTILIZING Bón phân, SPRAYING Phun thuốc, INSPECTION Kiểm tra, REPOTTING Thay giá thể, PRUNING Cắt tỉa, OTHER Khác',
  })
  @IsIn(CARE_TASK_CATEGORIES)
  category!: CareTaskCategory;

  @ApiProperty({
    example: 2,
    nullable: true,
    minimum: 1,
    description: 'Lặp mỗi N ngày; null = chỉ làm 1 lần vào startDay',
  })
  @ValidateIf((_o, value) => value !== null)
  @IsInt()
  @Min(1)
  everyDays!: number | null;

  @ApiProperty({
    example: 1,
    minimum: 1,
    description: 'Ngày bắt đầu (ngày 1 = ngày đầu chăm)',
  })
  @IsInt()
  @Min(1)
  startDay!: number;

  @ApiProperty({
    example: 'Sáng sớm, tưới đẫm giá thể, không để đọng nước ở nách lá',
    minLength: 2,
    maxLength: CARE_TASK_DETAIL_MAX,
  })
  @Transform(toTrimmed)
  @IsString()
  @MinLength(2)
  @MaxLength(CARE_TASK_DETAIL_MAX)
  detail!: string;
}
