import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';

/** Query GET /orchid-species — q tìm không phân biệt dấu; limit trần 100. */
export class QueryOrchidSpeciesDto {
  @ApiPropertyOptional({
    example: 'phi diep',
    description:
      'Từ khoá: tên Việt, tên gọi khác hoặc tên khoa học; gõ có dấu hay không dấu đều được',
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ example: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
