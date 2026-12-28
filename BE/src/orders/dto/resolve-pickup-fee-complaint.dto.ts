import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { toTrimmed } from '../../common/transforms';

export const PICKUP_FEE_COMPLAINT_DECISIONS = ['UPHELD', 'REJECTED'] as const;
export type PickupFeeComplaintDecision =
  (typeof PICKUP_FEE_COMPLAINT_DECISIONS)[number];

/** Body POST /admin/pickup-fee-complaints/:id/resolve. */
export class ResolvePickupFeeComplaintDto {
  @ApiProperty({
    enum: PICKUP_FEE_COMPLAINT_DECISIONS,
    example: 'UPHELD',
    description:
      'UPHELD = khách đúng, phí lấy cây trả khách, vườn tính 1 lần bỏ đơn; REJECTED = vườn đúng, vườn giữ phí lấy cây.',
  })
  @IsIn(PICKUP_FEE_COMPLAINT_DECISIONS)
  decision!: PickupFeeComplaintDecision;

  @ApiProperty({
    example: 'Ảnh rễ thối không khớp chậu và lá của cây khách đăng',
    description: 'Lý do phán — khách và vườn đều đọc được.',
  })
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  note!: string;
}
