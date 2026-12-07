import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import {
  EXPERT_MESSAGE_TYPES,
  MAX_CLIENT_MESSAGE_ID_LENGTH,
  MAX_EXPERT_MESSAGE_LENGTH,
  type ExpertMessageType,
} from '../expert-chat.constants';

export class SendExpertMessageDto {
  @ApiPropertyOptional({
    enum: EXPERT_MESSAGE_TYPES,
    default: 'TEXT',
  })
  @IsOptional()
  @IsIn(EXPERT_MESSAGE_TYPES)
  messageType: ExpertMessageType = 'TEXT';

  @ApiPropertyOptional({
    example: 'Chào chuyên gia, lá lan nhà em bị vàng đốm nâu xử lý sao ạ?',
    maxLength: MAX_EXPERT_MESSAGE_LENGTH,
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(MAX_EXPERT_MESSAGE_LENGTH)
  content?: string;

  @ApiPropertyOptional({
    example: 'https://res.cloudinary.com/demo/image/upload/lan-benh.jpg',
    maxLength: 1000,
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  attachmentUrl?: string;

  @ApiPropertyOptional({
    example: 'mob-msg-1701234567890-1',
    maxLength: MAX_CLIENT_MESSAGE_ID_LENGTH,
    description: 'Khóa chống gửi trùng từ client (idempotency)',
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(MAX_CLIENT_MESSAGE_ID_LENGTH)
  clientMessageId?: string;
}
