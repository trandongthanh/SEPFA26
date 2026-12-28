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
import { ServiceOrder } from '../../orders/entities/service-order.entity';
import { ProviderProfile } from '../../providers/entities/provider-profile.entity';
import { PaymentTransaction } from './payment-transaction.entity';

/**
 * Lệnh chi — tiền thật phải chuyển ra khỏi tài khoản nền tảng. Mỗi dòng có ĐÚNG MỘT người nhận:
 * vườn (`provider_id`) hoặc khách (`customer_id`).
 * PAYOUT (vườn): sinh lúc chia tiền cuối đơn (cùng transaction với bút toán PAYOUT trong escrow_ledger),
 * chờ `eligible_at` (thời gian admin đối soát, env DISBURSE_HOLD_MINUTES, mặc định 3 ngày) rồi mới chi.
 * Cách chi: admin quét VietQR có `payout_code` trong nội dung → SePay báo tiền ra → webhook khớp mã + số tiền
 * → tự PAID (`paid_source` = BANK, bank-payout.ts). Bấm "Đã chuyển" tay (`paid_source` = ADMIN) chỉ để dự phòng.
 * REFUND (khách): tiền sổ đơn hoàn cho khách — phần chênh cây bị từ chối lúc nhận, tiền công hoàn
 * khi vườn có lỗi — kèm 6% tương ứng; chi được ngay (`eligible_at` = lúc chia tiền).
 * COMPENSATION (khách) / SECURITY_RETURN (vườn): hai dòng của sổ bảo đảm, khai sẵn kiểu, ghi từ
 * đợt tiền bảo đảm.
 * DECLARED_RETURN (khách, chi ngay) / DECLARED_FORFEIT (vườn, chờ đối soát): hai dòng của sổ bảo đảm khai giá.
 * OVERPAY_RETURN (khách hoặc vườn, chi ngay): trả lại tiền chuyển dư (overpay.ts).
 * UNMATCHED_REFUND (chi ngay): admin hoàn một khoản tiền chưa khớp (transactions PENDING) — có thể không gắn
 * đơn, không gắn người nhận (admin nhập tài khoản đích); tiền này chưa từng vào sổ nên không có bút toán.
 * Tên ràng buộc cố định để DB synchronize và DB chạy SQL tay giống nhau.
 */
@Entity({ name: 'disbursements' })
@Check(
  'CHK_disbursements_type',
  `"type" IN ('PAYOUT','REFUND','SECURITY_RETURN','COMPENSATION','DECLARED_RETURN','DECLARED_FORFEIT','OVERPAY_RETURN','UNMATCHED_REFUND')`,
)
// Đúng một trong hai có giá trị: lệnh chi không người nhận hoặc hai người nhận đều là lỗi.
// Riêng UNMATCHED_REFUND: 0 hoặc 1 người nhận (người lạ / người nhà chuyển hộ) nhưng BẮT BUỘC có tài khoản đích.
@Check(
  'CHK_disbursements_recipient',
  `("type" <> 'UNMATCHED_REFUND' AND ("customer_id" IS NULL) <> ("provider_id" IS NULL)) OR ("type" = 'UNMATCHED_REFUND' AND ("customer_id" IS NULL OR "provider_id" IS NULL) AND "bank_account" IS NOT NULL)`,
)
@Check('CHK_disbursements_status', `"status" IN ('PENDING','PAID','CANCELLED')`)
@Check(
  'CHK_disbursements_hold_reason',
  `"hold_reason" IS NULL OR "hold_reason" IN ('PICKUP_FEE_COMPLAINT')`,
)
@Check(
  'CHK_disbursements_paid_source',
  `"paid_source" IS NULL OR "paid_source" IN ('ADMIN','BANK')`,
)
@Check('CHK_disbursements_amount', `"amount" > 0`)
// Mỗi đơn chỉ được trả vườn đúng 1 lần (bấm 2 lần / cron chạy chồng → DB chặn).
@Index('UQ_disbursements_order_payout', ['serviceOrderId'], {
  unique: true,
  where: `"type" = 'PAYOUT'`,
})
// Danh sách admin: lọc PENDING, xếp theo ngày được chi.
@Index('IDX_disbursements_status_eligible', ['status', 'eligibleAt'])
export class Disbursement extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // Null chỉ với UNMATCHED_REFUND của tiền không khớp đơn nào.
  @Column({ type: 'uuid', name: 'service_order_id', nullable: true })
  serviceOrderId!: string | null;

  @ManyToOne(() => ServiceOrder, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'service_order_id' })
  serviceOrder!: ServiceOrder | null;

  // UNMATCHED_REFUND: hoàn khoản tiền vào nào. UNIQUE → một khoản chỉ hoàn được một lần.
  @Index('UQ_disbursements_source_transaction', { unique: true })
  @Column({ type: 'uuid', name: 'source_transaction_id', nullable: true })
  sourceTransactionId!: string | null;

  @ManyToOne(() => PaymentTransaction, {
    onDelete: 'RESTRICT',
    nullable: true,
  })
  @JoinColumn({ name: 'source_transaction_id' })
  sourceTransaction!: PaymentTransaction | null;

  @Column({ type: 'uuid', name: 'provider_id', nullable: true })
  providerId!: string | null;

  @ManyToOne(() => ProviderProfile, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'provider_id' })
  provider!: ProviderProfile | null;

  @Column({ type: 'uuid', name: 'customer_id', nullable: true })
  customerId!: string | null;

  @ManyToOne(() => CustomerProfile, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'customer_id' })
  customer!: CustomerProfile | null;

  @Column({ type: 'varchar', length: 20 })
  type!:
    | 'PAYOUT'
    | 'REFUND'
    | 'SECURITY_RETURN'
    | 'COMPENSATION'
    | 'DECLARED_RETURN'
    | 'DECLARED_FORFEIT'
    | 'OVERPAY_RETURN'
    | 'UNMATCHED_REFUND';

  @Column({ type: 'bigint' })
  amount!: string;

  @Column({ type: 'timestamptz', name: 'eligible_at' })
  eligibleAt!: Date;

  // Bản chụp tài khoản nhận tiền lúc tạo lệnh chi — người nhận đổi hồ sơ sau đó không làm lệch lệnh chi.
  @Column({ type: 'varchar', length: 100, name: 'bank_name', nullable: true })
  bankName!: string | null;

  @Column({ type: 'varchar', length: 50, name: 'bank_account', nullable: true })
  bankAccount!: string | null;

  @Column({ type: 'varchar', length: 100, name: 'bank_holder', nullable: true })
  bankHolder!: string | null;

  @Column({ type: 'varchar', length: 6, name: 'bank_bin', nullable: true })
  bankBin!: string | null;

  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  // CANCELLED: Admin phán khiếu nại phí lấy cây là đúng → lệnh trả vườn bị huỷ, tiền chuyển sang lệnh REFUND của khách.
  status!: 'PENDING' | 'PAID' | 'CANCELLED';

  // Đang bị giữ, chưa được chuyển dù đã tới hạn: PICKUP_FEE_COMPLAINT = khách khiếu nại phí lấy cây, chờ Admin phán.
  @Column({ type: 'varchar', length: 30, name: 'hold_reason', nullable: true })
  holdReason!: 'PICKUP_FEE_COMPLAINT' | null;

  @Column({
    type: 'varchar',
    length: 100,
    name: 'transfer_code',
    nullable: true,
  })
  transferCode!: string | null;

  @Column({ type: 'timestamptz', name: 'paid_at', nullable: true })
  paidAt!: Date | null;

  @Column({ type: 'uuid', name: 'paid_by_account_id', nullable: true })
  paidByAccountId!: string | null;

  @ManyToOne(() => Account, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'paid_by_account_id' })
  paidBy!: Account | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  // Mã riêng của lệnh (GIAINGAN + 8 hex), nằm đầu nội dung chuyển khoản trong QR — webhook tiền ra bóc mã này
  // để biết tiền đi cho lệnh nào. Null với lệnh tạo trước khi có tính năng (SQL 04/12 điền bù lệnh PENDING).
  @Index('UQ_disbursements_payout_code', { unique: true })
  @Column({ type: 'varchar', length: 20, name: 'payout_code', nullable: true })
  payoutCode!: string | null;

  // Ai xác nhận đã chuyển: BANK = webhook SePay tiền ra khớp; ADMIN = bấm tay. Null khi PENDING.
  @Column({ type: 'varchar', length: 10, name: 'paid_source', nullable: true })
  paidSource!: 'ADMIN' | 'BANK' | null;

  // id giao dịch SePay của lần chuyển đã khớp lệnh này. UNIQUE → một giao dịch không gắn được 2 lệnh;
  // lệnh đã có giá trị thì lần chuyển thứ 2 cùng mã là chuyển đúp (OUT_DUPLICATE).
  @Index('UQ_disbursements_bank_txn_id', { unique: true })
  @Column({ type: 'varchar', length: 100, name: 'bank_txn_id', nullable: true })
  bankTxnId!: string | null;

  // Ảnh biên lai admin đính lúc bấm "Đã chuyển" (không bắt buộc) — người nhận xem lại được.
  @Column({ type: 'varchar', length: 500, name: 'receipt_url', nullable: true })
  receiptUrl!: string | null;
}
