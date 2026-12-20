import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Account } from '../../accounts/entities/account.entity';
import { ServiceOrder } from '../../orders/entities/service-order.entity';
import { CareReport } from './care-report.entity';
import { CareReportFeedbackPlant } from './care-report-feedback-plant.entity';
import { CareReportFeedbackPhoto } from './care-report-feedback-photo.entity';

/**
 * Khách phản ánh một báo cáo kỳ (PR1, chốt 18/12/2026): mỗi báo cáo tối đa 1 phản ánh, mỗi đơn tối đa 3.
 * Vườn trả lời 1 lần trước reply_due_at (= lúc gửi + 48 giờ); quá hạn chưa trả lời = im lặng → mọi dòng cây
 * thành lỗi vườn (tính theo giờ ở feedback.rules.ts, bộ quét chỉ ghi lại silent_recorded_at + báo hai bên).
 * Kết quả từng cây ở care_report_feedback_plants; ảnh vườn giải trình ở care_report_feedback_photos.
 */
@Entity({ name: 'care_report_feedbacks' })
export class CareReportFeedback {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'uuid', name: 'service_order_id' })
  serviceOrderId!: string;

  @ManyToOne(() => ServiceOrder, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'service_order_id' })
  serviceOrder!: ServiceOrder;

  // UNIQUE: mỗi báo cáo kỳ chỉ 1 phản ánh (lưới an toàn cho 2 lần bấm cùng lúc).
  @Index('UQ_care_report_feedbacks_care_report', { unique: true })
  @Column({ type: 'uuid', name: 'care_report_id' })
  careReportId!: string;

  @ManyToOne(() => CareReport, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'care_report_id' })
  careReport!: CareReport;

  /** Kỳ của báo cáo bị phản ánh (chép từ care_reports.period_index). */
  @Column({ type: 'integer', name: 'period_index' })
  periodIndex!: number;

  /** Ghi chú của khách (không bắt buộc). */
  @Column({ type: 'varchar', length: 500, nullable: true })
  note!: string | null;

  @Column({ type: 'uuid', name: 'created_by_account_id' })
  createdByAccountId!: string;

  @ManyToOne(() => Account, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'created_by_account_id' })
  createdBy!: Account;

  /** Hạn vườn trả lời = created_at + 48 giờ (đúng hạn vẫn trả lời được). */
  @Column({ type: 'timestamptz', name: 'reply_due_at' })
  replyDueAt!: Date;

  /** Bộ quét đã nhắc vườn (còn 12 giờ tới hạn) — nhắc đúng 1 lần. */
  @Column({ type: 'timestamptz', name: 'provider_reminded_at', nullable: true })
  providerRemindedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'replied_at', nullable: true })
  repliedAt!: Date | null;

  /** Giải trình của vườn (10–2000 ký tự). */
  @Column({ type: 'text', name: 'reply_note', nullable: true })
  replyNote!: string | null;

  /** Lúc bộ quét (hoặc Admin phán) ghi lại "vườn im lặng" — chỉ là dấu đã ghi, kết quả tính theo giờ. */
  @Column({ type: 'timestamptz', name: 'silent_recorded_at', nullable: true })
  silentRecordedAt!: Date | null;

  /** Bộ quét đã nhắc Admin (còn 24 giờ tới hạn phán dòng kháng) — nhắc đúng 1 lần. */
  @Column({ type: 'timestamptz', name: 'admin_reminded_at', nullable: true })
  adminRemindedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => CareReportFeedbackPlant, (plant) => plant.feedback, {
    cascade: ['insert'],
  })
  plants!: CareReportFeedbackPlant[];

  @OneToMany(() => CareReportFeedbackPhoto, (photo) => photo.feedback)
  photos!: CareReportFeedbackPhoto[];
}
