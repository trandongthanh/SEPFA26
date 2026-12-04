import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';

// KEEP: vườn vẫn làm add-on trước khi trả (chưa xong lúc bắt đầu trả thì hệ thống tự hoàn);
// CANCEL: huỷ add-on, hoàn khách đủ giá + 6% ngay khi bấm.
export const EARLY_RETURN_ADDON_DECISIONS = ['KEEP', 'CANCEL'] as const;
export type EarlyReturnAddonDecision =
  (typeof EARLY_RETURN_ADDON_DECISIONS)[number];

// Một đơn có tối đa vài add-on đang mở; trần 20 chỉ để chặn body phình to.
export const EARLY_RETURN_MAX_ADDON_DECISIONS = 20;

export class EarlyReturnAddonDecisionDto {
  @ApiProperty({ example: '3f6c2a1e-8b4d-4e2a-9c1f-5d7e8a9b0c1d' })
  @IsUUID()
  addonId!: string;

  @ApiProperty({ enum: EARLY_RETURN_ADDON_DECISIONS, example: 'CANCEL' })
  @IsIn(EARLY_RETURN_ADDON_DECISIONS)
  decision!: EarlyReturnAddonDecision;
}

/**
 * Body POST /orders/:orderId/early-return — khách lấy cây về sớm.
 * Mỗi add-on đã trả tiền (PAID) mà vườn chưa làm xong phải có đúng 1 quyết định (thiếu → ADDON_DECISION_REQUIRED);
 * đơn không có add-on như vậy thì bỏ trống.
 */
export class RequestEarlyReturnDto {
  @ApiPropertyOptional({ type: [EarlyReturnAddonDecisionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EARLY_RETURN_MAX_ADDON_DECISIONS)
  @ValidateNested({ each: true })
  @Type(() => EarlyReturnAddonDecisionDto)
  addonDecisions?: EarlyReturnAddonDecisionDto[];
}
