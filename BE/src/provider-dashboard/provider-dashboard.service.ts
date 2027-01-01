import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CareReport } from '../care-reports/entities/care-report.entity';
import { CareReportFeedback } from '../care-reports/entities/care-report-feedback.entity';
import { CareReportMiss } from '../care-reports/entities/care-report-miss.entity';
import { reportPeriodStates } from '../care-reports/report-windows';
import { ExpertConversation } from '../expert-chats/entities/expert-conversation.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { ADDON_OPEN_STATUSES } from '../orders/addon-rules';
import { isOrderOverdue } from '../orders/cancel-rules';
import { computeCareReportSchedule } from '../orders/care-report-schedule';
import { AddonProposal } from '../orders/entities/addon-proposal.entity';
import { AgreementSignature } from '../orders/entities/agreement-signature.entity';
import { Dispute } from '../orders/entities/dispute.entity';
import { Handover } from '../orders/entities/handover.entity';
import { ServiceAgreement } from '../orders/entities/service-agreement.entity';
import { ServiceOrder } from '../orders/entities/service-order.entity';
import {
  buildNextAction,
  type NextAction,
  type NextActionRole,
} from '../orders/order-next-action';
import type { OrderStatus } from '../orders/order-status';
import {
  handoverOpenBeforeMs,
  handoverOpenFrom,
} from '../orders/pickup-presence';
import { Disbursement } from '../payments/entities/disbursement.entity';
import { EscrowLedger } from '../payments/entities/escrow-ledger.entity';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { SecurityDeposit } from '../payments/entities/security-deposit.entity';
import type { AddonLine } from '../payments/settlement';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { ServicePackage } from '../providers/entities/service-package.entity';
import type {
  QueryDashboardAnalyticsDto,
  QueryDashboardFinanceDto,
  QueryDashboardOverviewDto,
  QueryDashboardTasksDto,
} from './dto/query-dashboard.dto';
import {
  ACTIVE_ORDER_STATUSES,
  CLOSED_UNSUCCESSFUL_STATUSES,
  DASHBOARD_VN_TZ,
  DAY_MS,
  IN_ESCROW_ORDER_STATUSES,
  PROVIDER_DISBURSEMENT_FILTER_TYPES,
  PROVIDER_FAULT_CANCEL_CODES,
  PROVIDER_RETURN_DISBURSEMENT_TYPES,
  PROVIDER_REVENUE_DISBURSEMENT_TYPES,
  type DashboardGranularity,
  type DashboardTaskItemCategory,
  type ProviderDisbursementFilterType,
} from './provider-dashboard.constants';
import {
  buildAddonTask,
  buildFeedbackTask,
  buildOrderFunnel,
  buildTimeBuckets,
  buildToDoSummary,
  classifyOrderTask,
  computeAverageBigInt,
  computeChangePct,
  computeEstimatedEscrowEarnings,
  computeRatePct,
  countTasksByCategory,
  evaluateAccountHealth,
  evaluateAccountReadiness,
  resolveDashboardPeriod,
  sortDashboardTasks,
  vnDateStartUtc,
  type TaskOrderMeta,
} from './provider-dashboard.rules';
import type {
  DashboardChartPoint,
  DashboardDisbursementItem,
  DashboardFinanceSummary,
  DashboardKpiSummary,
  DashboardPackageInventory,
  DashboardPackageMetric,
  DashboardPeriodMeta,
  DashboardScheduleItem,
  DashboardScheduleSummary,
  DashboardTaskItem,
  ProviderDashboardAnalyticsResponse,
  ProviderDashboardFinanceResponse,
  ProviderDashboardOverviewResponse,
  ProviderDashboardTasksResponse,
  ResolvedDashboardPeriod,
} from './provider-dashboard.types';
import { addDaysToKey, vnDateKey } from '../care-reports/report-windows';

interface PeriodAggregateRaw {
  netRevenue: bigint;
  paidOutRevenue: bigint;
  newOrders: number;
  completedOrders: number;
  plantsCared: number;
  uniqueCustomers: number;
  returningCustomers: number;
  addonRevenue: bigint;
  platformFee: bigint;
}

interface PackageCountsResult extends DashboardPackageInventory {
  approvedActiveCount: number;
}

interface ChatStatsResult {
  openConversations: number;
  unreadMessages: number;
  conversationsAwaitingReply: number;
}

function toPeriodMeta(period: ResolvedDashboardPeriod): DashboardPeriodMeta {
  return {
    range: period.range,
    fromDate: period.fromDate,
    toDate: period.toDate,
    from: period.from,
    to: period.to,
    previousFromDate: period.previousFromDate,
    previousToDate: period.previousToDate,
    previousFrom: period.previousFrom,
    previousTo: period.previousTo,
    granularity: period.granularity,
    timezone: period.timezone,
  };
}

function sqlBucketExpression(
  columnExpr: string,
  granularity: DashboardGranularity,
): string {
  const vnExpr = `(${columnExpr} AT TIME ZONE '${DASHBOARD_VN_TZ}')`;
  if (granularity === 'HOUR') {
    return `to_char(date_trunc('hour', ${vnExpr}), 'YYYY-MM-DD"T"HH24:00:00"+07:00"')`;
  }
  if (granularity === 'MONTH') {
    return `to_char(date_trunc('month', ${vnExpr}), 'YYYY-MM')`;
  }
  return `to_char(date_trunc('day', ${vnExpr}), 'YYYY-MM-DD')`;
}

function toBigInt(value: string | number | null | undefined): bigint {
  if (value === null || value === undefined || value === '') {
    return 0n;
  }
  return BigInt(value);
}

function toInt(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === '') {
    return 0;
  }
  return Number(value);
}

@Injectable()
export class ProviderDashboardService {
  constructor(
    @InjectRepository(ProviderProfile)
    private readonly profileRepo: Repository<ProviderProfile>,
    @InjectRepository(ServicePackage)
    private readonly packageRepo: Repository<ServicePackage>,
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(ServiceAgreement)
    private readonly agreementRepo: Repository<ServiceAgreement>,
    @InjectRepository(AgreementSignature)
    private readonly signatureRepo: Repository<AgreementSignature>,
    @InjectRepository(Handover)
    private readonly handoverRepo: Repository<Handover>,
    @InjectRepository(SecurityDeposit)
    private readonly securityDepositRepo: Repository<SecurityDeposit>,
    @InjectRepository(Dispute)
    private readonly disputeRepo: Repository<Dispute>,
    @InjectRepository(AddonProposal)
    private readonly addonRepo: Repository<AddonProposal>,
    @InjectRepository(Disbursement)
    private readonly disbursementRepo: Repository<Disbursement>,
    @InjectRepository(EscrowLedger)
    private readonly escrowLedgerRepo: Repository<EscrowLedger>,
    @InjectRepository(PaymentComponent)
    private readonly paymentComponentRepo: Repository<PaymentComponent>,
    @InjectRepository(CareReport)
    private readonly careReportRepo: Repository<CareReport>,
    @InjectRepository(CareReportMiss)
    private readonly careReportMissRepo: Repository<CareReportMiss>,
    @InjectRepository(CareReportFeedback)
    private readonly careReportFeedbackRepo: Repository<CareReportFeedback>,
    @InjectRepository(ExpertConversation)
    private readonly conversationRepo: Repository<ExpertConversation>,
    @InjectRepository(Notification)
    private readonly notificationRepo: Repository<Notification>,
    private readonly config: ConfigService,
  ) {}

  async getOverview(
    accountId: string,
    query: QueryDashboardOverviewDto,
    now: Date = new Date(),
  ): Promise<ProviderDashboardOverviewResponse> {
    const period = resolveDashboardPeriod(query, now);
    const urgentLimit = query.urgentLimit ?? 10;
    const [profile, unreadNotifications] = await Promise.all([
      this.findProviderProfile(accountId),
      this.countUnreadNotifications(accountId),
    ]);

    if (!profile) {
      return this.buildEmptyOverview(period, unreadNotifications, now);
    }

    const [
      packageInventory,
      taskBundle,
      orderFunnel,
      periodMetrics,
      revenueSeries,
      finance,
      performance,
      topPackages,
    ] = await Promise.all([
      this.loadPackageInventory(profile.id),
      this.buildTasksAndSchedule(profile.id, now),
      this.loadOrderFunnel(profile.id),
      this.loadKpisAndFees(profile.id, period),
      this.loadTimeSeries(profile.id, period),
      this.loadFinanceSummary(profile.id, period, now),
      this.loadPerformanceSummary(profile, accountId, period),
      this.loadPackagePerformance(profile.id, period, 5),
    ]);

    const todo = buildToDoSummary({
      categoryCounts: taskBundle.categoryCounts,
      pendingPackages: packageInventory.pendingApproval,
      rejectedPackages: packageInventory.rejected,
      suspendedPackages: packageInventory.suspended,
      unreadMessages: performance.unreadMessages,
      unreadNotifications,
    });

    return {
      generatedAt: now,
      period: toPeriodMeta(period),
      profile: {
        id: profile.id,
        displayName: profile.displayName,
        providerType: profile.providerType,
        verificationStatus: profile.verificationStatus,
        ratingAvg:
          profile.ratingAvg !== null ? Number(profile.ratingAvg) : null,
      },
      accountReadiness: evaluateAccountReadiness(
        profile,
        packageInventory.approvedActiveCount,
      ),
      todo,
      kpis: periodMetrics.kpis,
      orderFunnel,
      finance: {
        ...finance,
        platformFeeInPeriod: periodMetrics.currentPlatformFee.toString(),
      },
      performance,
      packages: {
        total: packageInventory.total,
        active: packageInventory.active,
        pendingApproval: packageInventory.pendingApproval,
        rejected: packageInventory.rejected,
        suspended: packageInventory.suspended,
      },
      topPackages,
      revenueSeries,
      urgentTasks: taskBundle.tasks.slice(0, urgentLimit),
      schedule: taskBundle.schedule,
    };
  }

  async getAnalytics(
    accountId: string,
    query: QueryDashboardAnalyticsDto,
    now: Date = new Date(),
  ): Promise<ProviderDashboardAnalyticsResponse> {
    const period = resolveDashboardPeriod(query, now);
    const topLimit = query.topLimit ?? 10;
    const profile = await this.findProviderProfile(accountId);

    if (!profile) {
      return {
        generatedAt: now,
        period: toPeriodMeta(period),
        kpis: this.buildEmptyKpis(),
        revenueSeries: this.buildEmptySeries(period),
        orderFunnel: buildOrderFunnel({}),
        packagePerformance: [],
        performance: evaluateAccountHealth({
          ratingAvg: null,
          acceptanceRatePct: null,
          completionRatePct: null,
          reportOnTimeRatePct: null,
          providerCancellationRatePct: null,
          violations: {
            cancelledOrderCount: 0,
            lateReturnCount: 0,
            missedReportCount: 0,
            faultVerdictCount: 0,
          },
          chat: {
            openConversations: 0,
            unreadMessages: 0,
            conversationsAwaitingReply: 0,
          },
        }),
      };
    }

    const [
      periodMetrics,
      revenueSeries,
      orderFunnel,
      packagePerformance,
      performance,
    ] = await Promise.all([
      this.loadKpisAndFees(profile.id, period),
      this.loadTimeSeries(profile.id, period),
      this.loadOrderFunnel(profile.id),
      this.loadPackagePerformance(profile.id, period, topLimit),
      this.loadPerformanceSummary(profile, accountId, period),
    ]);

    return {
      generatedAt: now,
      period: toPeriodMeta(period),
      kpis: periodMetrics.kpis,
      revenueSeries,
      orderFunnel,
      packagePerformance,
      performance,
    };
  }

  async getTasks(
    accountId: string,
    query: QueryDashboardTasksDto,
    now: Date = new Date(),
  ): Promise<ProviderDashboardTasksResponse> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const category = query.category ?? 'ALL';
    const [profile, unreadNotifications] = await Promise.all([
      this.findProviderProfile(accountId),
      this.countUnreadNotifications(accountId),
    ]);

    if (!profile) {
      const emptyCounts = countTasksByCategory([]);
      return {
        generatedAt: now,
        todo: buildToDoSummary({
          categoryCounts: emptyCounts,
          pendingPackages: 0,
          rejectedPackages: 0,
          suspendedPackages: 0,
          unreadMessages: 0,
          unreadNotifications,
        }),
        categoryCounts: emptyCounts,
        data: [],
        total: 0,
        page,
        limit,
      };
    }

    const [taskBundle, packageInventory, chatStats] = await Promise.all([
      this.buildTasksAndSchedule(profile.id, now),
      this.loadPackageInventory(profile.id),
      this.loadChatStats(profile.id, accountId),
    ]);

    let filtered = taskBundle.tasks;
    if (category !== 'ALL') {
      filtered = filtered.filter((task) => task.category === category);
    }
    if (query.overdueOnly) {
      filtered = filtered.filter((task) => task.isOverdue);
    }

    const total = filtered.length;
    const start = (page - 1) * limit;
    const data = filtered.slice(start, start + limit);

    return {
      generatedAt: now,
      todo: buildToDoSummary({
        categoryCounts: taskBundle.categoryCounts,
        pendingPackages: packageInventory.pendingApproval,
        rejectedPackages: packageInventory.rejected,
        suspendedPackages: packageInventory.suspended,
        unreadMessages: chatStats.unreadMessages,
        unreadNotifications,
      }),
      categoryCounts: taskBundle.categoryCounts,
      data,
      total,
      page,
      limit,
    };
  }

  async getFinance(
    accountId: string,
    query: QueryDashboardFinanceDto,
    now: Date = new Date(),
  ): Promise<ProviderDashboardFinanceResponse> {
    const period = resolveDashboardPeriod(query, now);
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const profile = await this.findProviderProfile(accountId);

    if (!profile) {
      return {
        generatedAt: now,
        period: toPeriodMeta(period),
        summary: this.buildEmptyFinanceSummary(),
        revenueSeries: buildTimeBuckets(period).map((b) => ({
          bucket: b.bucket,
          label: b.label,
          netRevenue: '0',
          paidOut: '0',
        })),
        disbursements: {
          data: [],
          total: 0,
          page,
          limit,
        },
      };
    }

    const [summary, platformFee, series, disbursements] = await Promise.all([
      this.loadFinanceSummary(profile.id, period, now),
      this.loadPlatformFeeInPeriod(profile.id, period.from, period.toExclusive),
      this.loadTimeSeries(profile.id, period),
      this.loadDisbursementHistory(profile.id, query, page, limit),
    ]);

    return {
      generatedAt: now,
      period: toPeriodMeta(period),
      summary: {
        ...summary,
        platformFeeInPeriod: platformFee.toString(),
      },
      revenueSeries: series.map((point) => ({
        bucket: point.bucket,
        label: point.label,
        netRevenue: point.netRevenue,
        paidOut: point.paidOut,
      })),
      disbursements,
    };
  }

  // ---- helpers ----

  private async findProviderProfile(
    accountId: string,
  ): Promise<ProviderProfile | null> {
    return this.profileRepo.findOne({
      where: { accountId },
      relations: { account: true },
    });
  }

  private async countUnreadNotifications(accountId: string): Promise<number> {
    return this.notificationRepo.count({
      where: { accountId, isRead: false },
    });
  }

  private async loadPackageInventory(
    providerId: string,
  ): Promise<PackageCountsResult> {
    const raw = await this.packageRepo
      .createQueryBuilder('pkg')
      .select('COUNT(*)', 'total')
      .addSelect(
        `COUNT(*) FILTER (WHERE pkg.approval_status = 'APPROVED' AND pkg.is_active = true)`,
        'active',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE pkg.approval_status = 'PENDING')`,
        'pendingApproval',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE pkg.approval_status = 'REJECTED')`,
        'rejected',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE pkg.approval_status = 'APPROVED' AND pkg.is_active = false)`,
        'suspended',
      )
      .where('pkg.provider_id = :providerId', { providerId })
      .getRawOne<{
        total: string;
        active: string;
        pendingApproval: string;
        rejected: string;
        suspended: string;
      }>();

    const active = toInt(raw?.active);
    return {
      total: toInt(raw?.total),
      active,
      pendingApproval: toInt(raw?.pendingApproval),
      rejected: toInt(raw?.rejected),
      suspended: toInt(raw?.suspended),
      approvedActiveCount: active,
    };
  }

  private async loadOrderFunnel(providerId: string) {
    const rows = await this.orderRepo
      .createQueryBuilder('o')
      .select('o.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('o.provider_id = :providerId', { providerId })
      .andWhere('o.status <> :draft', { draft: 'DRAFT' })
      .groupBy('o.status')
      .getRawMany<{ status: OrderStatus; count: string }>();

    const counts: Partial<Record<OrderStatus, number>> = {};
    for (const row of rows) {
      counts[row.status] = toInt(row.count);
    }
    return buildOrderFunnel(counts);
  }

  private async loadKpisAndFees(
    providerId: string,
    period: ResolvedDashboardPeriod,
  ): Promise<{ kpis: DashboardKpiSummary; currentPlatformFee: bigint }> {
    const [current, previous] = await Promise.all([
      this.loadPeriodAggregate(providerId, period.from, period.toExclusive),
      this.loadPeriodAggregate(
        providerId,
        period.previousFrom,
        period.previousToExclusive,
      ),
    ]);

    const currentAov = computeAverageBigInt(
      current.netRevenue,
      current.completedOrders,
    );
    const previousAov = computeAverageBigInt(
      previous.netRevenue,
      previous.completedOrders,
    );

    const kpis: DashboardKpiSummary = {
      netRevenue: {
        current: current.netRevenue.toString(),
        previous: previous.netRevenue.toString(),
        changePct: computeChangePct(current.netRevenue, previous.netRevenue),
      },
      paidOutRevenue: {
        current: current.paidOutRevenue.toString(),
        previous: previous.paidOutRevenue.toString(),
        changePct: computeChangePct(
          current.paidOutRevenue,
          previous.paidOutRevenue,
        ),
      },
      newOrders: {
        current: current.newOrders,
        previous: previous.newOrders,
        changePct: computeChangePct(current.newOrders, previous.newOrders),
      },
      completedOrders: {
        current: current.completedOrders,
        previous: previous.completedOrders,
        changePct: computeChangePct(
          current.completedOrders,
          previous.completedOrders,
        ),
      },
      averageOrderValue: {
        current: currentAov,
        previous: previousAov,
        changePct: computeChangePct(BigInt(currentAov), BigInt(previousAov)),
      },
      plantsCared: {
        current: current.plantsCared,
        previous: previous.plantsCared,
        changePct: computeChangePct(current.plantsCared, previous.plantsCared),
      },
      uniqueCustomers: {
        current: current.uniqueCustomers,
        previous: previous.uniqueCustomers,
        changePct: computeChangePct(
          current.uniqueCustomers,
          previous.uniqueCustomers,
        ),
      },
      returningCustomers: {
        current: current.returningCustomers,
        previous: previous.returningCustomers,
        changePct: computeChangePct(
          current.returningCustomers,
          previous.returningCustomers,
        ),
      },
      addonRevenue: {
        current: current.addonRevenue.toString(),
        previous: previous.addonRevenue.toString(),
        changePct: computeChangePct(
          current.addonRevenue,
          previous.addonRevenue,
        ),
      },
    };

    return { kpis, currentPlatformFee: current.platformFee };
  }

  private async loadPeriodAggregate(
    providerId: string,
    from: Date,
    toExclusive: Date,
  ): Promise<PeriodAggregateRaw> {
    const [revRaw, newRaw, completedRaw, customerRaw, addonRaw, platformFee] =
      await Promise.all([
        this.disbursementRepo
          .createQueryBuilder('d')
          .select('COALESCE(SUM(d.amount), 0)', 'netRevenue')
          .where('d.provider_id = :providerId', { providerId })
          .andWhere('d.type IN (:...types)', {
            types: [...PROVIDER_REVENUE_DISBURSEMENT_TYPES],
          })
          .andWhere('d.status <> :cancelled', { cancelled: 'CANCELLED' })
          .andWhere('d.created_at >= :from AND d.created_at < :to', {
            from,
            to: toExclusive,
          })
          .getRawOne<{ netRevenue: string }>(),
        this.orderRepo
          .createQueryBuilder('o')
          .select('COUNT(*)', 'newOrders')
          .addSelect('COALESCE(SUM(o.plant_count), 0)', 'plantsCared')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('o.status <> :draft', { draft: 'DRAFT' })
          .andWhere('o.created_at >= :from AND o.created_at < :to', {
            from,
            to: toExclusive,
          })
          .getRawOne<{ newOrders: string; plantsCared: string }>(),
        this.orderRepo
          .createQueryBuilder('o')
          .leftJoin(
            Disbursement,
            'dp',
            `dp.service_order_id = o.id AND dp.type = 'PAYOUT' AND dp.deleted_at IS NULL`,
          )
          .select('COUNT(DISTINCT o.id)', 'completedOrders')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('o.status = :completed', { completed: 'COMPLETED' })
          .andWhere(
            'COALESCE(o.abandoned_at, dp.created_at, o.updated_at) >= :from AND COALESCE(o.abandoned_at, dp.created_at, o.updated_at) < :to',
            { from, to: toExclusive },
          )
          .getRawOne<{ completedOrders: string }>(),
        this.orderRepo
          .createQueryBuilder('o')
          .select('COUNT(DISTINCT o.customer_id)', 'uniqueCustomers')
          .addSelect(
            `COUNT(DISTINCT o.customer_id) FILTER (WHERE (
            SELECT COUNT(*) FROM service_orders o2
            WHERE o2.provider_id = :providerId
              AND o2.customer_id = o.customer_id
              AND o2.deleted_at IS NULL
              AND (o2.paid_at IS NOT NULL OR o2.status = 'COMPLETED')
          ) >= 2)`,
            'returningCustomers',
          )
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('o.status <> :draft', { draft: 'DRAFT' })
          .andWhere('o.created_at >= :from AND o.created_at < :to', {
            from,
            to: toExclusive,
          })
          .getRawOne<{ uniqueCustomers: string; returningCustomers: string }>(),
        this.addonRepo
          .createQueryBuilder('a')
          .innerJoin(
            ServiceOrder,
            'o',
            'o.id = a.service_order_id AND o.deleted_at IS NULL',
          )
          .select('COALESCE(SUM(a.price), 0)', 'addonRevenue')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('a.status = :done', { done: 'DONE' })
          .andWhere('a.done_at >= :from AND a.done_at < :to', {
            from,
            to: toExclusive,
          })
          .getRawOne<{ addonRevenue: string }>(),
        this.loadPlatformFeeInPeriod(providerId, from, toExclusive),
      ]);

    const paidOutRaw = await this.disbursementRepo
      .createQueryBuilder('d')
      .select('COALESCE(SUM(d.amount), 0)', 'paidOutRevenue')
      .where('d.provider_id = :providerId', { providerId })
      .andWhere('d.type IN (:...types)', {
        types: [...PROVIDER_REVENUE_DISBURSEMENT_TYPES],
      })
      .andWhere('d.status = :paid', { paid: 'PAID' })
      .andWhere('d.paid_at >= :from AND d.paid_at < :to', {
        from,
        to: toExclusive,
      })
      .getRawOne<{ paidOutRevenue: string }>();

    return {
      netRevenue: toBigInt(revRaw?.netRevenue),
      paidOutRevenue: toBigInt(paidOutRaw?.paidOutRevenue),
      newOrders: toInt(newRaw?.newOrders),
      completedOrders: toInt(completedRaw?.completedOrders),
      plantsCared: toInt(newRaw?.plantsCared),
      uniqueCustomers: toInt(customerRaw?.uniqueCustomers),
      returningCustomers: toInt(customerRaw?.returningCustomers),
      addonRevenue: toBigInt(addonRaw?.addonRevenue),
      platformFee,
    };
  }

  private async loadPlatformFeeInPeriod(
    providerId: string,
    from: Date,
    toExclusive: Date,
  ): Promise<bigint> {
    const raw = await this.paymentComponentRepo
      .createQueryBuilder('pc')
      .innerJoin(
        ServiceOrder,
        'o',
        'o.id = pc.service_order_id AND o.deleted_at IS NULL',
      )
      .leftJoin(
        Disbursement,
        'dp',
        `dp.service_order_id = o.id AND dp.type = 'PAYOUT' AND dp.deleted_at IS NULL`,
      )
      .select('COALESCE(SUM(pc.provider_fee), 0)', 'sum')
      .where('o.provider_id = :providerId', { providerId })
      .andWhere('o.status = :completed', { completed: 'COMPLETED' })
      .andWhere(
        'COALESCE(o.abandoned_at, dp.created_at, o.updated_at) >= :from AND COALESCE(o.abandoned_at, dp.created_at, o.updated_at) < :to',
        { from, to: toExclusive },
      )
      .getRawOne<{ sum: string }>();

    return toBigInt(raw?.sum);
  }

  private async loadTimeSeries(
    providerId: string,
    period: ResolvedDashboardPeriod,
  ): Promise<DashboardChartPoint[]> {
    const buckets = buildTimeBuckets(period);
    const pointMap = new Map<string, DashboardChartPoint>();
    for (const item of buckets) {
      pointMap.set(item.bucket, {
        bucket: item.bucket,
        label: item.label,
        netRevenue: '0',
        paidOut: '0',
        newOrders: 0,
        completedOrders: 0,
        cancelledOrders: 0,
        plantsCared: 0,
      });
    }

    const from = period.from;
    const toExclusive = period.toExclusive;
    const revBucket = sqlBucketExpression('d.created_at', period.granularity);
    const paidBucket = sqlBucketExpression('d.paid_at', period.granularity);
    const orderBucket = sqlBucketExpression('o.created_at', period.granularity);
    const completedTs = 'COALESCE(o.abandoned_at, dp.created_at, o.updated_at)';
    const completedBucket = sqlBucketExpression(
      completedTs,
      period.granularity,
    );
    const cancelTs = 'COALESCE(o.cancelled_at, o.updated_at)';
    const cancelBucket = sqlBucketExpression(cancelTs, period.granularity);

    const [revRows, paidRows, newRows, completedRows, cancelRows] =
      await Promise.all([
        this.disbursementRepo
          .createQueryBuilder('d')
          .select(revBucket, 'bucket')
          .addSelect('COALESCE(SUM(d.amount), 0)', 'amount')
          .where('d.provider_id = :providerId', { providerId })
          .andWhere('d.type IN (:...types)', {
            types: [...PROVIDER_REVENUE_DISBURSEMENT_TYPES],
          })
          .andWhere('d.status <> :cancelled', { cancelled: 'CANCELLED' })
          .andWhere('d.created_at >= :from AND d.created_at < :to', {
            from,
            to: toExclusive,
          })
          .groupBy(revBucket)
          .getRawMany<{ bucket: string; amount: string }>(),
        this.disbursementRepo
          .createQueryBuilder('d')
          .select(paidBucket, 'bucket')
          .addSelect('COALESCE(SUM(d.amount), 0)', 'amount')
          .where('d.provider_id = :providerId', { providerId })
          .andWhere('d.type IN (:...types)', {
            types: [...PROVIDER_REVENUE_DISBURSEMENT_TYPES],
          })
          .andWhere('d.status = :paid', { paid: 'PAID' })
          .andWhere('d.paid_at >= :from AND d.paid_at < :to', {
            from,
            to: toExclusive,
          })
          .groupBy(paidBucket)
          .getRawMany<{ bucket: string; amount: string }>(),
        this.orderRepo
          .createQueryBuilder('o')
          .select(orderBucket, 'bucket')
          .addSelect('COUNT(*)', 'count')
          .addSelect('COALESCE(SUM(o.plant_count), 0)', 'plants')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('o.status <> :draft', { draft: 'DRAFT' })
          .andWhere('o.created_at >= :from AND o.created_at < :to', {
            from,
            to: toExclusive,
          })
          .groupBy(orderBucket)
          .getRawMany<{ bucket: string; count: string; plants: string }>(),
        this.orderRepo
          .createQueryBuilder('o')
          .leftJoin(
            Disbursement,
            'dp',
            `dp.service_order_id = o.id AND dp.type = 'PAYOUT' AND dp.deleted_at IS NULL`,
          )
          .select(completedBucket, 'bucket')
          .addSelect('COUNT(DISTINCT o.id)', 'count')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('o.status = :completed', { completed: 'COMPLETED' })
          .andWhere(`${completedTs} >= :from AND ${completedTs} < :to`, {
            from,
            to: toExclusive,
          })
          .groupBy(completedBucket)
          .getRawMany<{ bucket: string; count: string }>(),
        this.orderRepo
          .createQueryBuilder('o')
          .select(cancelBucket, 'bucket')
          .addSelect('COUNT(*)', 'count')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('o.status IN (:...closed)', {
            closed: [...CLOSED_UNSUCCESSFUL_STATUSES],
          })
          .andWhere(`${cancelTs} >= :from AND ${cancelTs} < :to`, {
            from,
            to: toExclusive,
          })
          .groupBy(cancelBucket)
          .getRawMany<{ bucket: string; count: string }>(),
      ]);

    for (const row of revRows) {
      const point = pointMap.get(row.bucket);
      if (point) point.netRevenue = toBigInt(row.amount).toString();
    }
    for (const row of paidRows) {
      const point = pointMap.get(row.bucket);
      if (point) point.paidOut = toBigInt(row.amount).toString();
    }
    for (const row of newRows) {
      const point = pointMap.get(row.bucket);
      if (point) {
        point.newOrders = toInt(row.count);
        point.plantsCared = toInt(row.plants);
      }
    }
    for (const row of completedRows) {
      const point = pointMap.get(row.bucket);
      if (point) point.completedOrders = toInt(row.count);
    }
    for (const row of cancelRows) {
      const point = pointMap.get(row.bucket);
      if (point) point.cancelledOrders = toInt(row.count);
    }

    return buckets.map((b) => pointMap.get(b.bucket)!);
  }

  private async loadFinanceSummary(
    providerId: string,
    period: ResolvedDashboardPeriod,
    now: Date,
  ): Promise<DashboardFinanceSummary> {
    const [disbRaw, lockedRaw, compRaw, pendingDepositRaw, escrowOrders] =
      await Promise.all([
        this.disbursementRepo
          .createQueryBuilder('d')
          .select(
            `COALESCE(SUM(d.amount) FILTER (WHERE d.type IN (:...revTypes) AND d.status = 'PENDING'), 0)`,
            'pendingPayout',
          )
          .addSelect(
            `COALESCE(SUM(d.amount) FILTER (WHERE d.type IN (:...revTypes) AND d.status = 'PENDING' AND d.eligible_at <= :now AND d.hold_reason IS NULL), 0)`,
            'eligiblePayout',
          )
          .addSelect(
            `COALESCE(SUM(d.amount) FILTER (WHERE d.type IN (:...revTypes) AND d.status = 'PENDING' AND d.eligible_at > :now AND d.hold_reason IS NULL), 0)`,
            'holdingPayout',
          )
          .addSelect(
            `COALESCE(SUM(d.amount) FILTER (WHERE d.type IN (:...revTypes) AND d.status = 'PENDING' AND d.hold_reason IS NOT NULL), 0)`,
            'onHoldByComplaint',
          )
          .addSelect(
            `COALESCE(SUM(d.amount) FILTER (WHERE d.type IN (:...revTypes) AND d.status = 'PAID' AND d.paid_at >= :from AND d.paid_at < :to), 0)`,
            'paidOutInPeriod',
          )
          .addSelect(
            `COALESCE(SUM(d.amount) FILTER (WHERE d.type IN (:...revTypes) AND d.status = 'PAID'), 0)`,
            'totalPaidOutAllTime',
          )
          .addSelect(
            `COALESCE(SUM(d.amount) FILTER (WHERE d.type IN (:...returnTypes) AND d.status = 'PENDING'), 0)`,
            'pendingSecurityReturn',
          )
          .where('d.provider_id = :providerId', { providerId })
          .setParameters({
            revTypes: [...PROVIDER_REVENUE_DISBURSEMENT_TYPES],
            returnTypes: [...PROVIDER_RETURN_DISBURSEMENT_TYPES],
            now,
            from: period.from,
            to: period.toExclusive,
          })
          .getRawOne<{
            pendingPayout: string;
            eligiblePayout: string;
            holdingPayout: string;
            onHoldByComplaint: string;
            paidOutInPeriod: string;
            totalPaidOutAllTime: string;
            pendingSecurityReturn: string;
          }>(),
        this.escrowLedgerRepo
          .createQueryBuilder('el')
          .innerJoin(
            ServiceOrder,
            'o',
            'o.id = el.service_order_id AND o.deleted_at IS NULL',
          )
          .select('COALESCE(SUM(el.amount), 0)', 'sum')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('el.book = :book', { book: 'SECURITY' })
          .getRawOne<{ sum: string }>(),
        this.escrowLedgerRepo
          .createQueryBuilder('el')
          .innerJoin(
            ServiceOrder,
            'o',
            'o.id = el.service_order_id AND o.deleted_at IS NULL',
          )
          .select('COALESCE(SUM(el.amount), 0)', 'sum')
          .where('o.provider_id = :providerId', { providerId })
          .andWhere('el.book = :book', { book: 'SECURITY' })
          .andWhere('el.entry_type = :entryType', { entryType: 'COMPENSATION' })
          .andWhere('el.created_at >= :from AND el.created_at < :to', {
            from: period.from,
            to: period.toExclusive,
          })
          .getRawOne<{ sum: string }>(),
        this.securityDepositRepo
          .createQueryBuilder('sd')
          .select('COALESCE(SUM(sd.amount), 0)', 'amount')
          .addSelect('COUNT(*)', 'count')
          .where('sd.provider_id = :providerId', { providerId })
          .andWhere('sd.status = :status', { status: 'PENDING' })
          .andWhere('sd.due_at > :now', { now })
          .getRawOne<{ amount: string; count: string }>(),
        this.orderRepo.find({
          where: {
            providerId,
            status: In([...IN_ESCROW_ORDER_STATUSES]),
          },
          select: {
            id: true,
            finalTotal: true,
            provisionalTotal: true,
            pickupFeeSnapshot: true,
          },
        }),
      ]);

    const paidAddonsByOrderId = new Map<string, AddonLine[]>();
    if (escrowOrders.length > 0) {
      const addonComponents = await this.paymentComponentRepo.find({
        where: {
          serviceOrderId: In(escrowOrders.map((o) => o.id)),
          componentType: 'ADD_ON',
          status: 'PAID',
        },
        select: {
          serviceOrderId: true,
          amount: true,
          customerFee: true,
        },
      });
      for (const component of addonComponents) {
        const list = paidAddonsByOrderId.get(component.serviceOrderId) ?? [];
        list.push({
          amount: toBigInt(component.amount),
          customerFee: toBigInt(component.customerFee),
        });
        paidAddonsByOrderId.set(component.serviceOrderId, list);
      }
    }

    const estimatedInEscrow = computeEstimatedEscrowEarnings(
      escrowOrders,
      paidAddonsByOrderId,
    );
    const lockedSum = toBigInt(lockedRaw?.sum);
    const compSum = toBigInt(compRaw?.sum);

    return {
      pendingPayout: toBigInt(disbRaw?.pendingPayout).toString(),
      eligiblePayout: toBigInt(disbRaw?.eligiblePayout).toString(),
      holdingPayout: toBigInt(disbRaw?.holdingPayout).toString(),
      onHoldByComplaint: toBigInt(disbRaw?.onHoldByComplaint).toString(),
      estimatedInEscrow,
      paidOutInPeriod: toBigInt(disbRaw?.paidOutInPeriod).toString(),
      totalPaidOutAllTime: toBigInt(disbRaw?.totalPaidOutAllTime).toString(),
      platformFeeInPeriod: '0',
      pendingDepositToPay: toBigInt(pendingDepositRaw?.amount).toString(),
      pendingDepositCount: toInt(pendingDepositRaw?.count),
      currentlyLockedDeposit: (lockedSum > 0n ? lockedSum : 0n).toString(),
      pendingSecurityReturn: toBigInt(
        disbRaw?.pendingSecurityReturn,
      ).toString(),
      totalCompensationInPeriod: (compSum < 0n ? -compSum : compSum).toString(),
    };
  }

  private async loadDisbursementHistory(
    providerId: string,
    query: QueryDashboardFinanceDto,
    page: number,
    limit: number,
  ): Promise<{
    data: DashboardDisbursementItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    const allowedTypes = query.type
      ? [query.type]
      : [...PROVIDER_DISBURSEMENT_FILTER_TYPES];

    const qb = this.disbursementRepo
      .createQueryBuilder('d')
      .leftJoin('d.serviceOrder', 'o')
      .select([
        'd.id',
        'd.serviceOrderId',
        'd.type',
        'd.amount',
        'd.status',
        'd.holdReason',
        'd.eligibleAt',
        'd.paidAt',
        'd.paidSource',
        'd.receiptUrl',
        'd.createdAt',
        'o.orderCode',
      ])
      .where('d.provider_id = :providerId', { providerId })
      .andWhere('d.type IN (:...types)', { types: allowedTypes })
      .orderBy('d.createdAt', 'DESC')
      .addOrderBy('d.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('d.status = :status', { status: query.status });
    }

    const [rows, total] = await qb.getManyAndCount();
    const data: DashboardDisbursementItem[] = rows.map((row) => ({
      id: row.id,
      serviceOrderId: row.serviceOrderId,
      orderCode: row.serviceOrder?.orderCode ?? null,
      type: row.type as ProviderDisbursementFilterType,
      amount: row.amount,
      status: row.status,
      holdReason: row.holdReason,
      eligibleAt: row.eligibleAt,
      paidAt: row.paidAt,
      paidSource: row.paidSource,
      receiptUrl: row.receiptUrl,
      createdAt: row.createdAt,
    }));

    return { data, total, page, limit };
  }

  private async loadChatStats(
    providerId: string,
    accountId: string,
  ): Promise<ChatStatsResult> {
    const raw = await this.conversationRepo
      .createQueryBuilder('c')
      .select(`COUNT(*) FILTER (WHERE c.status = 'OPEN')`, 'openConversations')
      .addSelect('COALESCE(SUM(c.provider_unread_count), 0)', 'unreadMessages')
      .addSelect(
        `COUNT(*) FILTER (WHERE c.status = 'OPEN' AND c.last_message_sender_account_id IS NOT NULL AND c.last_message_sender_account_id <> :accountId)`,
        'awaitingReply',
      )
      .where('c.provider_id = :providerId', { providerId })
      .setParameter('accountId', accountId)
      .getRawOne<{
        openConversations: string;
        unreadMessages: string;
        awaitingReply: string;
      }>();

    return {
      openConversations: toInt(raw?.openConversations),
      unreadMessages: toInt(raw?.unreadMessages),
      conversationsAwaitingReply: toInt(raw?.awaitingReply),
    };
  }

  private async loadPerformanceSummary(
    profile: ProviderProfile,
    accountId: string,
    period: ResolvedDashboardPeriod,
  ) {
    const from = period.from;
    const toExclusive = period.toExclusive;

    const [orderStats, reportStats, missStats, chat] = await Promise.all([
      this.orderRepo
        .createQueryBuilder('o')
        .select(
          `COUNT(*) FILTER (WHERE o.status NOT IN ('DRAFT','PENDING_PROVIDER','REJECTED','EXPIRED') AND o.cancel_code IS DISTINCT FROM 'CUSTOMER_WITHDREW')`,
          'acceptedCount',
        )
        .addSelect(
          `COUNT(*) FILTER (WHERE o.status IN ('REJECTED','EXPIRED'))`,
          'rejectedOrExpiredCount',
        )
        .addSelect(
          `COUNT(*) FILTER (WHERE o.status = 'COMPLETED')`,
          'completedCount',
        )
        .addSelect(
          `COUNT(*) FILTER (WHERE o.status = 'CANCELLED' AND o.cancel_code IN (:...faultCodes))`,
          'providerCancelCount',
        )
        .addSelect(
          `COUNT(*) FILTER (WHERE o.status IN ('COMPLETED','CANCELLED'))`,
          'finishedCount',
        )
        .where('o.provider_id = :providerId', { providerId: profile.id })
        .andWhere('o.status <> :draft', { draft: 'DRAFT' })
        .andWhere('o.created_at >= :from AND o.created_at < :to', {
          from,
          to: toExclusive,
        })
        .setParameter('faultCodes', [...PROVIDER_FAULT_CANCEL_CODES])
        .getRawOne<{
          acceptedCount: string;
          rejectedOrExpiredCount: string;
          completedCount: string;
          providerCancelCount: string;
          finishedCount: string;
        }>(),
      this.careReportRepo
        .createQueryBuilder('r')
        .innerJoin(
          ServiceOrder,
          'o',
          'o.id = r.service_order_id AND o.deleted_at IS NULL',
        )
        .select('COUNT(*)', 'totalReports')
        .addSelect(`COUNT(*) FILTER (WHERE r.is_late = false)`, 'onTimeReports')
        .where('o.provider_id = :providerId', { providerId: profile.id })
        .andWhere('r.submitted_at >= :from AND r.submitted_at < :to', {
          from,
          to: toExclusive,
        })
        .getRawOne<{ totalReports: string; onTimeReports: string }>(),
      this.careReportMissRepo
        .createQueryBuilder('m')
        .innerJoin(
          ServiceOrder,
          'o',
          'o.id = m.service_order_id AND o.deleted_at IS NULL',
        )
        .select('COUNT(*)', 'missedCount')
        .where('o.provider_id = :providerId', { providerId: profile.id })
        .andWhere('m.window_closed_at >= :from AND m.window_closed_at < :to', {
          from,
          to: toExclusive,
        })
        .getRawOne<{ missedCount: string }>(),
      this.loadChatStats(profile.id, accountId),
    ]);

    const acceptedCount = toInt(orderStats?.acceptedCount);
    const rejectedOrExpiredCount = toInt(orderStats?.rejectedOrExpiredCount);
    const completedCount = toInt(orderStats?.completedCount);
    const providerCancelCount = toInt(orderStats?.providerCancelCount);
    const finishedCount = toInt(orderStats?.finishedCount);

    const onTimeReports = toInt(reportStats?.onTimeReports);
    const totalReports = toInt(reportStats?.totalReports);
    const missedReports = toInt(missStats?.missedCount);

    return evaluateAccountHealth({
      ratingAvg: profile.ratingAvg !== null ? Number(profile.ratingAvg) : null,
      acceptanceRatePct: computeRatePct(
        acceptedCount,
        acceptedCount + rejectedOrExpiredCount,
      ),
      completionRatePct: computeRatePct(completedCount, finishedCount),
      reportOnTimeRatePct: computeRatePct(
        onTimeReports,
        totalReports + missedReports,
      ),
      providerCancellationRatePct: computeRatePct(
        providerCancelCount,
        acceptedCount,
      ),
      violations: {
        cancelledOrderCount: profile.cancelledOrderCount,
        lateReturnCount: profile.lateReturnCount,
        missedReportCount: profile.missedReportCount,
        faultVerdictCount: profile.faultVerdictCount,
      },
      chat,
    });
  }

  private async loadPackagePerformance(
    providerId: string,
    period: ResolvedDashboardPeriod,
    topLimit: number,
  ): Promise<DashboardPackageMetric[]> {
    const packages = await this.packageRepo.find({
      where: { providerId },
      withDeleted: true,
    });
    if (packages.length === 0) {
      return [];
    }

    const orderRows = await this.orderRepo
      .createQueryBuilder('o')
      .leftJoin(
        Disbursement,
        'dp',
        `dp.service_order_id = o.id AND dp.type = 'PAYOUT' AND dp.status <> 'CANCELLED' AND dp.deleted_at IS NULL`,
      )
      .select('o.service_package_id', 'packageId')
      .addSelect('COUNT(DISTINCT o.id)', 'orderCount')
      .addSelect(
        `COUNT(DISTINCT o.id) FILTER (WHERE o.status = 'COMPLETED')`,
        'completedCount',
      )
      .addSelect(
        `COUNT(DISTINCT o.id) FILTER (WHERE o.status IN (:...activeStatuses))`,
        'activeCount',
      )
      .addSelect('COALESCE(SUM(o.plant_count), 0)', 'totalPlants')
      .addSelect(
        `COALESCE(SUM(COALESCE(o.final_total, o.provisional_total)) FILTER (WHERE o.status NOT IN (:...closedStatuses)), 0)`,
        'grossRevenue',
      )
      .addSelect('COALESCE(SUM(dp.amount), 0)', 'netRevenue')
      .where('o.provider_id = :providerId', { providerId })
      .andWhere('o.status <> :draft', { draft: 'DRAFT' })
      .andWhere('o.created_at >= :from AND o.created_at < :to', {
        from: period.from,
        to: period.toExclusive,
      })
      .setParameters({
        activeStatuses: [...ACTIVE_ORDER_STATUSES],
        closedStatuses: [...CLOSED_UNSUCCESSFUL_STATUSES],
      })
      .groupBy('o.service_package_id')
      .getRawMany<{
        packageId: string;
        orderCount: string;
        completedCount: string;
        activeCount: string;
        totalPlants: string;
        grossRevenue: string;
        netRevenue: string;
      }>();

    const statsByPkgId = new Map(orderRows.map((row) => [row.packageId, row]));

    const metrics: DashboardPackageMetric[] = packages.map((pkg) => {
      const stat = statsByPkgId.get(pkg.id);
      return {
        packageId: pkg.id,
        name: pkg.name,
        basePrice: pkg.basePrice,
        durationDays: pkg.durationDays,
        isActive: pkg.isActive,
        approvalStatus: pkg.approvalStatus,
        isDeleted: pkg.deletedAt !== null,
        orderCount: toInt(stat?.orderCount),
        completedCount: toInt(stat?.completedCount),
        activeCount: toInt(stat?.activeCount),
        totalPlants: toInt(stat?.totalPlants),
        grossRevenue: toBigInt(stat?.grossRevenue).toString(),
        netRevenue: toBigInt(stat?.netRevenue).toString(),
      };
    });

    metrics.sort((a, b) => {
      const revDiff = toBigInt(b.netRevenue) - toBigInt(a.netRevenue);
      if (revDiff !== 0n) return revDiff > 0n ? 1 : -1;
      const grossDiff = toBigInt(b.grossRevenue) - toBigInt(a.grossRevenue);
      if (grossDiff !== 0n) return grossDiff > 0n ? 1 : -1;
      if (b.orderCount !== a.orderCount) return b.orderCount - a.orderCount;
      return a.name.localeCompare(b.name);
    });

    return metrics.slice(0, topLimit);
  }

  private async buildTasksAndSchedule(
    providerId: string,
    now: Date,
  ): Promise<{
    tasks: DashboardTaskItem[];
    categoryCounts: Record<DashboardTaskItemCategory, number>;
    schedule: DashboardScheduleSummary;
  }> {
    const activeOrders = await this.orderRepo
      .createQueryBuilder('o')
      .leftJoin('o.customer', 'customer')
      .leftJoin('customer.account', 'account')
      .leftJoin('o.servicePackage', 'servicePackage')
      .select([
        'o.id',
        'o.orderCode',
        'o.status',
        'o.servicePackageId',
        'o.plantCount',
        'o.durationDaysSnapshot',
        'o.reportFrequencySnapshot',
        'o.packageSnapshot',
        'o.providerRespondDueAt',
        'o.agreementDueAt',
        'o.paymentDueAt',
        'o.scheduledPickupAt',
        'o.careStartedAt',
        'o.careDueAt',
        'o.serviceEndAt',
        'o.returnDueAt',
        'o.customerAbsentCount',
        'o.absentReportedAt',
        'o.redeliveryAt',
        'o.abandonReviewAt',
        'o.abandonedAt',
        'o.plantHoldUntil',
        'o.plantsCollectedAt',
        'customer.id',
        'account.fullName',
        'servicePackage.id',
        'servicePackage.name',
      ])
      .where('o.provider_id = :providerId', { providerId })
      .andWhere(
        `(o.status IN (:...activeStatuses) OR (o.status = 'COMPLETED' AND o.abandoned_at IS NOT NULL AND o.plants_collected_at IS NULL))`,
        { activeStatuses: [...ACTIVE_ORDER_STATUSES] },
      )
      .getMany();

    if (activeOrders.length === 0) {
      return {
        tasks: [],
        categoryCounts: countTasksByCategory([]),
        schedule: {
          pickupsToday: 0,
          pickupsNext7Days: 0,
          returnsDueToday: 0,
          returnsDueNext7Days: 0,
          upcomingPickups: [],
          upcomingReturns: [],
        },
      };
    }

    const orderIds = activeOrders.map((o) => o.id);
    const agreementOrderIds = activeOrders
      .filter((o) => o.status === 'AGREEMENT_PENDING')
      .map((o) => o.id);
    const depositOrderIds = activeOrders
      .filter((o) => o.status === 'HANDOVER_AWAITING_CONFIRM')
      .map((o) => o.id);
    const disputeOrderIds = activeOrders
      .filter((o) => o.status === 'DISPUTED')
      .map((o) => o.id);
    const inCareOrderIds = activeOrders
      .filter((o) => o.status === 'IN_CARE')
      .map((o) => o.id);
    const feedbackOrderIds = activeOrders
      .filter(
        (o) => o.status === 'IN_CARE' || o.status === 'RETURN_IN_PROGRESS',
      )
      .map((o) => o.id);
    const deletedPkgIds = activeOrders
      .filter((o) => !o.servicePackage)
      .map((o) => o.servicePackageId);

    const [
      deletedPackages,
      agreements,
      inHandovers,
      outHandovers,
      deposits,
      disputes,
      openAddons,
      submittedReports,
      pendingFeedbacks,
    ] = await Promise.all([
      deletedPkgIds.length > 0
        ? this.packageRepo.find({
            where: { id: In(deletedPkgIds) },
            select: { id: true, name: true },
            withDeleted: true,
          })
        : Promise.resolve([]),
      agreementOrderIds.length > 0
        ? this.agreementRepo.find({
            where: { serviceOrderId: In(agreementOrderIds) },
            select: { id: true, serviceOrderId: true },
          })
        : Promise.resolve([]),
      this.handoverRepo
        .createQueryBuilder('h')
        .select('h.service_order_id', 'serviceOrderId')
        .addSelect('h.status', 'status')
        .addSelect('h.customer_confirm_due_at', 'customerConfirmDueAt')
        .distinctOn(['h.service_order_id'])
        .where('h.service_order_id IN (:...orderIds)', { orderIds })
        .andWhere('h.handover_type = :type', { type: 'IN' })
        .orderBy('h.service_order_id')
        .addOrderBy('h.created_at', 'DESC')
        .getRawMany<{
          serviceOrderId: string;
          status: Handover['status'];
          customerConfirmDueAt: Date | null;
        }>(),
      this.handoverRepo
        .createQueryBuilder('h')
        .select('h.service_order_id', 'serviceOrderId')
        .addSelect('h.status', 'status')
        .addSelect('h.customer_confirm_due_at', 'customerConfirmDueAt')
        .distinctOn(['h.service_order_id'])
        .where('h.service_order_id IN (:...orderIds)', { orderIds })
        .andWhere('h.handover_type = :type', { type: 'OUT' })
        .andWhere('h.status <> :cancelled', { cancelled: 'CANCELLED' })
        .orderBy('h.service_order_id')
        .addOrderBy('h.created_at', 'DESC')
        .getRawMany<{
          serviceOrderId: string;
          status: Handover['status'];
          customerConfirmDueAt: Date | null;
        }>(),
      depositOrderIds.length > 0
        ? this.securityDepositRepo.find({
            where: { serviceOrderId: In(depositOrderIds), status: 'PENDING' },
            select: {
              serviceOrderId: true,
              status: true,
              dueAt: true,
            },
          })
        : Promise.resolve([]),
      disputeOrderIds.length > 0
        ? this.disputeRepo.find({
            where: { serviceOrderId: In(disputeOrderIds) },
            select: {
              serviceOrderId: true,
              status: true,
              negotiationDueAt: true,
              adminDueAt: true,
            },
          })
        : Promise.resolve([]),
      this.addonRepo.find({
        where: {
          serviceOrderId: In(orderIds),
          status: In([...ADDON_OPEN_STATUSES]),
        },
        select: {
          id: true,
          serviceOrderId: true,
          title: true,
          status: true,
          respondDueAt: true,
          paymentDueAt: true,
        },
        order: { createdAt: 'ASC', id: 'ASC' },
      }),
      inCareOrderIds.length > 0
        ? this.careReportRepo.find({
            where: { serviceOrderId: In(inCareOrderIds) },
            select: { serviceOrderId: true, periodIndex: true },
          })
        : Promise.resolve([]),
      feedbackOrderIds.length > 0
        ? this.careReportFeedbackRepo
            .createQueryBuilder('f')
            .select([
              'f.id',
              'f.serviceOrderId',
              'f.periodIndex',
              'f.replyDueAt',
            ])
            .where('f.service_order_id IN (:...feedbackOrderIds)', {
              feedbackOrderIds,
            })
            .andWhere('f.replied_at IS NULL')
            .andWhere('f.reply_due_at >= :now', { now })
            .orderBy('f.replyDueAt', 'ASC')
            .getMany()
        : Promise.resolve([]),
    ]);

    const signatures =
      agreements.length > 0
        ? await this.signatureRepo.find({
            where: {
              agreementId: In(agreements.map((a) => a.id)),
              signPhase: 'ONLINE',
            },
            select: { agreementId: true, signerRole: true },
          })
        : [];

    const deletedPkgNameById = new Map(
      deletedPackages.map((p) => [p.id, p.name]),
    );
    const agreementOrderById = new Map(
      agreements.map((a) => [a.id, a.serviceOrderId]),
    );
    const signedRolesByOrderId = new Map<string, NextActionRole[]>();
    for (const sig of signatures) {
      const orderId = agreementOrderById.get(sig.agreementId);
      if (!orderId) continue;
      const list = signedRolesByOrderId.get(orderId) ?? [];
      list.push(sig.signerRole);
      signedRolesByOrderId.set(orderId, list);
    }

    const inHandoverByOrderId = new Map(
      inHandovers.map((h) => [h.serviceOrderId, h]),
    );
    const outHandoverByOrderId = new Map(
      outHandovers.map((h) => [h.serviceOrderId, h]),
    );
    const depositByOrderId = new Map(
      deposits.map((d) => [d.serviceOrderId, d]),
    );
    const disputeByOrderId = new Map(
      disputes.map((d) => [d.serviceOrderId, d]),
    );

    const addonsByOrderId = new Map<string, AddonProposal[]>();
    for (const addon of openAddons) {
      const list = addonsByOrderId.get(addon.serviceOrderId) ?? [];
      list.push(addon);
      addonsByOrderId.set(addon.serviceOrderId, list);
    }

    const reportPeriodsByOrderId = new Map<string, number[]>();
    for (const report of submittedReports) {
      const list = reportPeriodsByOrderId.get(report.serviceOrderId) ?? [];
      list.push(report.periodIndex);
      reportPeriodsByOrderId.set(report.serviceOrderId, list);
    }

    const orderMetaById = new Map<string, TaskOrderMeta>();
    const openBeforeMs = handoverOpenBeforeMs(this.config);
    const tasks: DashboardTaskItem[] = [];
    const ordersWithPrimaryAddonTask = new Set<string>();
    const ordersWithPrimaryReportTask = new Set<string>();

    for (const order of activeOrders) {
      const meta: TaskOrderMeta = {
        id: order.id,
        orderCode: order.orderCode,
        status: order.status,
        customerName: order.customer?.account?.fullName ?? null,
        packageName:
          order.servicePackage?.name ??
          deletedPkgNameById.get(order.servicePackageId) ??
          null,
        plantCount: order.plantCount,
      };
      orderMetaById.set(order.id, meta);

      const inHandover = inHandoverByOrderId.get(order.id) ?? null;
      const outHandover = outHandoverByOrderId.get(order.id) ?? null;
      const securityDeposit = depositByOrderId.get(order.id) ?? null;
      const dispute = disputeByOrderId.get(order.id) ?? null;
      const orderAddons = addonsByOrderId.get(order.id) ?? [];
      const submittedPeriods = reportPeriodsByOrderId.get(order.id) ?? [];

      const reportPeriods =
        order.packageSnapshot &&
        order.careStartedAt &&
        order.reportFrequencySnapshot > 0
          ? reportPeriodStates({
              durationDays: order.durationDaysSnapshot,
              reportFrequencyDays: order.reportFrequencySnapshot,
              careStartedAt: order.careStartedAt,
              serviceEndAt: order.serviceEndAt,
              orderStatus: order.status,
              submittedPeriods,
              now,
            })
          : null;

      const nextAction: NextAction | null = buildNextAction(
        {
          order,
          signedRoles: signedRolesByOrderId.get(order.id) ?? [],
          inHandover: inHandover
            ? {
                status: inHandover.status,
                customerConfirmDueAt: inHandover.customerConfirmDueAt,
                // Không gọi DB từng đơn trong dashboard; giữ mặc định an toàn.
                keepsPickupFee: false,
              }
            : null,
          securityDepositDueAt:
            securityDeposit?.status === 'PENDING'
              ? securityDeposit.dueAt
              : null,
          handoverOpenFrom: handoverOpenFrom(
            order.scheduledPickupAt,
            openBeforeMs,
          ),
          outHandover: outHandover
            ? {
                status: outHandover.status,
                customerConfirmDueAt: outHandover.customerConfirmDueAt,
              }
            : null,
          dispute: dispute
            ? {
                status: dispute.status,
                negotiationDueAt: dispute.negotiationDueAt,
                adminDueAt: dispute.adminDueAt,
              }
            : null,
          addons: orderAddons.map((addon) => ({
            title: addon.title,
            status: addon.status,
            respondDueAt: addon.respondDueAt,
            paymentDueAt: addon.paymentDueAt,
          })),
          reportPeriods,
        },
        'PROVIDER',
        now,
      );

      const overdue = isOrderOverdue(
        {
          ...order,
          inHandover,
          outHandover,
          securityDeposit,
          dispute,
        },
        now,
      );

      const task = classifyOrderTask(meta, nextAction, overdue, now);
      if (task) {
        tasks.push(task);
        if (task.category === 'ADDON') {
          ordersWithPrimaryAddonTask.add(order.id);
        }
        if (task.category === 'CARE_REPORT') {
          ordersWithPrimaryReportTask.add(order.id);
        }
      }

      // Đơn cũ (packageSnapshot === null): fallback bằng computeCareReportSchedule.
      if (
        !order.packageSnapshot &&
        order.status === 'IN_CARE' &&
        !ordersWithPrimaryReportTask.has(order.id)
      ) {
        const legacy = computeCareReportSchedule({
          status: order.status,
          careStartedAt: order.careStartedAt,
          careDueAt: order.careDueAt,
          reportFrequencyDays: order.reportFrequencySnapshot,
          submittedCount: submittedPeriods.length,
          serviceEndAt: order.serviceEndAt,
          now,
        });
        if (legacy && legacy.isReportOverdue) {
          tasks.push({
            id: `order:${order.id}:LEGACY_REPORT_OVERDUE`,
            category: 'CARE_REPORT',
            actionCode: 'SUBMIT_CARE_REPORT',
            severity: 'CRITICAL',
            isOverdue: true,
            message: `Đang trễ hạn báo cáo chăm sóc (${legacy.submittedCount}/${legacy.expectedCount} kỳ).`,
            dueAt: legacy.nextReportDueAt,
            onTimeout: null,
            orderId: order.id,
            orderCode: order.orderCode,
            orderStatus: order.status,
            customerName: meta.customerName,
            packageName: meta.packageName,
            plantCount: meta.plantCount,
          });
        }
      }
    }

    // Add-on PAID chưa báo xong (tránh trùng nếu buildNextAction đã sinh COMPLETE_ADDON cho add-on PAID đầu tiên của đơn).
    const skippedFirstPaidAddonForOrder = new Set<string>();
    for (const addon of openAddons) {
      if (addon.status !== 'PAID') continue;
      if (
        ordersWithPrimaryAddonTask.has(addon.serviceOrderId) &&
        !skippedFirstPaidAddonForOrder.has(addon.serviceOrderId)
      ) {
        skippedFirstPaidAddonForOrder.add(addon.serviceOrderId);
        continue;
      }
      const meta = orderMetaById.get(addon.serviceOrderId);
      if (meta) {
        tasks.push(buildAddonTask(meta, addon, now));
      }
    }

    // Phản ánh báo cáo kỳ chờ vườn trả lời.
    for (const feedback of pendingFeedbacks) {
      const meta = orderMetaById.get(feedback.serviceOrderId);
      if (meta) {
        tasks.push(buildFeedbackTask(meta, feedback, now));
      }
    }

    const sortedTasks = sortDashboardTasks(tasks);
    const categoryCounts = countTasksByCategory(sortedTasks);
    const schedule = this.buildScheduleSummary(
      activeOrders,
      orderMetaById,
      now,
    );

    return {
      tasks: sortedTasks,
      categoryCounts,
      schedule,
    };
  }

  private buildScheduleSummary(
    activeOrders: ServiceOrder[],
    metaByOrderId: Map<string, TaskOrderMeta>,
    now: Date,
  ): DashboardScheduleSummary {
    const todayKey = vnDateKey(now);
    const todayStart = vnDateStartUtc(todayKey);
    const tomorrowStart = new Date(todayStart.getTime() + DAY_MS);
    const next7End = vnDateStartUtc(addDaysToKey(todayKey, 7));

    const pickupCandidates: DashboardScheduleItem[] = [];
    const returnCandidates: DashboardScheduleItem[] = [];

    for (const order of activeOrders) {
      const meta = metaByOrderId.get(order.id);
      if (order.status === 'PAID' || order.status === 'HANDOVER_IN_PROGRESS') {
        pickupCandidates.push({
          orderId: order.id,
          orderCode: order.orderCode,
          orderStatus: order.status,
          scheduledAt: order.scheduledPickupAt,
          customerName: meta?.customerName ?? null,
          packageName: meta?.packageName ?? null,
          plantCount: order.plantCount,
          isOverdue: order.scheduledPickupAt.getTime() < now.getTime(),
        });
      }

      if (order.status === 'IN_CARE' || order.status === 'RETURN_IN_PROGRESS') {
        const due = order.returnDueAt ?? order.careDueAt;
        if (due) {
          returnCandidates.push({
            orderId: order.id,
            orderCode: order.orderCode,
            orderStatus: order.status,
            scheduledAt: due,
            customerName: meta?.customerName ?? null,
            packageName: meta?.packageName ?? null,
            plantCount: order.plantCount,
            isOverdue: due.getTime() < now.getTime(),
          });
        }
      }
    }

    pickupCandidates.sort(
      (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
    );
    returnCandidates.sort(
      (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
    );

    const isToday = (d: Date) =>
      d.getTime() >= todayStart.getTime() &&
      d.getTime() < tomorrowStart.getTime();
    const isWithin7Days = (d: Date) =>
      d.getTime() >= todayStart.getTime() && d.getTime() < next7End.getTime();

    return {
      pickupsToday: pickupCandidates.filter((i) => isToday(i.scheduledAt))
        .length,
      pickupsNext7Days: pickupCandidates.filter((i) =>
        isWithin7Days(i.scheduledAt),
      ).length,
      returnsDueToday: returnCandidates.filter((i) => isToday(i.scheduledAt))
        .length,
      returnsDueNext7Days: returnCandidates.filter((i) =>
        isWithin7Days(i.scheduledAt),
      ).length,
      upcomingPickups: pickupCandidates.slice(0, 10),
      upcomingReturns: returnCandidates.slice(0, 10),
    };
  }

  private buildEmptyKpis(): DashboardKpiSummary {
    const zeroStr = { current: '0', previous: '0', changePct: 0 };
    const zeroNum = { current: 0, previous: 0, changePct: 0 };
    return {
      netRevenue: { ...zeroStr },
      paidOutRevenue: { ...zeroStr },
      newOrders: { ...zeroNum },
      completedOrders: { ...zeroNum },
      averageOrderValue: { ...zeroStr },
      plantsCared: { ...zeroNum },
      uniqueCustomers: { ...zeroNum },
      returningCustomers: { ...zeroNum },
      addonRevenue: { ...zeroStr },
    };
  }

  private buildEmptySeries(
    period: ResolvedDashboardPeriod,
  ): DashboardChartPoint[] {
    return buildTimeBuckets(period).map((b) => ({
      bucket: b.bucket,
      label: b.label,
      netRevenue: '0',
      paidOut: '0',
      newOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      plantsCared: 0,
    }));
  }

  private buildEmptyFinanceSummary(): DashboardFinanceSummary {
    return {
      pendingPayout: '0',
      eligiblePayout: '0',
      holdingPayout: '0',
      onHoldByComplaint: '0',
      estimatedInEscrow: '0',
      paidOutInPeriod: '0',
      totalPaidOutAllTime: '0',
      platformFeeInPeriod: '0',
      pendingDepositToPay: '0',
      pendingDepositCount: 0,
      currentlyLockedDeposit: '0',
      pendingSecurityReturn: '0',
      totalCompensationInPeriod: '0',
    };
  }

  private buildEmptyOverview(
    period: ResolvedDashboardPeriod,
    unreadNotifications: number,
    now: Date,
  ): ProviderDashboardOverviewResponse {
    return {
      generatedAt: now,
      period: toPeriodMeta(period),
      profile: null,
      accountReadiness: evaluateAccountReadiness(null, 0),
      todo: buildToDoSummary({
        categoryCounts: countTasksByCategory([]),
        pendingPackages: 0,
        rejectedPackages: 0,
        suspendedPackages: 0,
        unreadMessages: 0,
        unreadNotifications,
      }),
      kpis: this.buildEmptyKpis(),
      orderFunnel: buildOrderFunnel({}),
      finance: this.buildEmptyFinanceSummary(),
      performance: evaluateAccountHealth({
        ratingAvg: null,
        acceptanceRatePct: null,
        completionRatePct: null,
        reportOnTimeRatePct: null,
        providerCancellationRatePct: null,
        violations: {
          cancelledOrderCount: 0,
          lateReturnCount: 0,
          missedReportCount: 0,
          faultVerdictCount: 0,
        },
        chat: {
          openConversations: 0,
          unreadMessages: 0,
          conversationsAwaitingReply: 0,
        },
      }),
      packages: {
        total: 0,
        active: 0,
        pendingApproval: 0,
        rejected: 0,
        suspended: 0,
      },
      topPackages: [],
      revenueSeries: this.buildEmptySeries(period),
      urgentTasks: [],
      schedule: {
        pickupsToday: 0,
        pickupsNext7Days: 0,
        returnsDueToday: 0,
        returnsDueNext7Days: 0,
        upcomingPickups: [],
        upcomingReturns: [],
      },
    };
  }
}
