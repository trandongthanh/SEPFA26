import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Body POST /orders/:id/negotiation/respond — chỉ ACCEPT/REJECT, không có COUNTER.
 * Giá gói đã khoá (chốt 01/12/2026): không có trường giá — gửi `proposedTotal` sẽ bị 400.
 */
export class RespondNegotiationDto {
  @ApiProperty({ enum: ['ACCEPT', 'REJECT'], example: 'ACCEPT' })
  @IsIn(['ACCEPT', 'REJECT'])
  response!: 'ACCEPT' | 'REJECT';

  @ApiPropertyOptional({
    example: 'Cổng sau nhà, hẻm 12 Nguyễn Trãi',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  pickupLocation?: string;

  @ApiPropertyOptional({
    example: 'Cây lá hơi vàng, vườn sẽ kiểm kỹ lúc nhận cây',
    maxLength: 2000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  providerNote?: string;
}
