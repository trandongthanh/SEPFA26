import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';

export type OrchidPriceReportStatus = 'RUNNING' | 'DRAFT' | 'APPROVED' | 'REJECTED' | 'FAILED';

@Entity({ name: 'orchid_price_reports' })
export class OrchidPriceReport extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'varchar', length: 20, default: 'RUNNING' })
  status!: OrchidPriceReportStatus;

  @Column({ type: 'date', name: 'as_of' })
  asOf!: string;

  @Column({ type: 'date', name: 'window_start', nullable: true })
  windowStart!: string | null;

  @Column({ type: 'date', name: 'window_end', nullable: true })
  windowEnd!: string | null;

  @Column({ type: 'text', nullable: true })
  method!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  report!: Record<string, any> | null;

  @Column({ type: 'integer', name: 'fetched_sources', default: 0 })
  fetchedSources!: number;

  @Column({ type: 'integer', name: 'extracted_count', default: 0 })
  extractedCount!: number;

  @Column({ type: 'jsonb', name: 'source_errors', nullable: true })
  sourceErrors!: any[] | null;

  @Column({ type: 'uuid', name: 'created_by_account_id' })
  createdByAccountId!: string;

  @Column({ type: 'uuid', name: 'reviewed_by_account_id', nullable: true })
  reviewedByAccountId!: string | null;

  @Column({ type: 'timestamptz', name: 'reviewed_at', nullable: true })
  reviewedAt!: Date | null;

  @Column({ type: 'text', name: 'review_note', nullable: true })
  reviewNote!: string | null;

  @Column({ type: 'varchar', length: 255, name: 'ai_job_id', nullable: true })
  aiJobId!: string | null;
}
