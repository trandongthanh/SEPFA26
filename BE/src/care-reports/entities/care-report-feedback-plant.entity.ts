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
import { AppendOnlyEntity } from '../../common/entities/append-only.entity';
import { Plant } from '../../orders/entities/plant.entity';
import type { FeedbackOutcome, FeedbackPart } from '../feedback.rules';
import { CareReportFeedback } from './care-report-feedback.entity';

/**
 * Một cây trong phản ánh: bộ phận khách phản ánh + kết quả. Dòng không xoá; chỉ đổi theo luật:
 * PENDING_REPLY → (vườn trả lời) NO_DEDUCTION | PENDING_ADMIN | FAULT, hoặc → (im lặng) FAULT;
 * PENDING_ADMIN → (Admin) FAULT | NOT_FAULT; FAULT do im lặng → (Admin, đơn còn chăm) NOT_FAULT.
 * fault_at = lúc cây thành "lỗi vườn", đặt MỘT lần, không ghi đè (PR2 tính tiền từ đây).
 * period_from_day / period_to_day = khoảng ngày của kỳ bị phản ánh (report-windows.ts periodDayRange).
 */
@Entity({ name: 'care_report_feedback_plants' })
@Index(
  'UQ_care_report_feedback_plants_feedback_plant',
  ['feedbackId', 'plantId'],
  {
    unique: true,
  },
)
@Check(
  'CHK_care_report_feedback_plants_outcome',
  `"outcome" IN ('PENDING_REPLY','NO_DEDUCTION','FAULT','PENDING_ADMIN','NOT_FAULT')`,
)
@Check(
  'CHK_care_report_feedback_plants_period',
  `"period_from_day" >= 1 AND "period_to_day" >= "period_from_day"`,
)
export class CareReportFeedbackPlant extends AppendOnlyEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'uuid', name: 'feedback_id' })
  feedbackId!: string;

  @ManyToOne(() => CareReportFeedback, (feedback) => feedback.plants, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'feedback_id' })
  feedback!: CareReportFeedback;

  @Index()
  @Column({ type: 'uuid', name: 'plant_id' })
  plantId!: string;

  @ManyToOne(() => Plant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'plant_id' })
  plant!: Plant;

  /** Bộ phận khách phản ánh: 1–3 phần tử không trùng trong LEAF / STEM / ROOT. */
  @Column({ type: 'text', array: true })
  parts!: FeedbackPart[];

  /** Chụp lúc vườn trả lời: mọi bộ phận nằm trong cờ rủi ro? null = chưa phân loại (chưa trả lời / im lặng). */
  @Column({ type: 'boolean', name: 'in_scope', nullable: true })
  inScope!: boolean | null;

  /** Vườn kháng cây này lúc trả lời. */
  @Column({ type: 'boolean', default: false })
  appealed!: boolean;

  @Column({ type: 'varchar', length: 20, default: 'PENDING_REPLY' })
  outcome!: FeedbackOutcome;

  @Column({ type: 'timestamptz', name: 'fault_at', nullable: true })
  faultAt!: Date | null;

  @Column({ type: 'integer', name: 'period_from_day' })
  periodFromDay!: number;

  @Column({ type: 'integer', name: 'period_to_day' })
  periodToDay!: number;

  /** Hạn Admin phán dòng kháng = lúc vườn trả lời + 72 giờ. */
  @Column({ type: 'timestamptz', name: 'admin_due_at', nullable: true })
  adminDueAt!: Date | null;

  @Column({ type: 'uuid', name: 'resolved_by_account_id', nullable: true })
  resolvedByAccountId!: string | null;

  @ManyToOne(() => Account, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'resolved_by_account_id' })
  resolvedBy!: Account | null;

  @Column({ type: 'timestamptz', name: 'resolved_at', nullable: true })
  resolvedAt!: Date | null;

  @Column({ type: 'text', name: 'admin_note', nullable: true })
  adminNote!: string | null;
}
