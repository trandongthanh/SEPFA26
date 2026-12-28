import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  PART_CONDITION,
  type PartCondition,
} from '../../care-reports/care-report.constants';
import {
  ASSESSMENT_EVIDENCE_TYPES,
  REJECT_REASONS,
  RISK_PARTS,
  type AssessmentEvidenceType,
  type RejectReason,
  type RiskPart,
} from '../handover-assessment.rules';

// Trùng giá trị handover_decision trong entity Plant. Không còn ADJUST: giá công luôn = giá gói,
// vườn chỉ nhận / nhận kèm cờ rủi ro / từ chối; cần chăm thêm thì đề xuất add-on.
const DECISIONS = ['ACCEPT', 'ACCEPT_HIGH_RISK', 'REJECT'] as const;
type Decision = (typeof DECISIONS)[number];

export class AssessmentPhotoDto {
  @ApiProperty({
    example: 'https://res.cloudinary.com/demo/image/upload/re.jpg',
  })
  @IsUrl({ require_protocol: true })
  @IsNotEmpty()
  @MaxLength(500)
  photoUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  // Loại ảnh: toàn cảnh / cận lá / cận thân / cận rễ. Bộ phận chấm Xấu phải có ảnh cận đúng loại
  // (đơn theo luật giám sát). Không gửi = ảnh chưa phân loại (đơn cũ).
  @ApiPropertyOptional({ enum: ASSESSMENT_EVIDENCE_TYPES, example: 'ROOT' })
  @IsOptional()
  @IsIn(ASSESSMENT_EVIDENCE_TYPES)
  evidenceType?: AssessmentEvidenceType;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  gpsLat?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  gpsLng?: number;
}

/**
 * Body POST /orders/:id/handover/plants/:plantId/assess.
 * Phiếu chấm (chốt 17/12/2026): Lá / Thân–giả hành / Rễ theo thang Tốt / Bình thường / Xấu — bắt buộc với đơn
 * theo luật giám sát (đặt từ 13/12); đơn cũ vẫn nhận checklist tự do. Bộ phận Xấu phải có ảnh cận đúng loại.
 * Nhận kèm cờ rủi ro → riskParts ghi 1–2 bộ phận đã chấm Xấu (luật ở handover-assessment.rules.ts).
 * photos ≥ 1 — bằng chứng bắt buộc khi trách nhiệm đổi tay.
 */
export class AssessPlantDto {
  @ApiPropertyOptional({
    description: 'Ghi chú tự do (đơn cũ). Đơn mới BE tự ghi bản tóm tắt 3 mức.',
    example: {},
  })
  @IsOptional()
  @IsObject()
  checklist?: Record<string, unknown>;

  @ApiPropertyOptional({ enum: PART_CONDITION, example: 'GOOD' })
  @IsOptional()
  @IsIn(PART_CONDITION)
  leafCondition?: PartCondition;

  @ApiPropertyOptional({ enum: PART_CONDITION, example: 'NORMAL' })
  @IsOptional()
  @IsIn(PART_CONDITION)
  stemCondition?: PartCondition;

  @ApiPropertyOptional({ enum: PART_CONDITION, example: 'POOR' })
  @IsOptional()
  @IsIn(PART_CONDITION)
  rootCondition?: PartCondition;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @ApiProperty({ enum: DECISIONS, example: 'ACCEPT_HIGH_RISK' })
  @IsIn(DECISIONS)
  decision!: Decision;

  @ApiProperty({ example: true })
  @IsBoolean()
  isHighRisk!: boolean;

  // Bộ phận ghi trên cờ rủi ro: 1–2 bộ phận đã chấm Xấu (cả 3 → nên Từ chối). Không gắn cờ → bỏ trống.
  @ApiPropertyOptional({
    enum: RISK_PARTS,
    isArray: true,
    example: ['ROOT'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(RISK_PARTS.length)
  @ArrayUnique()
  @IsIn(RISK_PARTS, { each: true })
  riskParts?: RiskPart[];

  // Lý do từ chối cây (chỉ gửi khi decision = REJECT). Từ chối hết cây mà muốn giữ phí lấy cây thì mỗi cây phải là
  // POOR_CONDITION hoặc WRONG_PLANT; CANNOT_CARE / bỏ trống → chỉ huỷ được với PROVIDER_CANNOT_SERVE.
  @ApiPropertyOptional({ enum: REJECT_REASONS, example: 'POOR_CONDITION' })
  @IsOptional()
  @IsIn(REJECT_REASONS)
  rejectReason?: RejectReason;

  @ApiProperty({ type: [AssessmentPhotoDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AssessmentPhotoDto)
  photos!: AssessmentPhotoDto[];
}
