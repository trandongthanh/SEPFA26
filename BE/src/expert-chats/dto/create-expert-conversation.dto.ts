import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import { MAX_EXPERT_SUBJECT_LENGTH } from '../expert-chat.constants';

export class CreateExpertConversationDto {
  @ApiProperty({
    format: 'uuid',
    description: 'ID hồ sơ nhà vườn / chuyên gia (provider_profiles.id)',
  })
  @IsUUID()
  providerId!: string;

  @ApiPropertyOptional({
    example: 'Tư vấn bệnh thối nhũn lá lan hồ điệp',
    maxLength: MAX_EXPERT_SUBJECT_LENGTH,
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(MAX_EXPERT_SUBJECT_LENGTH)
  subject?: string;
}
