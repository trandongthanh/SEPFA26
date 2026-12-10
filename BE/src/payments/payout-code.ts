import { randomBytes } from 'crypto';
import { EntityManager } from 'typeorm';
import { Disbursement } from './entities/disbursement.entity';

/**
 * Mã riêng của lệnh chi: GIAINGAN + 8 hex hoa (vd GIAINGAN5E6F7A8B). Đặt ĐẦU nội dung chuyển khoản trong
 * VietQR; webhook SePay tiền ra bóc mã này để biết tiền vừa ra cho lệnh nào (bank-payout.ts).
 * Không lẫn với mã tiền VÀO (LANCARE…, BAODAM…, ADDON…): G, I, N không phải hex nên không regex nào bắt nhầm.
 * Thử thật MB 04/12: nội dung "GIAINGANTEST0001 TIEN CONG" về webhook thành
 * "GIAINGANTEST0001 TIEN CONG - Ma giao dich/ Trace 577093" — giữ nguyên đầu chuỗi, thêm đuôi.
 */
export const PAYOUT_CODE_PREFIX = 'GIAINGAN';

// 4 byte = 8 hex ≈ 4,3 tỷ mã; vẫn kiểm trùng trước khi dùng (newPayoutCode) + UNIQUE ở DB.
export function generatePayoutCode(): string {
  return PAYOUT_CODE_PREFIX + randomBytes(4).toString('hex').toUpperCase();
}

// Tìm mã trong nội dung CK thật (ngân hàng thêm đuôi, có thể viết thường) → luôn trả chữ hoa để tra DB.
// Nội dung có từ 2 mã KHÁC nhau (admin gõ tay gộp nhầm) → null: không đoán lệnh nào, tránh PAID nhầm người.
export function extractPayoutCode(content: string): string | null {
  const found: string[] = content.match(/GIAINGAN[0-9A-F]{8}/gi) ?? [];
  const codes = new Set<string>(found.map((code) => code.toUpperCase()));
  return codes.size === 1 ? [...codes][0] : null;
}

/**
 * Mã chưa lệnh nào dùng — gọi trong transaction tạo lệnh chi. Đụng UNIQUE giữa transaction chia tiền
 * sẽ huỷ cả việc hoàn tất đơn, nên kiểm trước (trùng thật gần như không xảy ra).
 */
export async function newPayoutCode(manager: EntityManager): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generatePayoutCode();
    const taken = await manager.exists(Disbursement, {
      where: { payoutCode: code },
    });
    if (!taken) return code;
  }
  throw new Error('Không sinh được mã lệnh chi không trùng sau 5 lần');
}
