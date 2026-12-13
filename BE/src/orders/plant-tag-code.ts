import { randomInt as cryptoRandomInt } from 'node:crypto';

// Thẻ chậu (giám sát cây, chốt 13/12): mỗi cây trong đơn có 1 mã ngắn, khách ghi lên que cắm chậu trước khi giao.
// Ảnh báo cáo kỳ phải thấy thẻ → khách đối chiếu được "đúng cây của mình". Mã chỉ cần không trùng TRONG 1 đơn.
// Bỏ 0/O/1/I/L cho khỏi đọc nhầm khi viết tay: 31 ký tự × 4 vị trí = 923.521 mã.
export const TAG_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const TAG_CODE_PREFIX = 'LC-';
const TAG_CODE_LENGTH = 4;

/** Sinh n mã `LC-XXXX` không trùng nhau (trùng thì sinh lại), giữ thứ tự sinh. */
export function generateTagCodes(
  n: number,
  randomInt: (max: number) => number = (max) => cryptoRandomInt(max),
): string[] {
  const codes = new Set<string>();
  while (codes.size < n) {
    let code = TAG_CODE_PREFIX;
    for (let i = 0; i < TAG_CODE_LENGTH; i++) {
      code += TAG_CODE_ALPHABET[randomInt(TAG_CODE_ALPHABET.length)];
    }
    codes.add(code);
  }
  return [...codes];
}
