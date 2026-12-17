import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { AssessmentEvidenceType } from '../handover-assessment.rules';
import { AppendOnlyEntity } from '../../common/entities/append-only.entity';
import { PlantAssessment } from './plant-assessment.entity';

/**
 * Ảnh bằng chứng thẩm định — append-only, bắt buộc ≥1/cây (service check),
 * đối xứng với INITIAL_PHOTO của khách lúc tạo đơn: trách nhiệm đổi tay phải
 * có bằng chứng 2 phía. GPS chống gian lận chụp sai chỗ.
 */
@Entity({ name: 'assessment_photos' })
export class AssessmentPhoto extends AppendOnlyEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'uuid', name: 'assessment_id' })
  assessmentId!: string;

  @ManyToOne(() => PlantAssessment, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'assessment_id' })
  assessment!: PlantAssessment;

  @Column({ type: 'varchar', length: 500, name: 'photo_url' })
  photoUrl!: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  caption!: string | null;

  // Loại ảnh (17/12/2026): OVERVIEW / LEAF / STEM / ROOT — ảnh cận chứng minh bộ phận chấm Xấu. Ảnh cũ = null.
  @Column({
    type: 'varchar',
    length: 20,
    name: 'evidence_type',
    nullable: true,
  })
  evidenceType!: AssessmentEvidenceType | null;

  @Column({
    type: 'numeric',
    precision: 9,
    scale: 6,
    name: 'gps_lat',
    nullable: true,
  })
  gpsLat!: string | null;

  @Column({
    type: 'numeric',
    precision: 9,
    scale: 6,
    name: 'gps_lng',
    nullable: true,
  })
  gpsLng!: string | null;
}
