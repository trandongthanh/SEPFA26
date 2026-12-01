import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { buildVietQrUrl, pickBank, type BankInfo } from '../common/bank-info';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { formatVnd } from '../notifications/notification.constants';
import { NotificationsService } from '../notifications/notifications.service';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { MarkDisbursementPaidDto } from './dto/mark-disbursement-paid.dto';
import { QueryDisbursementDto } from './dto/query-disbursement.dto';
import { Disbursement } from './entities/disbursement.entity';

// Nhãn nội dung chuyển khoản theo loại lệnh chi — không dấu, viết hoa (app ngân hàng hay cắt dấu).
export const DISBURSEMENT_QR_LABELS: Record<Disbursement['type'], string> = {
  REFUND: 'HOAN TIEN',
  UNMATCHED_REFUND: 'HOAN TIEN',
  OVERPAY_RETURN: 'TRA TIEN DU',
  COMPENSATION: 'DEN BU',
  PAYOUT: 'TIEN CONG',
  SECURITY_RETURN: 'TRA BAO DAM',
  DECLARED_RETURN: 'TRA BAO DAM KHAI GIA',
  DECLARED_FORFEIT: 'BAO DAM KHAI GIA',
};

/** Nội dung chuyển khoản: "<mã đơn> <NHÃN>"; lệnh không gắn đơn thì "LANCARE <NHÃN>". */
export function disbursementAddInfo(
  type: Disbursement['type'],
  orderCode: string | null,
): string {
  return `${orderCode ?? 'LANCARE'} ${DISBURSEMENT_QR_LABELS[type]}`;
}

/**
 * BIN dùng để vẽ QR cho tài khoản `bank` mà view đang trả.
 * - bank có BIN → dùng luôn.
 * - bank là BẢN CHỤP của lệnh mà thiếu BIN → mượn BIN hồ sơ CHỈ KHI hồ sơ cùng số tài khoản
 *   (người nhận đã đổi sang ngân hàng khác thì BIN mới ghép với số tài khoản cũ là chuyển nhầm).
 * - bank lấy từ hồ sơ mà thiếu BIN, hoặc không mượn được → null (không vẽ QR).
 */
export function resolveQrBin(
  bank: BankInfo | null,
  fromSnapshot: boolean,
  profile: { bankAccount: string | null; bankBin: string | null } | null,
): string | null {
  if (!bank) return null;
  if (bank.bankBin) return bank.bankBin;
  if (
    fromSnapshot &&
    profile?.bankBin &&
    profile.bankAccount === bank.bankAccount
  ) {
    return profile.bankBin;
  }
  return null;
}

/** URL ảnh VietQR cho admin quét — chỉ lệnh PENDING; PAID hoặc không xác định được BIN → null. */
export function disbursementQrUrl(input: {
  status: Disbursement['status'];
  type: Disbursement['type'];
  amount: string;
  orderCode: string | null;
  bank: BankInfo | null;
  fromSnapshot: boolean;
  profile: { bankAccount: string | null; bankBin: string | null } | null;
}): string | null {
  if (input.status !== 'PENDING' || !input.bank) return null;
  const bin = resolveQrBin(input.bank, input.fromSnapshot, input.profile);
  if (!bin) return null;
  return buildVietQrUrl({
    bin,
    account: input.bank.bankAccount,
    amount: input.amount,
    addInfo: disbursementAddInfo(input.type, input.orderCode),
    accountName: input.bank.bankHolder,
  });
}

/**
 * Lệnh chi cho admin: xem danh sách và bấm "Đã chuyển" sau khi chuyển khoản tay.
 * Mỗi lệnh có đúng một người nhận: vườn (PAYOUT...) hoặc khách (REFUND...) — phân biệt bằng
 * `customer_id` có giá trị hay không, KHÔNG suy từ `type`.
 * Không ghi thêm sổ ký quỹ — bút toán đã ghi lúc chia tiền cuối đơn (settle-order.ts).
 */
@Injectable()
export class DisbursementsService {
  constructor(
    @InjectRepository(Disbursement)
    private readonly disbursementRepo: Repository<Disbursement>,
    private readonly dataSource: DataSource,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /** GET /admin/disbursements — lệnh tới hạn sớm nhất lên đầu. */
  async list(query: QueryDisbursementDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const qb = this.disbursementRepo
      .createQueryBuilder('disbursement')
      .leftJoinAndSelect('disbursement.serviceOrder', 'serviceOrder')
      .leftJoinAndSelect('disbursement.provider', 'provider')
      .leftJoinAndSelect('disbursement.customer', 'customer')
      .leftJoinAndSelect('customer.account', 'customerAccount')
      .orderBy('disbursement.eligibleAt', 'ASC')
      .addOrderBy('disbursement.id', 'ASC')
      .skip((page - 1) * limit)
      .take(limit);
    if (query.status) {
      qb.where('disbursement.status = :status', { status: query.status });
    }
    const [rows, total] = await qb.getManyAndCount();
    const now = new Date();
    return {
      data: rows.map((row) => this.toView(row, now)),
      total,
      page,
      limit,
    };
  }

  /**
   * POST /admin/disbursements/:id/mark-paid — khoá dòng lệnh chi: 2 admin bấm cùng lúc
   * thì người sau thấy PAID và nhận 409.
   */
  async markPaid(
    adminAccountId: string,
    disbursementId: string,
    dto: MarkDisbursementPaidDto,
  ) {
    await this.dataSource.transaction(async (manager) => {
      const disbursement = await manager.findOne(Disbursement, {
        where: { id: disbursementId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!disbursement) {
        throw new NotFoundException('DISBURSEMENT_NOT_FOUND');
      }
      if (disbursement.status === 'PAID') {
        throw new ConflictException('DISBURSEMENT_ALREADY_PAID');
      }
      const now = new Date();
      // Chưa tới ngày được chi (lệnh của vườn chờ 3 ngày đối soát) thì chưa được bấm.
      if (disbursement.eligibleAt.getTime() > now.getTime()) {
        throw new ConflictException('DISBURSEMENT_NOT_ELIGIBLE');
      }

      if (!pickBank(disbursement)) {
        // Lúc tạo lệnh người nhận chưa khai ngân hàng → chụp bù từ hồ sơ hiện tại của ĐÚNG người
        // nhận. Lệnh của khách không bao giờ lấy tài khoản vườn (và ngược lại): lấy nhầm là tiền
        // hoàn của khách chạy vào tài khoản vườn.
        if (disbursement.customerId) {
          const customer = await manager.findOne(CustomerProfile, {
            where: { id: disbursement.customerId },
          });
          const bank = customer ? pickBank(customer) : null;
          if (!bank) {
            throw new ConflictException('DISBURSEMENT_BANK_INFO_MISSING');
          }
          Object.assign(disbursement, bank);
        } else if (disbursement.providerId) {
          const provider = await manager.findOne(ProviderProfile, {
            where: { id: disbursement.providerId },
          });
          const bank = provider ? pickBank(provider) : null;
          if (!bank) {
            throw new ConflictException('PROVIDER_BANK_INFO_MISSING');
          }
          Object.assign(disbursement, bank);
        } else {
          // Lệnh không gắn người nhận (UNMATCHED_REFUND, admin nhập TK đích) mà thiếu tài khoản — không đoán hộ.
          // Trước đây nhánh này lấy vườn theo id undefined → có thể chụp nhầm tài khoản người khác.
          throw new ConflictException('DISBURSEMENT_BANK_INFO_MISSING');
        }
      }

      disbursement.status = 'PAID';
      disbursement.paidAt = now;
      disbursement.paidByAccountId = adminAccountId;
      disbursement.transferCode = dto.transferCode;
      // Ghi chú toàn khoảng trắng (sau trim còn rỗng) coi như không ghi.
      disbursement.note = dto.note || null;
      // Ảnh biên lai không bắt buộc; mã giao dịch vẫn là bằng chứng chính.
      disbursement.receiptUrl = dto.receiptUrl || null;
      await manager.save(disbursement);
    });

    const saved = await this.disbursementRepo.findOneOrFail({
      where: { id: disbursementId },
      relations: {
        serviceOrder: true,
        provider: true,
        customer: { account: true },
      },
    });
    const recipientAccountId =
      saved.customer?.accountId ?? saved.provider?.accountId;
    if (recipientAccountId) {
      const orderCode = saved.serviceOrder?.orderCode ?? null;
      const body = orderCode
        ? `Quản trị viên đã chuyển khoản ${formatVnd(saved.amount)}đ cho đơn ${orderCode} (mã GD: ${saved.transferCode}).`
        : `Quản trị viên đã chuyển khoản ${formatVnd(saved.amount)}đ (mã GD: ${saved.transferCode}).`;
      await this.notifications?.sendSafe({
        accountId: recipientAccountId,
        type: 'DISBURSEMENT_PAID',
        title: `Đã giải ngân ${formatVnd(saved.amount)}đ`,
        body,
        refEntity: 'DISBURSEMENT',
        refId: saved.id,
        metadata: {
          disbursementId: saved.id,
          orderId: saved.serviceOrderId,
          orderCode,
          amount: saved.amount,
          transferCode: saved.transferCode,
        },
      });
    }
    return this.toView(saved, new Date());
  }

  // Một hình dạng cho cả danh sách lẫn kết quả mark-paid.
  private toView(row: Disbursement, now: Date) {
    const toCustomer = row.customerId !== null;
    const toProvider = row.providerId !== null;
    // Hồ sơ hiện tại của người nhận — gợi ý tài khoản khi lệnh chi chưa có bản chụp.
    const profile = toCustomer ? row.customer : row.provider;
    const snapshot = pickBank(row);
    const bank = snapshot ?? (profile ? pickBank(profile) : null);
    const orderCode = row.serviceOrder?.orderCode ?? null;
    return {
      id: row.id,
      // Null với UNMATCHED_REFUND của tiền không khớp đơn nào.
      orderId: row.serviceOrderId,
      orderCode,
      // OTHER = không gắn khách/vườn (UNMATCHED_REFUND, admin nhập tài khoản đích).
      recipient: toCustomer
        ? ('CUSTOMER' as const)
        : toProvider
          ? ('PROVIDER' as const)
          : ('OTHER' as const),
      sourceTransactionId: row.sourceTransactionId,
      // Tên người nhận đúng bên: tên vườn hoặc họ tên tài khoản khách.
      recipientName: toCustomer
        ? (row.customer?.account?.fullName ?? null)
        : (row.provider?.displayName ?? null),
      customerId: row.customerId,
      // Giữ 2 field cũ cho màn admin đang chạy; lệnh của khách thì cả hai null.
      providerId: row.providerId,
      providerName: row.provider?.displayName ?? null,
      type: row.type,
      amount: row.amount,
      eligibleAt: row.eligibleAt,
      isEligible: row.eligibleAt.getTime() <= now.getTime(),
      status: row.status,
      bank,
      // Ảnh VietQR để admin quét chuyển khoản (đúng tài khoản `bank` ở trên); PAID/thiếu BIN → null.
      qrImageUrl: disbursementQrUrl({
        status: row.status,
        type: row.type,
        amount: row.amount,
        orderCode,
        bank,
        fromSnapshot: snapshot !== null,
        profile: profile ?? null,
      }),
      transferCode: row.transferCode,
      paidAt: row.paidAt,
      note: row.note,
      receiptUrl: row.receiptUrl,
    };
  }
}
