import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { toTrimmed } from '../../common/transforms';
import {
  DASHBOARD_GRANULARITIES,
  DASHBOARD_RANGES,
  DASHBOARD_TASK_CATEGORIES,
  PROVIDER_DISBURSEMENT_FILTER_TYPES,
  PROVIDER_DISBURSEMENT_STATUSES,
  type DashboardGranularity,
  type DashboardRange,
  type DashboardTaskCategory,
  type ProviderDisbursementFilterType,
} from '../provider-dashboard.constants';

const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const toBooleanQuery = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

export class QueryDashboardPeriodDto {
  @ApiPropertyOptional({ enum: DASHBOARD_RANGES, default: '30D' })
  @IsOptional()
  @IsIn(DASHBOARD_RANGES)
  range?: DashboardRange;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Bắt buộc khi range=CUSTOM (định dạng YYYY-MM-DD, giờ VN)',
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @Matches(DATE_KEY_REGEX)
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Bắt buộc khi range=CUSTOM (định dạng YYYY-MM-DD, giờ VN)',
  })
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @Matches(DATE_KEY_REGEX)
  to?: string;

  @ApiPropertyOptional({
    enum: DASHBOARD_GRANULARITIES,
    description: 'HOUR chỉ dùng được khi khoảng ngày <= 2 ngày',
  })
  @IsOptional()
  @IsIn(DASHBOARD_GRANULARITIES)
  granularity?: DashboardGranularity;
}

export class QueryDashboardOverviewDto extends QueryDashboardPeriodDto {
  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  urgentLimit?: number;
}

export class QueryDashboardAnalyticsDto extends QueryDashboardPeriodDto {
  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  topLimit?: number;
}

export class QueryDashboardTasksDto {
  @ApiPropertyOptional({ enum: DASHBOARD_TASK_CATEGORIES, default: 'ALL' })
  @IsOptional()
  @IsIn(DASHBOARD_TASK_CATEGORIES)
  category?: DashboardTaskCategory;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @Transform(toBooleanQuery)
  @IsBoolean()
  overdueOnly?: boolean;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class QueryDashboardFinanceDto extends QueryDashboardPeriodDto {
  @ApiPropertyOptional({ enum: PROVIDER_DISBURSEMENT_STATUSES })
  @IsOptional()
  @IsIn(PROVIDER_DISBURSEMENT_STATUSES)
  status?: 'PENDING' | 'PAID' | 'CANCELLED';

  @ApiPropertyOptional({ enum: PROVIDER_DISBURSEMENT_FILTER_TYPES })
  @IsOptional()
  @IsIn(PROVIDER_DISBURSEMENT_FILTER_TYPES)
  type?: ProviderDisbursementFilterType;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
