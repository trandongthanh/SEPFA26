import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsNumber,
  IsUUID,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateNested,
  Min,
  Max,
} from 'class-validator';
import { parseIsoWithTz } from '../../common/iso-datetime';

// D4: chuỗi SỐ NGUYÊN dương (VNĐ) — chặn dấu chấm/âm/rỗng để BigInt() không ném (500).
const MONEY_INT = /^\d{1,15}$/;

export class CreateOrderPlantDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  speciesName?: string;

  @IsOptional()
  @IsBoolean()
  isValueDeclared?: boolean;

  // bigint dạng chuỗi SỐ NGUYÊN (VNĐ) — service chặn ≤ 0; không có trần (BR-113).
  @IsOptional()
  @Matches(MONEY_INT, { message: 'declaredValue phải là số nguyên dương' })
  declaredValue?: string;
}

/**
 * Body POST /orders — KHÔNG có field tiền nào: mọi con số do server tính + snapshot.
 * Chi tiết từng field: docs/api-contracts/orders.md
 */
export class CreateOrderDto {
  @IsUUID()
  servicePackageId!: string;

  // Giờ hẹn lấy cây (ISO 8601 CÓ múi giờ) — mốc duy nhất của luật hủy;
  // "phải còn hơn 3 giờ" do service check. D8: bắt buộc TZ để không lệch giờ trên prod.
  // Một câu lỗi cho cả sai hình dạng lẫn ngày không có thật (31/02, tháng 13, 25 giờ).
  @ValidateBy({
    name: 'isIsoDateTimeWithTz',
    validator: {
      validate: (value: unknown) => parseIsoWithTz(value) !== null,
      defaultMessage: () =>
        'scheduledPickupAt phải là ISO 8601 kèm múi giờ và là ngày giờ có thật (vd 2026-08-05T08:00:00+07:00)',
    },
  })
  scheduledPickupAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  pickupAddress?: string;

  @IsNumber({}, { message: 'Vui lòng chọn vị trí lấy cây trên bản đồ.' })
  @Min(-90)
  @Max(90)
  pickupGpsLat!: number;

  @IsNumber({}, { message: 'Vui lòng chọn vị trí lấy cây trên bản đồ.' })
  @Min(-180)
  @Max(180)
  pickupGpsLng!: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  customerNote?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderPlantDto)
  plants!: CreateOrderPlantDto[];
}
