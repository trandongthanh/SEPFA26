import { EntityManager } from 'typeorm';
import { pickBank } from '../common/bank-info';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { Disbursement } from './entities/disbursement.entity';
import { extractPayoutCode } from './payout-code';

/**
 * Lệnh chi chưa có bản chụp tài khoản (lúc tạo lệnh người nhận chưa khai) → chụp bù từ hồ sơ HIỆN TẠI
 * của ĐÚNG người nhận. Lệnh của khách không bao giờ lấy tài khoản vườn (và ngược lại): lấy nhầm là tiền
 * hoàn của khách chạy vào tài khoản vườn.
 * Trả mã lỗi khi vẫn thiếu: nút "Đã chuyển" của admin ném 409 theo mã này; nhánh ngân hàng xác nhận thì
 * bỏ qua (tiền đã thật sự đi rồi, raw_payload của webhook giữ bằng chứng).
 */
export async function snapshotBankIfMissing(
  manager: EntityManager,
  disbursement: Disbursement,
): Promise<
  'DISBURSEMENT_BANK_INFO_MISSING' | 'PROVIDER_BANK_INFO_MISSING' | null
> {
  if (pickBank(disbursement)) return null;
  if (disbursement.customerId) {
    const customer = await manager.findOne(CustomerProfile, {
      where: { id: disbursement.customerId },
    });
    const bank = customer ? pickBank(customer) : null;
    if (!bank) return 'DISBURSEMENT_BANK_INFO_MISSING';
    Object.assign(disbursement, bank);
    return null;
  }
  if (disbursement.providerId) {
    const provider = await manager.findOne(ProviderProfile, {
      where: { id: disbursement.providerId },
    });
    const bank = provider ? pickBank(provider) : null;
    if (!bank) return 'PROVIDER_BANK_INFO_MISSING';
    Object.assign(disbursement, bank);
    return null;
  }
  // Lệnh không gắn người nhận (UNMATCHED_REFUND, admin nhập TK đích) mà thiếu tài khoản — không đoán hộ.
  return 'DISBURSEMENT_BANK_INFO_MISSING';
}

/**
 * Kết quả khớp một giao dịch tiền RA với lệnh chi:
 * - PAID: lệnh PENDING, đúng số tiền → vừa đánh dấu đã chuyển (paid_source BANK) — nơi gọi báo người nhận.
 * - ATTACHED: admin đã bấm tay trước, đúng số tiền → chỉ gắn thêm giao dịch ngân hàng làm bằng chứng.
 * - REPLAY: lệnh đã gắn chính giao dịch này (SePay gửi lại) → không làm gì.
 * - OUT_*: không khớp → lệnh không đổi, nơi gọi lưu dòng transactions OUT kèm lý do.
 */
export type BankPayoutOutcome =
  | 'PAID'
  | 'ATTACHED'
  | 'REPLAY'
  | 'OUT_NO_CODE'
  | 'OUT_CODE_NOT_FOUND'
  | 'OUT_AMOUNT_MISMATCH'
  | 'OUT_DUPLICATE';

export interface BankPayoutInput {
  content: string;
  amount: bigint;
  sepayTxnId: string;
  referenceCode: string | null | undefined;
  now: Date;
}

export interface BankPayoutResult {
  outcome: BankPayoutOutcome;
  disbursement: Disbursement | null;
  // Tiền ra trước `eligible_at` (admin chuyển sớm) — vẫn PAID vì tiền đã đi; nơi gọi ghi cảnh báo.
  early: boolean;
  // Tiền ra khi lệnh đang bị giữ vì khiếu nại, hoặc đã huỷ — vẫn PAID vì tiền đã đi; nơi gọi báo Admin xử tay.
  held: boolean;
}

/**
 * Khớp một giao dịch tiền RA (webhook SePay transferType 'out') với lệnh chi theo mã GIAINGAN… trong nội dung.
 * Gọi BÊN TRONG transaction của webhook. Khoá dòng lệnh chi bằng đúng khoá của nút "Đã chuyển"
 * (pessimistic_write, không kèm relations — Postgres không cho FOR UPDATE với LEFT JOIN nullable) nên
 * admin bấm tay cùng lúc thì một trong hai thấy lệnh đã PAID.
 * KHÔNG ghi escrow_ledger: bút toán đã ghi lúc chia tiền tạo lệnh; ở đây chỉ đổi trạng thái lệnh.
 * Thứ tự kiểm cố ý: chuyển đúp đứng trước lệch tiền (lệnh đã chốt một giao dịch thì mọi giao dịch khác
 * cùng mã đều là đúp); lệch tiền đứng trước "PAID tay" (admin bấm tay nhưng chuyển sai số thì không gắn khống).
 */
export async function applyBankPayout(
  manager: EntityManager,
  input: BankPayoutInput,
): Promise<BankPayoutResult> {
  const none = (outcome: BankPayoutOutcome): BankPayoutResult => ({
    outcome,
    disbursement: null,
    early: false,
    held: false,
  });

  const payoutCode = extractPayoutCode(input.content);
  if (!payoutCode) return none('OUT_NO_CODE');

  const disbursement = await manager.findOne(Disbursement, {
    where: { payoutCode },
    lock: { mode: 'pessimistic_write' },
  });
  if (!disbursement) return none('OUT_CODE_NOT_FOUND');

  const result = (outcome: BankPayoutOutcome, early = false, held = false) => ({
    outcome,
    disbursement,
    early,
    held,
  });

  if (disbursement.bankTxnId === input.sepayTxnId) return result('REPLAY');
  if (disbursement.bankTxnId !== null) return result('OUT_DUPLICATE');
  if (BigInt(disbursement.amount) !== input.amount) {
    return result('OUT_AMOUNT_MISMATCH');
  }

  if (disbursement.status === 'PAID') {
    // Admin đã bấm tay (mã GD admin gõ giữ nguyên) — chỉ gắn bằng chứng ngân hàng, không báo lại người nhận.
    disbursement.bankTxnId = input.sepayTxnId;
    await manager.save(disbursement);
    return result('ATTACHED');
  }

  const early = disbursement.eligibleAt.getTime() > input.now.getTime();
  const held = !!disbursement.holdReason || disbursement.status === 'CANCELLED';
  // Chụp bù tài khoản nếu lệnh chưa có bản chụp; thiếu cũng không chặn (tiền đã ra khỏi tài khoản thật).
  await snapshotBankIfMissing(manager, disbursement);
  // Cột transfer_code varchar(100): mã FT thật ~16 ký tự; cắt phòng chuỗi lạ (quá dài → lỗi 22001 → 500
  // → SePay gửi lại mãi, lệnh không bao giờ PAID).
  const reference = input.referenceCode?.trim().slice(0, 100);
  disbursement.status = 'PAID';
  disbursement.paidSource = 'BANK';
  disbursement.paidAt = input.now;
  disbursement.paidByAccountId = null;
  disbursement.transferCode = reference || `SEPAY-${input.sepayTxnId}`;
  disbursement.bankTxnId = input.sepayTxnId;
  await manager.save(disbursement);
  return result('PAID', early, held);
}
