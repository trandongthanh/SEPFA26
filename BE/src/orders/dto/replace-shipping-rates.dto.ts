import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

// Cột km trong shipping_rates là numeric(6,2) → tối đa 9999.99.
const KM_COLUMN_MAX = 9999.99;

export class ShippingRateInputDto {
  @ApiProperty({ example: 0, description: 'Km đầu bậc (gồm cả mốc này)' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(KM_COLUMN_MAX)
  minKm!: number;

  @ApiProperty({
    example: 1,
    required: false,
    nullable: true,
    description:
      'Km cuối bậc (không gồm mốc này). Bậc bật cuối: số = trần khoảng cách nhận đơn, null = không trần',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(KM_COLUMN_MAX)
  maxKm?: number | null;

  @ApiProperty({ example: 10000, description: 'Phí gốc của bậc (đồng)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  baseFee!: number;

  @ApiProperty({
    example: 0,
    description:
      'Phí cộng mỗi km (hoặc mỗi block km) vượt minKm; 0 = phí phẳng',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  perKmFee!: number;

  @ApiProperty({
    example: null,
    required: false,
    nullable: true,
    description: 'null = cộng theo từng km; > 0 = cộng trọn block km (vd 5)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(KM_COLUMN_MAX)
  billingUnitKm?: number | null;

  @ApiProperty({ example: true, required: false, default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ReplaceShippingRatesDto {
  @ApiProperty({ type: [ShippingRateInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ShippingRateInputDto)
  rates!: ShippingRateInputDto[];
}
