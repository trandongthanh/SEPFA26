import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  PICKUP_FEE_COMPLAINT_STATUSES,
  type PickupFeeComplaintStatus,
} from '../entities/pickup-fee-complaint.entity';

/** Query GET /admin/pickup-fee-complaints — limit trần 50 chống kéo cả bảng. */
export class QueryPickupFeeComplaintDto {
  @ApiPropertyOptional({
    enum: PICKUP_FEE_COMPLAINT_STATUSES,
    example: 'OPEN',
  })
  @IsOptional()
  @IsIn(PICKUP_FEE_COMPLAINT_STATUSES)
  status?: PickupFeeComplaintStatus;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;
}
