import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';

// Admin chỉ quyết APPROVED hoặc REJECTED (PENDING là trạng thái khởi tạo, không phải quyết định).
export const PACKAGE_DECISIONS = ['APPROVED', 'REJECTED'] as const;
export type PackageDecision = (typeof PACKAGE_DECISIONS)[number];

// Lý do từ chối (BR-37): bắt buộc khi REJECTED, 5–500 ký tự sau khi trim.
export const REJECTION_REASON_MIN = 5;
export const REJECTION_REASON_MAX = 500;

// Quyết định phải tường minh: gửi `decision`, hoặc cách cũ chỉ gửi `isActive`
// (true = duyệt, false = từ chối). Không gửi cả hai → 400 PACKAGE_DECISION_REQUIRED.
// APPROVED + isActive false = tạm ngưng gói đã APPROVED (gói chưa duyệt → 400
// PACKAGE_DECISION_CONFLICT); REJECTED + isActive true → 400 PACKAGE_DECISION_CONFLICT.
export class VerifyPackageDto {
  @ApiPropertyOptional({ enum: PACKAGE_DECISIONS, example: 'REJECTED' })
  @IsOptional()
  @IsIn(PACKAGE_DECISIONS)
  decision?: PackageDecision;

  @ApiPropertyOptional({
    example: false,
    description:
      'Chỉ gửi isActive (cách cũ): true = duyệt, false = từ chối. Kèm decision APPROVED: false = tạm ngưng (gói đã APPROVED), true = duyệt / mở bán lại. REJECTED + true → 400.',
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    example: 'Mô tả gói chưa ghi rõ tần suất tưới',
    description: `Lý do — bắt buộc khi REJECTED (${REJECTION_REASON_MIN}–${REJECTION_REASON_MAX} ký tự); tuỳ chọn khi tạm ngưng/duyệt`,
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(REJECTION_REASON_MAX)
  note?: string;
}
