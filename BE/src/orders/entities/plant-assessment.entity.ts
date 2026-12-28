import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { PartCondition } from '../../care-reports/care-report.constants';
import type { RejectReason, RiskPart } from '../handover-assessment.rules';
import { AppendOnlyEntity } from '../../common/entities/append-only.entity';
import { Account } from '../../accounts/entities/account.entity';
import { Handover } from './handover.entity';
import { Plant } from './plant.entity';

/**
 * Thẩm định cây tại bàn giao — append-only: re-assess tạo bản ghi MỚI,
 * PLANT.handoverDecision lấy bản mới nhất, chuỗi bằng chứng cũ giữ nguyên.
 * checklist jsonb thay bảng ASSESSMENT_ITEM (linh hoạt tiêu chí theo loài).
 */
@Entity({ name: 'plant_assessments' })
export class PlantAssessment extends AppendOnlyEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // Quan hệ CHÍNH: thẩm định gắn với cây.
  @Index()
  @Column({ type: 'uuid', name: 'plant_id' })
  plantId!: string;

  @ManyToOne(() => Plant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'plant_id' })
  plant!: Plant;

  // FK phụ: trong phiên bàn giao nào (nullable — Phase 2 có thẩm định giữa kỳ).
  @Column({ type: 'uuid', name: 'handover_id', nullable: true })
  handoverId!: string | null;

  @ManyToOne(() => Handover, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'handover_id' })
  handover!: Handover | null;

  // Trỏ ACCOUNT (FK người-hành-động) — đúng quy ước FK toàn hệ thống.
  @Column({ type: 'uuid', name: 'assessor_id' })
  assessorId!: string;

  @ManyToOne(() => Account, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'assessor_id' })
  assessor!: Account;

  @Column({ type: 'jsonb' })
  checklist!: Record<string, unknown>;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  // Phiếu chấm Lá / Thân–giả hành / Rễ (Tốt / Bình thường / Xấu) — chốt 17/12/2026. Bản ghi cũ = null.
  @Column({
    type: 'varchar',
    length: 10,
    name: 'leaf_condition',
    nullable: true,
  })
  leafCondition!: PartCondition | null;

  @Column({
    type: 'varchar',
    length: 10,
    name: 'stem_condition',
    nullable: true,
  })
  stemCondition!: PartCondition | null;

  @Column({
    type: 'varchar',
    length: 10,
    name: 'root_condition',
    nullable: true,
  })
  rootCondition!: PartCondition | null;

  // Bộ phận ghi trên cờ rủi ro lúc nhận (1–2 bộ phận đã chấm Xấu); không gắn cờ / bản ghi cũ = null.
  @Column({ type: 'text', array: true, name: 'risk_parts', nullable: true })
  riskParts!: RiskPart[] | null;

  // Lý do vườn từ chối cây (28/12/2026): POOR_CONDITION | WRONG_PLANT | CANNOT_CARE. Không từ chối / bản ghi cũ = null.
  @Column({
    type: 'varchar',
    length: 20,
    name: 'reject_reason',
    nullable: true,
  })
  rejectReason!: RejectReason | null;
}
