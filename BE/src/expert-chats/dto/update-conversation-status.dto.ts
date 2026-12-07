import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import {
  EXPERT_CONVERSATION_STATUSES,
  type ExpertConversationStatus,
} from '../expert-chat.constants';

export class UpdateConversationStatusDto {
  @ApiProperty({ enum: EXPERT_CONVERSATION_STATUSES, example: 'CLOSED' })
  @IsIn(EXPERT_CONVERSATION_STATUSES)
  status!: ExpertConversationStatus;
}
