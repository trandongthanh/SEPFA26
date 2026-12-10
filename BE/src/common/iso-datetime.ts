/**
 * Ngày giờ ISO 8601 BẮT BUỘC có múi giờ (Z hoặc ±hh:mm) — tránh lệch giờ do múi giờ của server.
 * Nhóm bắt: 1 năm, 2 tháng, 3 ngày, 4 giờ, 5 phút, 6 giây (tuỳ chọn), 7 phần lẻ giây, 8 múi giờ.
 */
export const ISO_WITH_TZ =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Đọc chuỗi ngày giờ có múi giờ thành Date; sai hình dạng hoặc không phải ngày giờ có thật → null.
 * JS không báo lỗi với ngày tràn: `2026-02-31` thành 03/03, `T24:00` thành 00:00 hôm sau; còn tháng 13,
 * giờ 25, giây 60 thì ra NaN. Cả hai loại đều bị chặn bằng cách đổi Date về giờ địa phương của chính
 * múi giờ trong chuỗi rồi so từng thành phần với các con số khách gửi.
 */
export function parseIsoWithTz(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = ISO_WITH_TZ.exec(value);
  if (!match) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const [, year, month, day, hour, minute, second, , zone] = match;
  const offsetMinutes =
    zone === 'Z'
      ? 0
      : (zone.startsWith('-') ? -1 : 1) *
        (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  const local = new Date(date.getTime() + offsetMinutes * 60_000);
  const sameParts =
    local.getUTCFullYear() === Number(year) &&
    local.getUTCMonth() + 1 === Number(month) &&
    local.getUTCDate() === Number(day) &&
    local.getUTCHours() === Number(hour) &&
    local.getUTCMinutes() === Number(minute) &&
    (second === undefined || local.getUTCSeconds() === Number(second));
  return sameParts ? date : null;
}
