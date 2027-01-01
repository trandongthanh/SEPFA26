import { ORDER_STATUSES, type OrderStatus } from '../orders/order-status';
import type { CancelCode } from '../orders/cancel-rules';
import type { Disbursement } from '../payments/entities/disbursement.entity';

export const DASHBOARD_VN_TZ = 'Asia/Ho_Chi_Minh';
export const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_CUSTOM_RANGE_DAYS = 366;
export const MAX_HOURLY_SPAN_DAYS = 2;

export const DASHBOARD_RANGES = [
  'TODAY',
  '7D',
  '30D',
  '90D',
  'THIS_MONTH',
  'CUSTOM',
] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

export const DASHBOARD_GRANULARITIES = ['HOUR', 'DAY', 'MONTH'] as const;
export type DashboardGranularity = (typeof DASHBOARD_GRANULARITIES)[number];

export const DASHBOARD_TASK_CATEGORIES = [
  'ALL',
  'PENDING_RESPONSE',
  'SIGNATURE',
  'PICKUP',
  'SECURITY_DEPOSIT',
  'CARE_REPORT',
  'ADDON',
  'RETURN',
  'FEEDBACK',
  'DISPUTE',
  'ABANDONED_HOLD',
] as const;
export type DashboardTaskCategory = (typeof DASHBOARD_TASK_CATEGORIES)[number];
export type DashboardTaskItemCategory = Exclude<DashboardTaskCategory, 'ALL'>;

export const DASHBOARD_TASK_SEVERITIES = [
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
] as const;
export type DashboardTaskSeverity = (typeof DASHBOARD_TASK_SEVERITIES)[number];

export const ACCOUNT_HEALTH_STATUSES = [
  'EXCELLENT',
  'GOOD',
  'WARNING',
  'CRITICAL',
] as const;
export type AccountHealthStatus = (typeof ACCOUNT_HEALTH_STATUSES)[number];

export const ACCOUNT_READINESS_STEPS = [
  'CREATE_PROFILE',
  'COMPLETE_IDENTITY',
  'ADD_BANK_ACCOUNT',
  'SET_GPS_LOCATION',
  'WAIT_PROFILE_APPROVAL',
  'FIX_REJECTED_PROFILE',
  'CREATE_ACTIVE_PACKAGE',
] as const;
export type AccountReadinessStep = (typeof ACCOUNT_READINESS_STEPS)[number];

// Doanh thu thực nhận của vườn: KHÔNG bao gồm SECURITY_RETURN / OVERPAY_RETURN / UNMATCHED_REFUND.
export const PROVIDER_REVENUE_DISBURSEMENT_TYPES = [
  'PAYOUT',
  'DECLARED_FORFEIT',
] as const satisfies readonly Disbursement['type'][];

export const PROVIDER_RETURN_DISBURSEMENT_TYPES = [
  'SECURITY_RETURN',
  'OVERPAY_RETURN',
] as const satisfies readonly Disbursement['type'][];

export const PROVIDER_DISBURSEMENT_FILTER_TYPES = [
  'PAYOUT',
  'SECURITY_RETURN',
  'DECLARED_FORFEIT',
  'OVERPAY_RETURN',
] as const satisfies readonly Disbursement['type'][];
export type ProviderDisbursementFilterType =
  (typeof PROVIDER_DISBURSEMENT_FILTER_TYPES)[number];

export const PROVIDER_DISBURSEMENT_STATUSES = [
  'PENDING',
  'PAID',
  'CANCELLED',
] as const satisfies readonly Disbursement['status'][];

export const ACTIVE_ORDER_STATUSES = [
  'PENDING_PROVIDER',
  'AGREEMENT_PENDING',
  'AWAITING_PAYMENT',
  'PAID',
  'HANDOVER_IN_PROGRESS',
  'HANDOVER_AWAITING_CONFIRM',
  'IN_CARE',
  'RETURN_IN_PROGRESS',
  'RETURN_AWAITING_CONFIRM',
  'DISPUTED',
] as const satisfies readonly OrderStatus[];

export const IN_ESCROW_ORDER_STATUSES = [
  'PAID',
  'HANDOVER_IN_PROGRESS',
  'HANDOVER_AWAITING_CONFIRM',
  'IN_CARE',
  'RETURN_IN_PROGRESS',
  'RETURN_AWAITING_CONFIRM',
  'DISPUTED',
] as const satisfies readonly OrderStatus[];

export type ProviderVisibleOrderStatus = Exclude<OrderStatus, 'DRAFT'>;
export const PROVIDER_VISIBLE_ORDER_STATUSES = ORDER_STATUSES.filter(
  (status): status is ProviderVisibleOrderStatus => status !== 'DRAFT',
);

export const PROVIDER_FAULT_CANCEL_CODES = [
  'PROVIDER_NO_SHOW',
  'PROVIDER_CANCELLED',
  'PROVIDER_CANNOT_SERVE',
  'DEPOSIT_UNPAID',
] as const satisfies readonly CancelCode[];

export const CLOSED_UNSUCCESSFUL_STATUSES = [
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
] as const satisfies readonly OrderStatus[];
