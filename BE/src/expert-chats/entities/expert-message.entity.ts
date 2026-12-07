import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Account } from '../../accounts/entities/account.entity';
import {
  EXPERT_CHAT_ROLES,
  EXPERT_MESSAGE_TYPES,
  type ExpertChatRole,
  type ExpertMessageType,
} from '../expert-chat.constants';
import { ExpertConversation } from './expert-conversation.entity';

@Entity({ name: 'expert_messages' })
@Check(
  'CHK_expert_messages_sender_role',
  `"sender_role" IN (${EXPERT_CHAT_ROLES.map((r) => `'${r}'`).join(',')})`,
)
@Check(
  'CHK_expert_messages_type',
  `"message_type" IN (${EXPERT_MESSAGE_TYPES.map((t) => `'${t}'`).join(',')})`,
)
@Check(
  'CHK_expert_messages_read_state',
  `("is_read" = false AND "read_at" IS NULL) OR ("is_read" = true AND "read_at" IS NOT NULL)`,
)
@Check(
  'CHK_expert_messages_body',
  `("message_type" = 'TEXT' AND "content" IS NOT NULL AND length(btrim("content")) > 0) OR ("message_type" = 'IMAGE' AND "attachment_url" IS NOT NULL)`,
)
@Index('IDX_expert_messages_conv_created', [
  'conversationId',
  'createdAt',
  'id',
])
@Index(
  'IDX_expert_messages_conv_unread',
  ['conversationId', 'senderAccountId'],
  {
    where: `"is_read" = false`,
  },
)
@Index(
  'UQ_expert_messages_client_id',
  ['conversationId', 'senderAccountId', 'clientMessageId'],
  { unique: true, where: `"client_message_id" IS NOT NULL` },
)
export class ExpertMessage {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'conversation_id' })
  conversationId!: string;

  @ManyToOne(() => ExpertConversation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'conversation_id' })
  conversation!: ExpertConversation;

  @Column({ type: 'uuid', name: 'sender_account_id' })
  senderAccountId!: string;

  @ManyToOne(() => Account, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'sender_account_id' })
  senderAccount!: Account;

  @Column({ type: 'varchar', length: 20, name: 'sender_role' })
  senderRole!: ExpertChatRole;

  @Column({
    type: 'varchar',
    length: 20,
    name: 'message_type',
    default: 'TEXT',
  })
  messageType!: ExpertMessageType;

  @Column({ type: 'text', nullable: true })
  content!: string | null;

  @Column({
    type: 'varchar',
    length: 1000,
    name: 'attachment_url',
    nullable: true,
  })
  attachmentUrl!: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    name: 'client_message_id',
    nullable: true,
  })
  clientMessageId!: string | null;

  @Column({ type: 'boolean', name: 'is_read', default: false })
  isRead!: boolean;

  @Column({ type: 'timestamptz', name: 'read_at', nullable: true })
  readAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}
