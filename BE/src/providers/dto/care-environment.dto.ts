import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNumber, Max, Min } from 'class-validator';

// Khoảng môi trường vườn cam kết. Biên từng số khớp DTO báo cáo kỳ (create-care-report.dto.ts):
// nhiệt −10..60 °C (1 số lẻ), ẩm 0..100 %, ánh sáng 0..200.000 lux. min < max kiểm ở service (checkCarePlan).
export class CareEnvironmentDto {
  @ApiProperty({ example: 22, description: 'Nhiệt độ thấp nhất (°C)' })
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(-10)
  @Max(60)
  tempMinC!: number;

  @ApiProperty({ example: 32, description: 'Nhiệt độ cao nhất (°C)' })
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(-10)
  @Max(60)
  tempMaxC!: number;

  @ApiProperty({ example: 65, description: 'Độ ẩm thấp nhất (%)' })
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(100)
  humidityMinPct!: number;

  @ApiProperty({ example: 80, description: 'Độ ẩm cao nhất (%)' })
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(100)
  humidityMaxPct!: number;

  @ApiProperty({ example: 10000, description: 'Ánh sáng thấp nhất (lux)' })
  @IsInt()
  @Min(0)
  @Max(200000)
  lightMinLux!: number;

  @ApiProperty({ example: 20000, description: 'Ánh sáng cao nhất (lux)' })
  @IsInt()
  @Min(0)
  @Max(200000)
  lightMaxLux!: number;
}
