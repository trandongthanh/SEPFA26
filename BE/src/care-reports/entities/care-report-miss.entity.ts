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
import { ServiceOrder } from '../../orders/entities/service-order.entity';

/**
 * Kỳ báo cáo vườn bỏ lỡ (mốc 3): cửa sổ nộp ±1 ngày đã đóng mà chưa có báo cáo. Bộ quét ghi 1 dòng/kỳ,
 * cộng provider_profiles.missed_report_count và báo khách đúng 1 lần (UNIQUE chặn ghi trùng).
 * Chỉ đơn có bản chụp gói. Chỉ thêm, không sửa.
 */
@Entity({ name: 'care_report_misses' })
@Index('UQ_CARE_REPORT_MISS_ORDER_PERIOD', ['serviceOrderId', 'periodIndex'], {
  unique: true,
})
@Check('CHK_care_report_misses_period_index', `"period_index" >= 1`)
export class CareReportMiss extends AppendOnlyEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'service_order_id' })
  serviceOrderId!: string;

  @ManyToOne(() => ServiceOrder, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'service_order_id' })
  serviceOrder!: ServiceOrder;

  @Column({ type: 'integer', name: 'period_index' })
  periodIndex!: number;

  // 00:00 giờ VN ngày sau ngày đóng cửa sổ (vd kỳ 2 đóng 15/12 → 00:00 16/12).
  @Column({ type: 'timestamptz', name: 'window_closed_at' })
  windowClosedAt!: Date;
}
