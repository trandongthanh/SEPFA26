import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  BANK_ACCOUNT_PATTERN,
  BANK_BIN_PATTERN,
  buildVietQrUrl,
  pickBank,
  type BankInfo,
} from '../common/bank-info';
import { isKnownBankBin } from '../common/banks';
import { formatVnd } from '../notifications/notification.constants';
import { NotificationsService } from '../notifications/notifications.service';
import { MarkDisbursementPaidDto } from './dto/mark-disbursement-paid.dto';
import { QueryDisbursementDto } from './dto/query-disbursement.dto';
import { snapshotBankIfMissing } from './bank-payout';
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

/**
 * Nội dung chuyển khoản CŨ: "<mã đơn> <NHÃN>"; lệnh không gắn đơn thì "LANCARE <NHÃN>".
 * Chỉ còn dùng cho lệnh tạo trước khi có `payout_code` (không tự khớp được, admin bấm tay).
 */
export function disbursementAddInfo(
  type: Disbursement['type'],
  orderCode: string | null,
): string {
  return `${orderCode ?? 'LANCARE'} ${DISBURSEMENT_QR_LABELS[type]}`;
}

/**
 * Nội dung chuyển khoản admin dùng (in vào QR, trả cho FE để chép khi phải gõ tay):
 * có mã lệnh → "<payoutCode> <NHÃN>" (mã ĐẦU chuỗi: ngân hàng có cắt đuôi vẫn khớp được webhook tiền ra);
 * lệnh cũ chưa có mã → nội dung cũ.
 */
export function disbursementTransferContent(
  type: Disbursement['type'],
  payoutCode: string | null,
  orderCode: string | null,
): string {
  return payoutCode
    ? `${payoutCode} ${DISBURSEMENT_QR_LABELS[type]}`
    : disbursementAddInfo(type, orderCode);
}

/**
 * URL ảnh VietQR cho admin quét — chỉ khi lệnh PENDING và ĐÃ tới hạn chi (isEligible).
 * Vẽ đúng tài khoản `bank` mà view trả, với BIN của CHÍNH tài khoản đó:
 * - bank là bản chụp của lệnh → chỉ dùng BIN trong bản chụp; bản chụp thiếu BIN → null
 *   (không mượn BIN hồ sơ: người nhận đổi ngân hàng mà giữ số TK theo SĐT thì ghép nhầm ngân hàng).
 * - lệnh chưa có bản chụp → bank lấy từ hồ sơ người nhận, kèm BIN của hồ sơ đó.
 * Dữ liệu cũ trong DB không chuẩn (BIN không phải 6 số / không thuộc danh sách GET /banks, số TK
 * có ký tự ngoài chữ-số) → null, admin chuyển tay theo thông tin chữ.
 */
export function disbursementQrUrl(input: {
  status: Disbursement['status'];
  isEligible: boolean;
  type: Disbursement['type'];
  amount: string;
  orderCode: string | null;
  payoutCode: string | null;
  bank: BankInfo | null;
}): string | null {
  const { bank } = input;
  if (input.status !== 'PENDING' || !input.isEligible || !bank) return null;
  const bin = bank.bankBin;
  if (
    !bin ||
    !BANK_BIN_PATTERN.test(bin) ||
    !isKnownBankBin(bin) ||
    !BANK_ACCOUNT_PATTERN.test(bank.bankAccount)
  ) {
    return null;
  }
  return buildVietQrUrl({
    bin,
    account: bank.bankAccount,
    amount: input.amount,
    addInfo: disbursementTransferContent(
      input.type,
      input.payoutCode,
      input.orderCode,
    ),
    accountName: bank.bankHolder,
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
      // Admin đã phán khiếu nại là đúng: tiền này đã chuyển sang lệnh hoàn khách.
      if (disbursement.status === 'CANCELLED') {
        throw new ConflictException('DISBURSEMENT_CANCELLED');
      }
      // Khách đang khiếu nại phí lấy cây → chờ phán xong mới được chuyển.
      if (disbursement.holdReason) {
        throw new ConflictException('DISBURSEMENT_ON_HOLD');
      }
      const now = new Date();
      // Chưa tới ngày được chi (lệnh của vườn chờ đối soát, env DISBURSE_HOLD_MINUTES) thì chưa được bấm.
      if (disbursement.eligibleAt.getTime() > now.getTime()) {
        throw new ConflictException('DISBURSEMENT_NOT_ELIGIBLE');
      }

      // Lúc tạo lệnh người nhận chưa khai ngân hàng → chụp bù từ hồ sơ hiện tại của ĐÚNG người nhận
      // (bank-payout.ts). Vẫn thiếu thì không cho bấm — mã lỗi theo người nhận.
      const missing = await snapshotBankIfMissing(manager, disbursement);
      if (missing) {
        throw new ConflictException(missing);
      }

      disbursement.status = 'PAID';
      disbursement.paidSource = 'ADMIN';
      disbursement.paidAt = now;
      disbursement.paidByAccountId = adminAccountId;
      disbursement.transferCode = dto.transferCode;
      // Ghi chú toàn khoảng trắng (sau trim còn rỗng) coi như không ghi.
      disbursement.note = dto.note || null;
      // Ảnh biên lai không bắt buộc; mã giao dịch vẫn là bằng chứng chính.
      disbursement.receiptUrl = dto.receiptUrl || null;
      await manager.save(disbursement);
    });

    return this.notifyPaid(disbursementId);
  }

  /**
   * Báo người nhận lệnh vừa chuyển và trả lệnh theo hình dạng danh sách. Gọi SAU commit — từ nút
   * "Đã chuyển" của admin hoặc từ webhook SePay tiền ra (paid_source = BANK). Lệnh không gắn khách / vườn
   * (UNMATCHED_REFUND admin nhập TK đích) thì không có ai để báo.
   */
  async notifyPaid(disbursementId: string) {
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
      const who = saved.paidSource === 'BANK' ? 'Nền tảng' : 'Quản trị viên';
      const body = orderCode
        ? `${who} đã chuyển khoản ${formatVnd(saved.amount)}đ cho đơn ${orderCode} (mã GD: ${saved.transferCode}).`
        : `${who} đã chuyển khoản ${formatVnd(saved.amount)}đ (mã GD: ${saved.transferCode}).`;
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
    // Hồ sơ hiện tại của người nhận — gợi ý tài khoản khi lệnh chi PENDING chưa có bản chụp. Lệnh đã PAID
    // chỉ hiện bản chụp (ngân hàng xác nhận được cả lệnh thiếu TK): lấy hồ sơ sửa về sau là sai chứng từ.
    const profile = toCustomer ? row.customer : row.provider;
    const bank =
      pickBank(row) ??
      (row.status === 'PENDING' && profile ? pickBank(profile) : null);
    const orderCode = row.serviceOrder?.orderCode ?? null;
    // Lệnh đang bị giữ thì chưa chi được dù đã tới hạn → ẩn luôn QR.
    const isEligible =
      row.eligibleAt.getTime() <= now.getTime() && !row.holdReason;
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
      // Mã riêng của lệnh (đầu nội dung CK) — null với lệnh cũ (chỉ xác nhận tay được).
      payoutCode: row.payoutCode,
      // Nội dung chuyển khoản đúng như trong QR — admin phải chuyển tay thì chép đúng chuỗi này.
      transferContent: disbursementTransferContent(
        row.type,
        row.payoutCode,
        orderCode,
      ),
      eligibleAt: row.eligibleAt,
      isEligible,
      status: row.status,
      // PICKUP_FEE_COMPLAINT = đang giữ vì khách khiếu nại; null = không giữ.
      holdReason: row.holdReason ?? null,
      bank,
      // Ảnh VietQR để admin quét chuyển khoản (đúng tài khoản `bank` ở trên);
      // PAID / chưa tới hạn / thiếu BIN / dữ liệu không chuẩn → null.
      qrImageUrl: disbursementQrUrl({
        status: row.status,
        isEligible,
        type: row.type,
        amount: row.amount,
        orderCode,
        payoutCode: row.payoutCode,
        bank,
      }),
      // BANK = ngân hàng xác nhận qua webhook tiền ra; ADMIN = bấm tay; null khi chưa chuyển.
      paidSource: row.paidSource,
      transferCode: row.transferCode,
      paidAt: row.paidAt,
      note: row.note,
      receiptUrl: row.receiptUrl,
    };
  }
}
