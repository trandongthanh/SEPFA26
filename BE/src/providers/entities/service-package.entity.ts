import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';
import { ProviderProfile } from './provider-profile.entity';
import type {
  CareEnvironment,
  CareTask,
  CommittedMetric,
  MonitoringCommitment,
  SuitableSpecies,
} from '../care-plan';

@Entity({ name: 'service_packages' })
// Chặn giá trị vô lý ngay ở DB (số ngày/cây/giá không được âm hoặc <= 0).
@Check(`"duration_days" > 0`)
@Check(`"report_frequency_days" > 0`)
@Check(`"max_plants" > 0`)
@Check(`"base_price" >= 0`)
export class ServicePackage extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // KHÔNG unique → nhiều gói cùng 1 provider (quan hệ 1-nhiều).
  @Index()
  @Column({ type: 'uuid', name: 'provider_id' })
  providerId!: string;

  @ManyToOne(() => ProviderProfile, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider!: ProviderProfile;

  @Column({ type: 'varchar', length: 255 })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'integer', name: 'duration_days' })
  durationDays!: number;

  @Column({ type: 'integer', name: 'report_frequency_days' })
  reportFrequencyDays!: number;

  @Column({ type: 'integer', name: 'max_plants' })
  maxPlants!: number;

  // Tiền: bigint, đơn vị đồng (số nguyên). Trả về string để tránh mất chính xác (như ratingAvg).
  @Column({ type: 'bigint', name: 'base_price' })
  basePrice!: string;

  @Column({ type: 'boolean', name: 'is_active', default: true })
  isActive!: boolean;

  @Column({
    type: 'varchar',
    length: 20,
    name: 'approval_status',
    default: 'PENDING',
  })
  approvalStatus!: 'PENDING' | 'APPROVED' | 'REJECTED';

  @Column({ type: 'text', name: 'rejection_reason', nullable: true })
  rejectionReason!: string | null;

  // ── Gói chi tiết (mentor 07/12). Gói cũ = null hết = "vườn chưa khai lộ trình", vẫn bán được;
  // gói tạo mới / vườn sửa thì DTO bắt khai (xem care-plan.ts). jsonb vì luôn đọc/ghi nguyên khối, ≤15 dòng.

  // Lộ trình lặp: [{ category, everyDays (null = 1 lần), startDay, detail }].
  @Column({ type: 'jsonb', name: 'care_schedule', nullable: true })
  careSchedule!: CareTask[] | null;

  // Gói gồm những gì (≥1 dòng khi khai).
  @Column({ type: 'jsonb', nullable: true })
  inclusions!: string[] | null;

  // Không gồm (tuỳ chọn).
  @Column({ type: 'jsonb', nullable: true })
  exclusions!: string[] | null;

  // Điều kiện vườn nhận cây (≥1 dòng khi khai) — vườn nêu khi từ chối cây lúc nhận.
  @Column({ type: 'jsonb', name: 'acceptance_conditions', nullable: true })
  acceptanceConditions!: string[] | null;

  // Khoảng môi trường cam kết (°C, %, lux) — so với số đo trong báo cáo kỳ.
  @Column({ type: 'jsonb', name: 'care_environment', nullable: true })
  careEnvironment!: CareEnvironment | null;

  // 0–7 số đo sinh trưởng gói cam kết đo trong mỗi báo cáo kỳ.
  @Column({ type: 'jsonb', name: 'committed_metrics', nullable: true })
  committedMetrics!: CommittedMetric[] | null;

  // 0–5 mục cam kết giám sát (ảnh cận lá/thân/rễ/giá thể, pH + EC) — chụp vào đơn, thiếu mục là chặn nộp báo cáo.
  @Column({ type: 'jsonb', name: 'monitoring_commitments', nullable: true })
  monitoringCommitments!: MonitoringCommitment[] | null;

  // Loại lan phù hợp — chỉ tham khảo, KHÔNG chặn khách đặt. code null = vườn tự nhập.
  @Column({ type: 'jsonb', name: 'suitable_species', nullable: true })
  suitableSpecies!: SuitableSpecies[] | null;
}
