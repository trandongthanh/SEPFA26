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
import {
  EXPERT_CHAT_PROVIDER_TYPES,
  EXPERT_CONVERSATION_STATUSES,
  type ExpertChatProviderType,
  type ExpertConversationStatus,
} from '../expert-chat.constants';

export class QueryExpertConversationsDto {
  @ApiPropertyOptional({ enum: EXPERT_CONVERSATION_STATUSES })
  @IsOptional()
  @IsIn(EXPERT_CONVERSATION_STATUSES)
  status?: ExpertConversationStatus;

  @ApiPropertyOptional({ enum: EXPERT_CHAT_PROVIDER_TYPES })
  @IsOptional()
  @IsIn(EXPERT_CHAT_PROVIDER_TYPES)
  providerType?: ExpertChatProviderType;

  @ApiPropertyOptional({ example: 'Nguyễn', maxLength: 100 })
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

  @ApiPropertyOptional({ example: 20, minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}
