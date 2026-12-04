import type { ServiceOrder } from './entities/service-order.entity';

/**
 * Mốc giờ của chặng trả cây khi khách lấy cây về sớm / khách vắng lúc trả / Admin chốt "khách bỏ cây" — toán thuần
 * (không chạm DB) để unit-test đủ mọi mốc biên. Tiền (số ngày đã dùng, phần hoàn) nằm ở early-return.ts.
 * Ví dụ: vườn báo khách vắng 18:00 01/12 → khách chọn giờ giao lại trong [lúc chọn + 3 giờ, 18:00 03/12];
 * chọn 19:00 02/12 → hạn trả 19:30 02/12 (quá thì bộ quét ghi trễ); vườn báo vắng lần 2 được từ 19:00 trở đi.
 */
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

// Khách bấm lấy sớm → vườn có 24 giờ để chốt biên bản trả.
export const EARLY_RETURN_DUE_MS = 24 * HOUR_MS;
// Bộ quét nhắc vườn khi còn 6 giờ tới hạn trả.
export const RETURN_REMIND_BEFORE_MS = 6 * HOUR_MS;
// Khách có 48 giờ kể từ lần báo vắng để chọn giờ giao lại; giờ chọn cũng không được muộn hơn mốc này.
export const RESCHEDULE_WINDOW_MS = 48 * HOUR_MS;
// Giờ giao lại phải cách lúc chọn ít nhất 3 giờ (vườn kịp sắp xếp).
export const REDELIVERY_MIN_LEAD_MS = 3 * HOUR_MS;
// Sai số cho giờ chọn sớm hơn "lúc chọn + 3 giờ": FE gửi đúng redeliveryEarliest lấy từ GET vài giây/phút trước
// → giờ chọn ≥ earliest − 5 phút vẫn nhận (vườn vẫn có ít nhất 2 giờ 55 phút sắp xếp).
export const REDELIVERY_LEAD_TOLERANCE_MS = 5 * MINUTE_MS;
// Ân hạn sau giờ giao lại: hạn trả = giờ chọn + 30 phút (quá thì ghi trễ). Báo vắng lần 2 không bị mốc này chặn.
export const REDELIVERY_GRACE_MS = 30 * MINUTE_MS;
// Đơn bỏ cây: vườn giữ cây cho khách tới lấy 14 ngày kể từ lúc Admin chốt.
export const PLANT_HOLD_MS = 14 * 24 * HOUR_MS;
// Báo khách vắng: phải có ít nhất 1 ảnh chụp cách địa chỉ lấy cây không quá 500 m.
export const ABSENCE_MAX_DISTANCE_M = 500;
// Tối đa 2 lần vắng trong một đợt trả; lần 2 là đủ điều kiện để Admin xét bỏ cây.
export const MAX_CUSTOMER_ABSENCES = 2;

export type AbandonFacts = Pick<
  ServiceOrder,
  'customerAbsentCount' | 'absentReportedAt' | 'redeliveryAt'
>;

/**
 * Khoá cứng của Admin "khách bỏ cây": vắng đủ 2 lần, HOẶC vắng 1 lần mà khách chưa chọn giờ giao lại và đã quá
 * đúng 48 giờ kể từ lúc báo vắng (đúng mốc 48 giờ khách vẫn còn được chọn → chưa cho bỏ cây).
 * Không xét trạng thái đơn / đã bỏ cây chưa — service kiểm riêng.
 */
export function canAbandon(order: AbandonFacts, now: Date): boolean {
  if (order.customerAbsentCount >= MAX_CUSTOMER_ABSENCES) {
    return true;
  }
  return (
    order.customerAbsentCount === 1 &&
    order.redeliveryAt === null &&
    order.absentReportedAt !== null &&
    now.getTime() > order.absentReportedAt.getTime() + RESCHEDULE_WINDOW_MS
  );
}

/**
 * Khoảng giờ giao lại khách được chọn (hai đầu đều tính): sớm nhất lúc chọn + 3 giờ, muộn nhất lúc báo vắng + 48 giờ.
 * earliest > latest nghĩa là đã quá muộn để chọn (service trả REDELIVERY_TOO_LATE / RESCHEDULE_WINDOW_CLOSED).
 */
export function redeliveryWindow(
  absentReportedAt: Date,
  now: Date,
): { earliest: Date; latest: Date } {
  return {
    earliest: new Date(now.getTime() + REDELIVERY_MIN_LEAD_MS),
    latest: new Date(absentReportedAt.getTime() + RESCHEDULE_WINDOW_MS),
  };
}

/**
 * Mốc muộn nhất khách còn bấm chọn giờ giao lại được = báo vắng + 45 giờ (48 giờ − 3 giờ báo trước).
 * Ví dụ báo vắng 18:00 01/12 → chọn trước 15:00 03/12. Dùng trong câu thông báo CUSTOMER_ABSENT gửi khách.
 */
export function rescheduleChooseBy(absentReportedAt: Date): Date {
  return new Date(
    absentReportedAt.getTime() + RESCHEDULE_WINDOW_MS - REDELIVERY_MIN_LEAD_MS,
  );
}

/** Giờ Việt Nam dạng "HH:mm dd/MM" (vd "15:00 03/12") — cho câu thông báo, không phụ thuộc múi giờ máy chủ. */
export function formatVnHourDay(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${get('hour')}:${get('minute')} ${get('day')}/${get('month')}`;
}

/**
 * Vườn được báo vắng lần 2 từ đúng giờ giao lại khách chọn trở đi (không có mốc trên — tới trễ sau hạn trả
 * giờ chọn + 30 phút vẫn báo được, phần trễ do bộ quét ghi riêng). Trước giờ chọn → chưa được báo.
 */
export function canReportSecondAbsence(redeliveryAt: Date, now: Date): boolean {
  return now.getTime() >= redeliveryAt.getTime();
}

/**
 * Có ít nhất 1 ảnh chụp cách địa chỉ lấy cây không quá `maxM` mét. Ảnh không có GPS (null) không tính.
 * Khoảng cách lấy từ distanceToPickupMeters (cancel-rules.ts) cho từng ảnh.
 */
export function hasPhotoWithin(
  photoDistances: readonly (number | null)[],
  maxM: number,
): boolean {
  return photoDistances.some((d) => d !== null && d <= maxM);
}
