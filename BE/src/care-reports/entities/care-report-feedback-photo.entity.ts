import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { AppendOnlyEntity } from '../../common/entities/append-only.entity';
import type { EvidenceType } from '../care-report.constants';
import { CareReportFeedback } from './care-report-feedback.entity';

/** Ảnh vườn gửi kèm lời giải trình phản ánh — cột y như ảnh báo cáo kỳ (care_report_evidence). Chỉ thêm. */
@Entity({ name: 'care_report_feedback_photos' })
@Check(
  'CHK_care_report_feedback_photos_type',
  `"evidence_type" IN ('OVERVIEW','LEAF','STEM','ROOT','SUBSTRATE')`,
)
export class CareReportFeedbackPhoto extends AppendOnlyEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'uuid', name: 'feedback_id' })
  feedbackId!: string;

  @ManyToOne(() => CareReportFeedback, (feedback) => feedback.photos, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'feedback_id' })
  feedback!: CareReportFeedback;

  @Column({ type: 'varchar', length: 10, name: 'evidence_type' })
  evidenceType!: EvidenceType;

  @Column({ type: 'varchar', length: 500, name: 'photo_url' })
  photoUrl!: string;

  @Column({ type: 'text', nullable: true })
  caption!: string | null;
}
