import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import {
  LEGAL_HIGHLIGHT_VARIANTS,
  LEGAL_ICON_KEYS,
} from '../legal-documents.defaults';
import type {
  LegalHighlightVariant,
  LegalIconKey,
} from '../legal-documents.defaults';

export class UpdateLegalDocumentDto {
  @ApiPropertyOptional({
    example: 'Điều khoản dịch vụ',
    description: 'Tiêu đề hiển thị của văn bản',
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({
    example: 'Chào mừng bạn đến với LanCare Hub...',
    nullable: true,
    description:
      'Đoạn mở đầu phía trên các điều khoản (null hoặc chuỗi rỗng để ẩn)',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(5000)
  intro?: string | null;
}

export class CreateLegalSectionDto {
  @ApiProperty({ example: '13. Quy định bổ sung về đóng gói cây' })
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title!: string;

  @ApiProperty({
    example:
      '- Cây phải được cố định bầu đất trước khi bàn giao.\n- Chụp ảnh rõ toàn thân cây.',
  })
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  content!: string;

  @ApiPropertyOptional({
    enum: LEGAL_ICON_KEYS,
    nullable: true,
    example: 'safety-certificate',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsIn(LEGAL_ICON_KEYS)
  iconKey?: LegalIconKey | null;

  @ApiPropertyOptional({
    enum: LEGAL_HIGHLIGHT_VARIANTS,
    default: 'NONE',
    example: 'NONE',
  })
  @IsOptional()
  @IsIn(LEGAL_HIGHLIGHT_VARIANTS)
  highlightVariant?: LegalHighlightVariant;

  @ApiPropertyOptional({ example: 13, minimum: 0, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateLegalSectionDto {
  @ApiPropertyOptional({ example: '6. Gắn cờ "Rủi ro cao" (Cập nhật)' })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  @ApiPropertyOptional({ example: 'Nội dung điều khoản đã cập nhật...' })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  content?: string;

  @ApiPropertyOptional({ enum: LEGAL_ICON_KEYS, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsIn(LEGAL_ICON_KEYS)
  iconKey?: LegalIconKey | null;

  @ApiPropertyOptional({ enum: LEGAL_HIGHLIGHT_VARIANTS })
  @IsOptional()
  @IsIn(LEGAL_HIGHLIGHT_VARIANTS)
  highlightVariant?: LegalHighlightVariant;

  @ApiPropertyOptional({ minimum: 0, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ReorderLegalSectionsDto {
  @ApiProperty({
    type: [String],
    description: 'Danh sách toàn bộ ID các mục theo thứ tự mới',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  sectionIds!: string[];
}
