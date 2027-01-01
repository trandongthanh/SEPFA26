import type { OrderStatus } from '../orders/order-status';
import type { Disbursement } from '../payments/entities/disbursement.entity';
import type {
  AccountHealthStatus,
  AccountReadinessStep,
  DashboardGranularity,
  DashboardRange,
  DashboardTaskItemCategory,
  DashboardTaskSeverity,
  ProviderDisbursementFilterType,
  ProviderVisibleOrderStatus,
} from './provider-dashboard.constants';

export interface DashboardPeriodMeta {
  range: DashboardRange;
  fromDate: string;
  toDate: string;
  from: Date;
  to: Date;
  previousFromDate: string;
  previousToDate: string;
  previousFrom: Date;
  previousTo: Date;
  granularity: DashboardGranularity;
  timezone: 'Asia/Ho_Chi_Minh';
}

export interface ResolvedDashboardPeriod extends DashboardPeriodMeta {
  spanDays: number;
  toExclusive: Date;
  previousToExclusive: Date;
}

export interface MetricComparison<T> {
  current: T;
  previous: T;
  changePct: number | null;
}

export interface DashboardProfileSummary {
  id: string;
  displayName: string;
  providerType: 'NURSERY' | 'EXPERT';
  verificationStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  ratingAvg: number | null;
}

export interface DashboardAccountReadiness {
  hasProfile: boolean;
  verificationStatus: 'NOT_SUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  verificationNote: string | null;
  hasCompleteIdentity: boolean;
  hasBankInfo: boolean;
  hasGpsLocation: boolean;
  hasApprovedActivePackage: boolean;
  canAcceptNewOrders: boolean;
  canServeAcceptedOrders: boolean;
  missingSteps: AccountReadinessStep[];
}

export interface DashboardTodoSummary {
  pendingOrders: number;
  awaitingSignature: number;
  awaitingPickup: number;
  awaitingSecurityDeposit: number;
  careReportsDue: number;
  awaitingReturn: number;
  openAddonsToComplete: number;
  feedbacksAwaitingReply: number;
  openDisputes: number;
  abandonedPlantsHolding: number;
  pendingPackages: number;
  rejectedPackages: number;
  suspendedPackages: number;
  unreadMessages: number;
  unreadNotifications: number;
  totalActionRequired: number;
}

export interface DashboardKpiSummary {
  netRevenue: MetricComparison<string>;
  paidOutRevenue: MetricComparison<string>;
  newOrders: MetricComparison<number>;
  completedOrders: MetricComparison<number>;
  averageOrderValue: MetricComparison<string>;
  plantsCared: MetricComparison<number>;
  uniqueCustomers: MetricComparison<number>;
  returningCustomers: MetricComparison<number>;
  addonRevenue: MetricComparison<string>;
}

export interface DashboardChartPoint {
  bucket: string;
  label: string;
  netRevenue: string;
  paidOut: string;
  newOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  plantsCared: number;
}

export interface DashboardOrderFunnel {
  total: number;
  byStatus: Record<ProviderVisibleOrderStatus, number>;
  groups: {
    pendingConfirmation: number;
    preparing: number;
    inCare: number;
    returning: number;
    completed: number;
    disputed: number;
    cancelledOrClosed: number;
  };
}

export interface DashboardFinanceSummary {
  pendingPayout: string;
  eligiblePayout: string;
  holdingPayout: string;
  onHoldByComplaint: string;
  estimatedInEscrow: string;
  paidOutInPeriod: string;
  totalPaidOutAllTime: string;
  platformFeeInPeriod: string;
  pendingDepositToPay: string;
  pendingDepositCount: number;
  currentlyLockedDeposit: string;
  pendingSecurityReturn: string;
  totalCompensationInPeriod: string;
}

export interface DashboardPerformanceSummary {
  overallStatus: AccountHealthStatus;
  ratingAvg: number | null;
  acceptanceRatePct: number | null;
  completionRatePct: number | null;
  reportOnTimeRatePct: number | null;
  providerCancellationRatePct: number | null;
  openConversations: number;
  unreadMessages: number;
  conversationsAwaitingReply: number;
  violations: {
    cancelledOrderCount: number;
    lateReturnCount: number;
    missedReportCount: number;
    faultVerdictCount: number;
  };
  warnings: string[];
}

export interface DashboardPackageInventory {
  total: number;
  active: number;
  pendingApproval: number;
  rejected: number;
  suspended: number;
}

export interface DashboardPackageMetric {
  packageId: string;
  name: string;
  basePrice: string;
  durationDays: number;
  isActive: boolean;
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  isDeleted: boolean;
  orderCount: number;
  completedCount: number;
  activeCount: number;
  totalPlants: number;
  grossRevenue: string;
  netRevenue: string;
}

export interface DashboardTaskItem {
  id: string;
  category: DashboardTaskItemCategory;
  actionCode: string;
  severity: DashboardTaskSeverity;
  isOverdue: boolean;
  message: string;
  dueAt: Date | null;
  onTimeout: string | null;
  orderId: string;
  orderCode: string;
  orderStatus: OrderStatus;
  customerName: string | null;
  packageName: string | null;
  plantCount: number;
  feedbackId?: string;
  addonId?: string;
}

export interface DashboardScheduleItem {
  orderId: string;
  orderCode: string;
  orderStatus: OrderStatus;
  scheduledAt: Date;
  customerName: string | null;
  packageName: string | null;
  plantCount: number;
  isOverdue: boolean;
}

export interface DashboardScheduleSummary {
  pickupsToday: number;
  pickupsNext7Days: number;
  returnsDueToday: number;
  returnsDueNext7Days: number;
  upcomingPickups: DashboardScheduleItem[];
  upcomingReturns: DashboardScheduleItem[];
}

export interface DashboardDisbursementItem {
  id: string;
  serviceOrderId: string | null;
  orderCode: string | null;
  type: ProviderDisbursementFilterType;
  amount: string;
  status: Disbursement['status'];
  holdReason: Disbursement['holdReason'];
  eligibleAt: Date;
  paidAt: Date | null;
  paidSource: Disbursement['paidSource'];
  receiptUrl: string | null;
  createdAt: Date;
}

export interface ProviderDashboardOverviewResponse {
  generatedAt: Date;
  period: DashboardPeriodMeta;
  profile: DashboardProfileSummary | null;
  accountReadiness: DashboardAccountReadiness;
  todo: DashboardTodoSummary;
  kpis: DashboardKpiSummary;
  orderFunnel: DashboardOrderFunnel;
  finance: DashboardFinanceSummary;
  performance: DashboardPerformanceSummary;
  packages: DashboardPackageInventory;
  topPackages: DashboardPackageMetric[];
  revenueSeries: DashboardChartPoint[];
  urgentTasks: DashboardTaskItem[];
  schedule: DashboardScheduleSummary;
}

export interface ProviderDashboardAnalyticsResponse {
  generatedAt: Date;
  period: DashboardPeriodMeta;
  kpis: DashboardKpiSummary;
  revenueSeries: DashboardChartPoint[];
  orderFunnel: DashboardOrderFunnel;
  packagePerformance: DashboardPackageMetric[];
  performance: DashboardPerformanceSummary;
}

export interface ProviderDashboardTasksResponse {
  generatedAt: Date;
  todo: DashboardTodoSummary;
  categoryCounts: Record<DashboardTaskItemCategory, number>;
  data: DashboardTaskItem[];
  total: number;
  page: number;
  limit: number;
}

export interface ProviderDashboardFinanceResponse {
  generatedAt: Date;
  period: DashboardPeriodMeta;
  summary: DashboardFinanceSummary;
  revenueSeries: Array<{
    bucket: string;
    label: string;
    netRevenue: string;
    paidOut: string;
  }>;
  disbursements: {
    data: DashboardDisbursementItem[];
    total: number;
    page: number;
    limit: number;
  };
}
