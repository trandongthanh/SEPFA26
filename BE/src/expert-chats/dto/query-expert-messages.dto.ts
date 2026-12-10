import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  DEFAULT_MESSAGES_LIMIT,
  MAX_MESSAGES_LIMIT,
} from '../expert-chat.constants';

export class QueryExpertMessagesDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'ID tin nhắn mốc để tải các tin cũ hơn (cursor pagination)',
  })
  @IsOptional()
  @IsUUID()
  beforeId?: string;

  @ApiPropertyOptional({
    example: DEFAULT_MESSAGES_LIMIT,
    minimum: 1,
    maximum: MAX_MESSAGES_LIMIT,
    default: DEFAULT_MESSAGES_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_MESSAGES_LIMIT)
  limit: number = DEFAULT_MESSAGES_LIMIT;
}
