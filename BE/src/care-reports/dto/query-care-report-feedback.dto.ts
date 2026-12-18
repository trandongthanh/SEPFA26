import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const FEEDBACK_ADMIN_FILTERS = ['PENDING_ADMIN', 'SILENT'] as const;
export type FeedbackAdminFilter = (typeof FEEDBACK_ADMIN_FILTERS)[number];

/**
 * Query GET /admin/care-report-feedbacks — { data, total, page, limit }, cũ trước.
 * status=PENDING_ADMIN → còn dòng vườn kháng chờ phán; SILENT → vườn im lặng quá hạn; bỏ trống → mọi phản ánh.
 */
export class QueryCareReportFeedbackDto {
  @ApiPropertyOptional({
    example: 'PENDING_ADMIN',
    enum: FEEDBACK_ADMIN_FILTERS,
  })
  @IsOptional()
  @IsIn(FEEDBACK_ADMIN_FILTERS)
  status?: FeedbackAdminFilter;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
