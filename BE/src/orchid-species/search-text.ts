/**
 * Chuẩn hoá chữ để tìm loại lan không phân biệt dấu, hoa/thường:
 * "Phi Điệp  tím" → "phi diep tim". NFD tách dấu ra khỏi chữ rồi bỏ, nhưng "đ" là chữ riêng
 * (không tách được) nên phải thay tay thành "d". Dùng chung cho câu tìm của khách và để sinh
 * cột search_text trong file SQL (sql/2026-12-07-orchid-species.sql) — hai bên phải cùng một cách.
 */
export function toSearchText(
  ...parts: Array<string | null | undefined>
): string {
  return parts
    .filter((part): part is string => typeof part === 'string')
    .join(' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Thoát ký tự đặc biệt của LIKE (\ % _) để khách gõ "%" không thành "khớp mọi thứ". */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
