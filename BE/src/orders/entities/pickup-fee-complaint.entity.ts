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
import { CustomerProfile } from '../../customers/entities/customer-profile.entity';
import { ServiceOrder } from './service-order.entity';

export const PICKUP_FEE_COMPLAINT_STATUSES = [
  'OPEN', // chờ Admin phán, lệnh chi 60.000 bị giữ
  'UPHELD', // khách đúng: phí lấy cây về khách, vườn +1 lần bỏ đơn
  'REJECTED', // vườn đúng: vườn giữ phí lấy cây
] as const;
export type PickupFeeComplaintStatus =
  (typeof PICKUP_FEE_COMPLAINT_STATUSES)[number];

/**
 * Khách khiếu nại việc vườn giữ phí lấy cây ở đơn đã huỷ (từ chối hết cây, khách vắng, khách không giao cây).
 * Mỗi đơn tối đa một khiếu nại. Đơn vẫn CANCELLED; chỉ phí lấy cây chờ phán, tiền còn lại đã hoàn khách lúc huỷ.
 */
@Entity({ name: 'pickup_fee_complaints' })
@Check(
  'CHK_pickup_fee_complaints_status',
  `"status" IN ('OPEN','UPHELD','REJECTED')`,
)
@Index('UQ_pickup_fee_complaints_order', ['serviceOrderId'], { unique: true })
// Danh sách Admin: lọc theo trạng thái, cũ nhất lên đầu.
@Index('IDX_pickup_fee_complaints_status_created', ['status', 'createdAt'])
export class PickupFeeComplaint extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'service_order_id' })
  serviceOrderId!: string;

  @ManyToOne(() => ServiceOrder, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'service_order_id' })
  serviceOrder!: ServiceOrder;

  @Column({ type: 'uuid', name: 'customer_id' })
  customerId!: string;

  @ManyToOne(() => CustomerProfile, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'customer_id' })
  customer!: CustomerProfile;

  @Column({ type: 'varchar', length: 1000 })
  reason!: string;

  // Ảnh khách gửi kèm (0–5): cây thật, cổng nhà… Client upload trước rồi gửi URL.
  @Column({ type: 'text', array: true, name: 'photo_urls', default: '{}' })
  photoUrls!: string[];

  @Column({ type: 'varchar', length: 10, default: 'OPEN' })
  status!: PickupFeeComplaintStatus;

  // Admin ghi lúc phán — khách và vườn đều đọc được.
  @Column({
    type: 'varchar',
    length: 1000,
    name: 'resolution_note',
    nullable: true,
  })
  resolutionNote!: string | null;

  @Column({ type: 'uuid', name: 'resolved_by_account_id', nullable: true })
  resolvedByAccountId!: string | null;

  @ManyToOne(() => Account, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'resolved_by_account_id' })
  resolvedBy!: Account | null;

  @Column({ type: 'timestamptz', name: 'resolved_at', nullable: true })
  resolvedAt!: Date | null;
}
