import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Account } from '../../accounts/entities/account.entity';
import { BaseEntity } from '../../common/entities/base.entity';
import { CustomerProfile } from '../../customers/entities/customer-profile.entity';
import { ProviderProfile } from '../../providers/entities/provider-profile.entity';
import { ServicePackage } from '../../providers/entities/service-package.entity';
import type { PackageCarePlan } from '../../providers/care-plan';
import type { CancelCode, CancelledBy } from '../cancel-rules';
import { OrderStatus } from '../order-status';
import { Plant } from './plant.entity';

@Entity({ name: 'service_orders' })
// Đặt tên cố định để file sql/2026-11-11-order-status-15.sql tạo đúng tên này → synchronize không drop/tạo lại.
@Check(
  'CHK_service_orders_status',
  `"status" IN ('DRAFT','PENDING_PROVIDER','AGREEMENT_PENDING','AWAITING_PAYMENT','PAID','HANDOVER_IN_PROGRESS','HANDOVER_AWAITING_CONFIRM','IN_CARE','RETURN_IN_PROGRESS','RETURN_AWAITING_CONFIRM','COMPLETED','REJECTED','EXPIRED','CANCELLED','DISPUTED')`,
)
@Check(`"plant_count" > 0`)
// Tên cố định để SQL tay đổi được danh sách về sau. SYSTEM = hệ thống tự huỷ (bộ quét hạn), không ai bấm.
@Check(
  'CHK_service_orders_cancelled_by',
  `"cancelled_by" IS NULL OR "cancelled_by" IN ('CUSTOMER','PROVIDER','SYSTEM')`,
)
// Tên cố định khớp sql/2026-12-17-provider-fault-termination.sql (synchronize không tạo lại).
@Check(
  'CHK_service_orders_fault_missed_days',
  `"fault_missed_days" IS NULL OR ("fault_missed_days" >= 0 AND "service_end_at" IS NOT NULL)`,
)
// Tên cố định khớp sql/2026-12-20-care-feedback-money.sql.
@Check(
  'CHK_service_orders_fault_exit_at',
  `"fault_exit_at" IS NULL OR "service_end_at" IS NOT NULL`,
)
// Bộ quét hạn chạy mỗi phút lọc theo trạng thái (+ giờ hẹn với hạn "vườn không tới") — không quét cả bảng.
@Index('IDX_service_orders_status_pickup', ['status', 'scheduledPickupAt'])
// Bộ quét hạn trả cây (nhắc 6 giờ, ghi trễ) lọc đơn IN_CARE / RETURN_IN_PROGRESS theo return_due_at.
@Index('IDX_service_orders_status_return_due', ['status', 'returnDueAt'])
export class ServiceOrder extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // Vừa mã tra cứu, vừa nội dung chuyển khoản để webhook map tiền về đúng đơn.
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 30, name: 'order_code' })
  orderCode!: string;

  // FK chủ-thể-nghiệp-vụ trỏ PROFILE (không phải ACCOUNT) — quy ước FK toàn hệ thống.
  @Index()
  @Column({ type: 'uuid', name: 'customer_id' })
  customerId!: string;

  @ManyToOne(() => CustomerProfile, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'customer_id' })
  customer!: CustomerProfile;

  @Index()
  @Column({ type: 'uuid', name: 'provider_id' })
  providerId!: string;

  @ManyToOne(() => ProviderProfile, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'provider_id' })
  provider!: ProviderProfile;

  @Column({ type: 'uuid', name: 'service_package_id' })
  servicePackageId!: string;

  // RESTRICT: gói đã có đơn thì không xóa cứng được (xóa mềm vẫn ok) — đơn cần đọc lại gói gốc.
  @ManyToOne(() => ServicePackage, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'service_package_id' })
  servicePackage!: ServicePackage;

  @Column({ type: 'varchar', length: 40, default: 'DRAFT' })
  status!: OrderStatus;

  @Column({ type: 'integer', name: 'plant_count' })
  plantCount!: number;

  // 4 snapshot chụp từ gói lúc TẠO đơn — mọi tính toán sau này dùng snapshot, không đọc live gói.
  @Column({ type: 'bigint', name: 'base_price_snapshot' })
  basePriceSnapshot!: string;

  // Phí đi lấy cây theo km (km đo bằng Goong DistanceMatrix, tra bảng shipping_rates) — đóng băng lúc tạo đơn.
  @Column({ type: 'bigint', name: 'pickup_fee_snapshot' })
  pickupFeeSnapshot!: string;

  @Column({ type: 'integer', name: 'duration_days_snapshot' })
  durationDaysSnapshot!: number;

  @Column({ type: 'integer', name: 'report_frequency_snapshot' })
  reportFrequencySnapshot!: number;

  // Bản chụp gói chi tiết lúc tạo đơn (lộ trình, gồm / không gồm, điều kiện nhận, môi trường, chỉ số, loại lan):
  // vườn sửa gói sau đó thì đơn vẫn giữ đúng lộ trình khách đã thấy. Gói cũ chưa khai / đơn trước 07/12/2026 = null.
  @Column({ type: 'jsonb', name: 'package_snapshot', nullable: true })
  packageSnapshot!: PackageCarePlan | null;

  // Giá dịch vụ TẠM = basePrice × plantCount (KHÔNG gồm ship — ship là payment component riêng).
  @Column({ type: 'bigint', name: 'provisional_total' })
  provisionalTotal!: string;

  // Khóa giá tạm khi đủ 2 chữ ký online (thay bảng VALUATION đã bỏ).
  @Column({
    type: 'timestamptz',
    name: 'provisional_locked_at',
    nullable: true,
  })
  provisionalLockedAt!: Date | null;

  // Giá CHÍNH THỨC chốt tại bàn giao (định giá 2 tầng).
  @Column({ type: 'bigint', name: 'final_total', nullable: true })
  finalTotal!: string | null;

  @Column({ type: 'timestamptz', name: 'care_started_at', nullable: true })
  careStartedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'care_due_at', nullable: true })
  careDueAt!: Date | null;

  // Giờ hẹn lấy cây khách chọn lúc tạo đơn — mốc DUY NHẤT của luật hủy 1 mốc.
  @Column({ type: 'timestamptz', name: 'scheduled_pickup_at' })
  scheduledPickupAt!: Date;

  @Column({
    type: 'varchar',
    length: 255,
    name: 'pickup_address',
    nullable: true,
  })
  pickupAddress!: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, name: 'pickup_gps_lat' })
  pickupGpsLat!: string;

  @Column({ type: 'numeric', precision: 9, scale: 6, name: 'pickup_gps_lng' })
  pickupGpsLng!: string;

  // Km đường bộ đã dùng tính pickupFeeSnapshot, ghi lúc tạo đơn. Đơn tạo trước 01/12/2026 = null
  // (không suy ngược được km từ phí).
  @Column({
    type: 'numeric',
    precision: 7,
    scale: 2,
    name: 'pickup_distance_km',
    nullable: true,
  })
  pickupDistanceKm!: string | null;

  @Column({ type: 'text', name: 'customer_note', nullable: true })
  customerNote!: string | null;

  // Ba hạn chờ trước thanh toán = sớm hơn trong (lúc vào trạng thái + 24 giờ) và (giờ hẹn − 3 giờ),
  // xem cancel-rules.ts. Rỗng = đơn tạo trước khi có luật hạn (bộ quét và các route bỏ qua dòng rỗng).
  // Hạn vườn trả lời — đặt lúc khách gửi đơn; quá hạn → EXPIRED.
  @Column({
    type: 'timestamptz',
    name: 'provider_respond_due_at',
    nullable: true,
  })
  providerRespondDueAt!: Date | null;

  // Hạn hai bên ký — đặt lúc vườn nhận đơn; quá hạn → CANCELLED (SIGN_TIMEOUT).
  @Column({ type: 'timestamptz', name: 'agreement_due_at', nullable: true })
  agreementDueAt!: Date | null;

  // Hạn khách thanh toán — đặt lúc đủ 2 chữ ký; quá hạn → CANCELLED (PAYMENT_TIMEOUT).
  @Column({ type: 'timestamptz', name: 'payment_due_at', nullable: true })
  paymentDueAt!: Date | null;

  // Ai BẤM huỷ; hệ thống tự huỷ → SYSTEM. Lỗi của ai đọc ở cancel_code.
  @Column({ type: 'varchar', length: 10, name: 'cancelled_by', nullable: true })
  cancelledBy!: CancelledBy | null;

  // Mã lý do huỷ cố định (danh sách ở cancel-rules.ts); cancel_reason bên dưới là chữ tự do người huỷ nhập.
  @Column({ type: 'varchar', length: 40, name: 'cancel_code', nullable: true })
  cancelCode!: CancelCode | null;

  @Column({ type: 'timestamptz', name: 'cancelled_at', nullable: true })
  cancelledAt!: Date | null;

  // Hạn khách khiếu nại việc vườn giữ phí lấy cây (28/12/2026). Null = lần huỷ này không khiếu nại được / đơn cũ.
  @Column({
    type: 'timestamptz',
    name: 'pickup_fee_complaint_due_at',
    nullable: true,
  })
  pickupFeeComplaintDueAt!: Date | null;

  // Lúc tiền đơn về (webhook SePay đổi đơn sang PAID). Chưa từng trả → null, kể cả đơn đã huỷ trước khi trả.
  // App đọc field này để biết đã thanh toán chưa; settlement.customerTotal chỉ là số phải trả.
  @Column({ type: 'timestamptz', name: 'paid_at', nullable: true })
  paidAt!: Date | null;

  @Column({
    type: 'varchar',
    length: 500,
    name: 'cancel_reason',
    nullable: true,
  })
  cancelReason!: string | null;

  // ---- Lấy cây về sớm + khách vắng khi trả + Admin "khách bỏ cây" (sql/2026-12-05-early-return.sql) ----

  // Lúc khách bấm "lấy cây về sớm" = mốc tính số ngày đã dùng. Null = đơn thường (chăm đủ hạn).
  @Column({ type: 'timestamptz', name: 'service_end_at', nullable: true })
  serviceEndAt!: Date | null;

  // DẤU "lúc khách bấm lấy về, cửa mở vì bỏ báo cáo liên tiếp ≥ 6 ngày" (sql/2026-12-17-provider-fault-termination.sql):
  // con số = tổng ngày các kỳ bỏ lỡ lúc bấm, chỉ để hiện và đối chiếu. Từ PR2 tiền KHÔNG đọc con số này (tiền đọc
  // care_report_misses theo lịch ô, payments/settle-order.ts `loadLaborFacts`). Null = cửa không mở vì bỏ báo cáo.
  @Column({ type: 'int', name: 'fault_missed_days', nullable: true })
  faultMissedDays!: number | null;

  // Lúc lần lấy về được tính là qua cửa "vườn có lỗi" (PR2): = service_end_at khi bấm lúc cửa mở, hoặc = mốc lỗi F
  // khi khách bấm trước, vườn thành lỗi sau. Ghi đúng 1 lần (orders/fault-exit.ts `markFaultExit`), cùng lúc vườn
  // +1 bỏ đơn. Null = lấy về thường / chăm đủ gói.
  @Column({ type: 'timestamptz', name: 'fault_exit_at', nullable: true })
  faultExitAt!: Date | null;

  // Hạn vườn chốt biên bản trả: lúc bấm + 24 giờ, hoặc giờ giao lại khách chọn + 30 phút.
  // Null khi đồng hồ dừng (vườn vừa báo khách vắng, khách chưa chọn giờ) hoặc đơn thường.
  @Column({ type: 'timestamptz', name: 'return_due_at', nullable: true })
  returnDueAt!: Date | null;

  // Bộ quét đã nhắc vườn "còn 6 giờ tới hạn trả" (chọn giờ giao lại thì đặt lại null).
  @Column({ type: 'timestamptz', name: 'return_reminded_at', nullable: true })
  returnRemindedAt!: Date | null;

  // Bộ quét đã ghi vườn trả trễ (tối đa 1 lần/đơn — cộng late_return_count của vườn đúng 1 lần).
  @Column({ type: 'timestamptz', name: 'return_late_at', nullable: true })
  returnLateAt!: Date | null;

  // Số lần vườn báo khách vắng trong đợt trả (0–2).
  @Column({
    type: 'smallint',
    name: 'customer_absent_count',
    default: 0,
  })
  customerAbsentCount!: number;

  // Lần vườn báo khách vắng gần nhất — mốc của khung 48 giờ khách chọn giờ giao lại.
  @Column({ type: 'timestamptz', name: 'absent_reported_at', nullable: true })
  absentReportedAt!: Date | null;

  // Giờ giao lại khách chọn (chỉ được chọn 1 lần).
  @Column({ type: 'timestamptz', name: 'redelivery_at', nullable: true })
  redeliveryAt!: Date | null;

  // Lúc đơn đủ điều kiện để Admin xét "khách bỏ cây": báo vắng lần 2, hoặc bộ quét thấy quá 48 giờ chưa chọn giờ.
  @Column({ type: 'timestamptz', name: 'abandon_review_at', nullable: true })
  abandonReviewAt!: Date | null;

  // Admin chốt "khách bỏ cây" (IN_CARE → COMPLETED).
  @Column({ type: 'timestamptz', name: 'abandoned_at', nullable: true })
  abandonedAt!: Date | null;

  @Column({ type: 'uuid', name: 'abandoned_by_account_id', nullable: true })
  abandonedByAccountId!: string | null;

  @ManyToOne(() => Account, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'abandoned_by_account_id' })
  abandonedBy!: Account | null;

  @Column({
    type: 'varchar',
    length: 500,
    name: 'abandon_note',
    nullable: true,
  })
  abandonNote!: string | null;

  // Vườn giữ cây cho khách tới lấy đến mốc này = abandoned_at + 14 ngày.
  @Column({ type: 'timestamptz', name: 'plant_hold_until', nullable: true })
  plantHoldUntil!: Date | null;

  // Vườn bấm "khách đã tới lấy cây" (đơn bỏ cây).
  @Column({ type: 'timestamptz', name: 'plants_collected_at', nullable: true })
  plantsCollectedAt!: Date | null;

  @OneToMany(() => Plant, (plant) => plant.serviceOrder, {
    cascade: ['insert'],
  })
  plants!: Plant[];
}
