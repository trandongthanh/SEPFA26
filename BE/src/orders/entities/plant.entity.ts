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
import { ServiceOrder } from './service-order.entity';

/**
 * PLANT = dòng-cây-trong-đơn, không phải hồ sơ cây trọn đời — cây chỉ tồn tại
 * trong phạm vi 1 đơn (ranh giới hệ thống, LANCARE_HUB_BUSINESS_CONTEXT §3).
 */
@Entity({ name: 'plants' })
// Thẻ chậu không trùng trong 1 đơn (NULL không vi phạm: cây đơn cũ đã nhận trước 13/12 không có thẻ).
@Index('UQ_plants_order_tag_code', ['serviceOrderId', 'tagCode'], {
  unique: true,
})
@Check(
  `"handover_decision" IS NULL OR "handover_decision" IN ('ACCEPT','ACCEPT_HIGH_RISK','REJECT')`,
)
export class Plant extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'uuid', name: 'service_order_id' })
  serviceOrderId!: string;

  @ManyToOne(() => ServiceOrder, (order) => order.plants, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'service_order_id' })
  serviceOrder!: ServiceOrder;

  @Column({ type: 'varchar', length: 255 })
  name!: string;

  // Thẻ chậu `LC-XXXX` (plant-tag-code.ts) — cấp lúc tạo đơn, khách ghi lên que cắm chậu; ảnh báo cáo kỳ phải thấy thẻ.
  @Column({ type: 'varchar', length: 8, name: 'tag_code', nullable: true })
  tagCode!: string | null;

  // Text tự do — đã bỏ bảng SPECIES (hệ thống không đoán giá theo loài).
  @Column({
    type: 'varchar',
    length: 255,
    name: 'species_name',
    nullable: true,
  })
  speciesName!: string | null;

  // Khách TỰ khai giá trị cây quý (tùy chọn) — nền của định giá 2 tầng + trần đền bù.
  @Column({ type: 'boolean', name: 'is_value_declared', default: false })
  isValueDeclared!: boolean;

  @Column({ type: 'bigint', name: 'declared_value', nullable: true })
  declaredValue!: string | null;

  // Tiền bảo đảm khai giá KHÁCH nộp cho cây này (declared-deposit.ts) — chốt lúc tạo đơn:
  // khai vượt 2 × giá gói → 10% giá khai, còn lại 0. Đơn mẫu: cây A 300.000, cây B 0.
  @Column({ type: 'bigint', name: 'declared_deposit', default: '0' })
  declaredDeposit!: string;

  // Mức đền của cây — chốt lúc vườn chốt biên bản nhận cây, cho MỌI cây được nhận:
  // có khai giá = declared_value, không khai = 2 × giá gói. Cây bị từ chối = null.
  @Column({ type: 'bigint', name: 'protection_cap', nullable: true })
  protectionCap!: string | null;

  // Quyết định của provider khi thẩm định từng cây tại bàn giao.
  @Column({
    type: 'varchar',
    length: 25,
    name: 'handover_decision',
    nullable: true,
  })
  handoverDecision!: 'ACCEPT' | 'ACCEPT_HIGH_RISK' | 'REJECT' | null;

  @Column({ type: 'boolean', name: 'is_high_risk', default: false })
  isHighRisk!: boolean;
}
