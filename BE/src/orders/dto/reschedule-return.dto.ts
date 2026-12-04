import { ApiProperty } from '@nestjs/swagger';
import { ValidateBy } from 'class-validator';
import { parseIsoWithTz } from '../../common/iso-datetime';

/**
 * Body POST /orders/:orderId/return/reschedule — khách chọn giờ giao lại sau khi vườn báo vắng (chỉ 1 lần).
 * Khoảng hợp lệ [lúc chọn + 3 giờ, lúc báo vắng + 48 giờ] do service kiểm (REDELIVERY_TOO_SOON / REDELIVERY_TOO_LATE).
 */
export class RescheduleReturnDto {
  // ISO 8601 BẮT BUỘC có múi giờ (giống scheduledPickupAt) để không lệch giờ trên prod.
  @ApiProperty({ example: '2026-12-02T19:00:00+07:00' })
  @ValidateBy({
    name: 'isIsoDateTimeWithTz',
    validator: {
      validate: (value: unknown) => parseIsoWithTz(value) !== null,
      defaultMessage: () =>
        'redeliveryAt phải là ISO 8601 kèm múi giờ và là ngày giờ có thật (vd 2026-12-02T19:00:00+07:00)',
    },
  })
  redeliveryAt!: string;
}
