import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Account } from '../../accounts/entities/account.entity';
import { BaseEntity } from '../../common/entities/base.entity';
import { ProviderProfile } from '../../providers/entities/provider-profile.entity';
import {
  EXPERT_CONVERSATION_STATUSES,
  type ExpertConversationStatus,
} from '../expert-chat.constants';

@Entity({ name: 'expert_conversations' })
@Check(
  'CHK_expert_conversations_status',
  `"status" IN (${EXPERT_CONVERSATION_STATUSES.map((s) => `'${s}'`).join(',')})`,
)
@Check(
  'CHK_expert_conversations_unread',
  `"customer_unread_count" >= 0 AND "provider_unread_count" >= 0`,
)
@Index(
  'UQ_expert_conversations_customer_provider',
  ['customerAccountId', 'providerId'],
  { unique: true },
)
@Index('IDX_expert_conversations_customer_last', [
  'customerAccountId',
  'lastMessageAt',
])
@Index('IDX_expert_conversations_provider_last', [
  'providerAccountId',
  'lastMessageAt',
])
export class ExpertConversation extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'customer_account_id' })
  customerAccountId!: string;

  @ManyToOne(() => Account, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'customer_account_id' })
  customerAccount!: Account;

  @Column({ type: 'uuid', name: 'provider_id' })
  providerId!: string;

  @ManyToOne(() => ProviderProfile, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider!: ProviderProfile;

  @Column({ type: 'uuid', name: 'provider_account_id' })
  providerAccountId!: string;

  @ManyToOne(() => Account, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_account_id' })
  providerAccount!: Account;

  @Column({ type: 'varchar', length: 20, default: 'OPEN' })
  status!: ExpertConversationStatus;

  @Column({ type: 'varchar', length: 200, nullable: true })
  subject!: string | null;

  @Column({ type: 'uuid', name: 'last_message_id', nullable: true })
  lastMessageId!: string | null;

  @Column({
    type: 'varchar',
    length: 300,
    name: 'last_message_preview',
    nullable: true,
  })
  lastMessagePreview!: string | null;

  @Column({ type: 'timestamptz', name: 'last_message_at', nullable: true })
  lastMessageAt!: Date | null;

  @Column({
    type: 'uuid',
    name: 'last_message_sender_account_id',
    nullable: true,
  })
  lastMessageSenderAccountId!: string | null;

  @Column({ type: 'integer', name: 'customer_unread_count', default: 0 })
  customerUnreadCount!: number;

  @Column({ type: 'integer', name: 'provider_unread_count', default: 0 })
  providerUnreadCount!: number;
}
