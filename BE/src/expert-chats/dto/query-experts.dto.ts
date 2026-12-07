import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';

const EXPERT_DIRECTORY_TYPES = ['EXPERT', 'NURSERY', 'ALL'] as const;
export type ExpertDirectoryType = (typeof EXPERT_DIRECTORY_TYPES)[number];

export class QueryExpertsDto {
  @ApiPropertyOptional({
    enum: EXPERT_DIRECTORY_TYPES,
    default: 'EXPERT',
    description: 'Mặc định EXPERT (chuyên gia); dùng ALL để xem cả vườn ươm',
  })
  @IsOptional()
  @IsIn(EXPERT_DIRECTORY_TYPES)
  type: ExpertDirectoryType = 'EXPERT';

  @ApiPropertyOptional({ example: 'hồ điệp', maxLength: 100 })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(100)
  keyword?: string;

  @ApiPropertyOptional({ example: 1, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ example: 10, minimum: 1, maximum: 50, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 10;
}
