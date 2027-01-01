import { BadRequestException } from '@nestjs/common';
import { addDaysToKey, vnDateKey } from '../care-reports/report-windows';
import { hasBankInfo } from '../common/bank-info';
import type { NextAction, NextActionCode } from '../orders/order-next-action';
import type { OrderStatus } from '../orders/order-status';
import {
  computeAddonSettlement,
  computeSettlement,
  type AddonLine,
} from '../payments/settlement';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { canServeAcceptedOrders } from '../providers/provider-access';
import {
  DASHBOARD_VN_TZ,
  DAY_MS,
  MAX_CUSTOM_RANGE_DAYS,
  MAX_HOURLY_SPAN_DAYS,
  PROVIDER_VISIBLE_ORDER_STATUSES,
  VN_OFFSET_MS,
  type AccountHealthStatus,
  type AccountReadinessStep,
  type DashboardGranularity,
  type DashboardRange,
  type DashboardTaskItemCategory,
  type DashboardTaskSeverity,
  type ProviderVisibleOrderStatus,
} from './provider-dashboard.constants';
import type {
  DashboardAccountReadiness,
  DashboardOrderFunnel,
  DashboardPerformanceSummary,
  DashboardTaskItem,
  DashboardTodoSummary,
  ResolvedDashboardPeriod,
} from './provider-dashboard.types';

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_MS = 60 * 60 * 1000;

const SEVERITY_ORDER: Record<DashboardTaskSeverity, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

const NEXT_ACTION_CATEGORY_MAP: Partial<
  Record<NextActionCode, DashboardTaskItemCategory>
> = {
  RESPOND_ORDER: 'PENDING_RESPONSE',
  SIGN_AGREEMENT: 'SIGNATURE',
  PICKUP_PLANTS: 'PICKUP',
  FINISH_HANDOVER: 'PICKUP',
  PAY_SECURITY_DEPOSIT: 'SECURITY_DEPOSIT',
  SUBMIT_CARE_REPORT: 'CARE_REPORT',
  SUBMIT_FINAL_REPORT: 'CARE_REPORT',
  COMPLETE_ADDON: 'ADDON',
  RETURN_PLANTS: 'RETURN',
  FINISH_RETURN: 'RETURN',
  NEGOTIATE_DISPUTE: 'DISPUTE',
  HOLD_PLANTS: 'ABANDONED_HOLD',
};

function dateKeyToUtcMs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/**
 * Kiểm tra chuỗi ngày "YYYY-MM-DD" và loại bỏ ngày không có thật (vd 2026-02-31).
 */
export function parseVnDateKey(value: string): string | null {
  if (!DATE_KEY_PATTERN.test(value)) {
    return null;
  }
  const [y, m, d] = value.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() + 1 !== m ||
    utc.getUTCDate() !== d
  ) {
    return null;
  }
  return value;
}

/** 00:00:00 giờ Việt Nam (+07:00) của ngày dateKey, trả về Date (UTC). */
export function vnDateStartUtc(dateKey: string): Date {
  return new Date(dateKeyToUtcMs(dateKey) - VN_OFFSET_MS);
}

export function diffDateKeysInclusive(
  fromDate: string,
  toDate: string,
): number {
  return (
    Math.round((dateKeyToUtcMs(toDate) - dateKeyToUtcMs(fromDate)) / DAY_MS) + 1
  );
}

export function resolveDashboardPeriod(
  input: {
    range?: DashboardRange;
    from?: string;
    to?: string;
    granularity?: DashboardGranularity;
  },
  now: Date,
): ResolvedDashboardPeriod {
  const range: DashboardRange = input.range ?? '30D';
  const today = vnDateKey(now);

  let fromDate: string;
  let toDate: string;

  switch (range) {
    case 'TODAY':
      fromDate = today;
      toDate = today;
      break;
    case '7D':
      fromDate = addDaysToKey(today, -6);
      toDate = today;
      break;
    case '30D':
      fromDate = addDaysToKey(today, -29);
      toDate = today;
      break;
    case '90D':
      fromDate = addDaysToKey(today, -89);
      toDate = today;
      break;
    case 'THIS_MONTH':
      fromDate = `${today.slice(0, 7)}-01`;
      toDate = today;
      break;
    case 'CUSTOM': {
      if (!input.from || !input.to) {
        throw new BadRequestException('DATE_RANGE_REQUIRED');
      }
      const parsedFrom = parseVnDateKey(input.from);
      const parsedTo = parseVnDateKey(input.to);
      if (!parsedFrom || !parsedTo) {
        throw new BadRequestException('INVALID_DATE_FORMAT');
      }
      if (parsedFrom > parsedTo) {
        throw new BadRequestException('INVALID_DATE_RANGE');
      }
      const span = diffDateKeysInclusive(parsedFrom, parsedTo);
      if (span > MAX_CUSTOM_RANGE_DAYS) {
        throw new BadRequestException('DATE_RANGE_TOO_LARGE');
      }
      fromDate = parsedFrom;
      toDate = parsedTo;
      break;
    }
  }

  const spanDays = diffDateKeysInclusive(fromDate, toDate);
  let granularity: DashboardGranularity;
  if (input.granularity) {
    if (input.granularity === 'HOUR' && spanDays > MAX_HOURLY_SPAN_DAYS) {
      throw new BadRequestException('INVALID_GRANULARITY');
    }
    granularity = input.granularity;
  } else if (range === 'TODAY') {
    granularity = 'HOUR';
  } else if (spanDays <= 92) {
    granularity = 'DAY';
  } else {
    granularity = 'MONTH';
  }

  const previousFromDate = addDaysToKey(fromDate, -spanDays);
  const previousToDate = addDaysToKey(fromDate, -1);

  const from = vnDateStartUtc(fromDate);
  const toExclusive = vnDateStartUtc(addDaysToKey(toDate, 1));
  const to = new Date(toExclusive.getTime() - 1);

  const previousFrom = vnDateStartUtc(previousFromDate);
  const previousToExclusive = vnDateStartUtc(addDaysToKey(previousToDate, 1));
  const previousTo = new Date(previousToExclusive.getTime() - 1);

  return {
    range,
    fromDate,
    toDate,
    from,
    to,
    toExclusive,
    previousFromDate,
    previousToDate,
    previousFrom,
    previousTo,
    previousToExclusive,
    spanDays,
    granularity,
    timezone: DASHBOARD_VN_TZ,
  };
}

export function buildTimeBuckets(
  period: Pick<
    ResolvedDashboardPeriod,
    'fromDate' | 'toDate' | 'spanDays' | 'granularity'
  >,
): Array<{ bucket: string; label: string }> {
  const buckets: Array<{ bucket: string; label: string }> = [];

  if (period.granularity === 'HOUR') {
    for (let dayOffset = 0; dayOffset < period.spanDays; dayOffset++) {
      const dateKey = addDaysToKey(period.fromDate, dayOffset);
      const dd = dateKey.slice(8, 10);
      const mm = dateKey.slice(5, 7);
      for (let hour = 0; hour < 24; hour++) {
        const hh = String(hour).padStart(2, '0');
        buckets.push({
          bucket: `${dateKey}T${hh}:00:00+07:00`,
          label: period.spanDays === 1 ? `${hh}:00` : `${dd}/${mm} ${hh}:00`,
        });
      }
    }
    return buckets;
  }

  if (period.granularity === 'DAY') {
    for (let dayOffset = 0; dayOffset < period.spanDays; dayOffset++) {
      const dateKey = addDaysToKey(period.fromDate, dayOffset);
      const dd = dateKey.slice(8, 10);
      const mm = dateKey.slice(5, 7);
      buckets.push({
        bucket: dateKey,
        label: `${dd}/${mm}`,
      });
    }
    return buckets;
  }

  // MONTH
  const startYear = Number(period.fromDate.slice(0, 4));
  const startMonth = Number(period.fromDate.slice(5, 7));
  const endYear = Number(period.toDate.slice(0, 4));
  const endMonth = Number(period.toDate.slice(5, 7));

  let y = startYear;
  let m = startMonth;
  while (y < endYear || (y === endYear && m <= endMonth)) {
    const mm = String(m).padStart(2, '0');
    buckets.push({
      bucket: `${y}-${mm}`,
      label: `${mm}/${y}`,
    });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return buckets;
}

/**
 * Phần trăm thay đổi giữa kỳ hiện tại và kỳ trước bằng bigint (không mất chính xác với tiền lớn).
 * Làm tròn half-away-from-zero tới 1 chữ số thập phân.
 * - 0 -> 0 => 0
 * - 0 -> >0 => null (FE hiển thị "Mới")
 */
export function computeChangePct(
  current: bigint | number,
  previous: bigint | number,
): number | null {
  const cur = typeof current === 'bigint' ? current : BigInt(current);
  const prev = typeof previous === 'bigint' ? previous : BigInt(previous);
  if (prev === 0n) {
    return cur === 0n ? 0 : null;
  }
  const diff = cur - prev;
  const absPrev = prev < 0n ? -prev : prev;
  const scaledNumerator = diff * 1000n;
  const isNegative =
    (scaledNumerator < 0n && prev > 0n) || (scaledNumerator > 0n && prev < 0n);
  const absNumerator =
    scaledNumerator < 0n ? -scaledNumerator : scaledNumerator;
  const roundedAbs = (absNumerator * 2n + absPrev) / (2n * absPrev);
  const signed = isNegative ? -roundedAbs : roundedAbs;
  return Number(signed) / 10;
}

export function computeRatePct(
  numerator: number,
  denominator: number,
): number | null {
  if (denominator <= 0) {
    return null;
  }
  return Math.round((numerator / denominator) * 1000) / 10;
}

/** Trung bình tiền VND bằng bigint, làm tròn half-up về đồng nguyên. */
export function computeAverageBigInt(total: bigint, count: number): string {
  if (count <= 0) {
    return '0';
  }
  const denom = BigInt(count);
  const isNegative = total < 0n;
  const absTotal = isNegative ? -total : total;
  const avg = (absTotal * 2n + denom) / (2n * denom);
  return (isNegative && avg > 0n ? -avg : avg).toString();
}

export type ReadinessProfileInput = Pick<
  ProviderProfile,
  | 'verificationStatus'
  | 'verificationNote'
  | 'address'
  | 'dateOfBirth'
  | 'placeOfOrigin'
  | 'bankName'
  | 'bankAccount'
  | 'bankHolder'
  | 'bankBin'
  | 'gpsLat'
  | 'gpsLng'
> & {
  account?: {
    fullName?: string | null;
    phone?: string | null;
    status: string;
  } | null;
};

export function evaluateAccountReadiness(
  profile: ReadinessProfileInput | null,
  activeApprovedPackageCount: number,
): DashboardAccountReadiness {
  if (!profile) {
    return {
      hasProfile: false,
      verificationStatus: 'NOT_SUBMITTED',
      verificationNote: null,
      hasCompleteIdentity: false,
      hasBankInfo: false,
      hasGpsLocation: false,
      hasApprovedActivePackage: false,
      canAcceptNewOrders: false,
      canServeAcceptedOrders: false,
      missingSteps: ['CREATE_PROFILE'],
    };
  }

  const hasCompleteIdentity = Boolean(
    profile.account?.fullName &&
    profile.account?.phone &&
    profile.address &&
    profile.dateOfBirth &&
    profile.placeOfOrigin,
  );
  const bankOk = hasBankInfo(profile);
  const hasGpsLocation = profile.gpsLat !== null && profile.gpsLng !== null;
  const hasApprovedActivePackage = activeApprovedPackageCount > 0;
  const canAcceptNewOrders = profile.verificationStatus === 'APPROVED';
  const canServe = canServeAcceptedOrders(profile);

  const missingSteps: AccountReadinessStep[] = [];
  if (!hasCompleteIdentity) missingSteps.push('COMPLETE_IDENTITY');
  if (!bankOk) missingSteps.push('ADD_BANK_ACCOUNT');
  if (!hasGpsLocation) missingSteps.push('SET_GPS_LOCATION');
  if (profile.verificationStatus === 'REJECTED') {
    missingSteps.push('FIX_REJECTED_PROFILE');
  } else if (profile.verificationStatus === 'PENDING') {
    missingSteps.push('WAIT_PROFILE_APPROVAL');
  }
  if (!hasApprovedActivePackage) {
    missingSteps.push('CREATE_ACTIVE_PACKAGE');
  }

  return {
    hasProfile: true,
    verificationStatus: profile.verificationStatus,
    verificationNote: profile.verificationNote ?? null,
    hasCompleteIdentity,
    hasBankInfo: bankOk,
    hasGpsLocation,
    hasApprovedActivePackage,
    canAcceptNewOrders,
    canServeAcceptedOrders: canServe,
    missingSteps,
  };
}

export interface AccountHealthInput {
  ratingAvg: number | null;
  acceptanceRatePct: number | null;
  completionRatePct: number | null;
  reportOnTimeRatePct: number | null;
  providerCancellationRatePct: number | null;
  violations: {
    cancelledOrderCount: number;
    lateReturnCount: number;
    missedReportCount: number;
    faultVerdictCount: number;
  };
  chat: {
    openConversations: number;
    unreadMessages: number;
    conversationsAwaitingReply: number;
  };
}

export function evaluateAccountHealth(
  input: AccountHealthInput,
): DashboardPerformanceSummary {
  const warnings: string[] = [];
  let level = 0; // 0 EXCELLENT, 1 GOOD, 2 WARNING, 3 CRITICAL
  const bump = (next: number) => {
    if (next > level) level = next;
  };

  const { violations } = input;
  const totalViolations =
    violations.cancelledOrderCount +
    violations.lateReturnCount +
    violations.missedReportCount +
    violations.faultVerdictCount;

  if (violations.faultVerdictCount > 0) {
    warnings.push(
      `Có ${violations.faultVerdictCount} đơn bị Admin phán vườn có lỗi trong tranh chấp.`,
    );
    bump(violations.faultVerdictCount >= 2 ? 3 : 2);
  }
  if (violations.missedReportCount > 0) {
    warnings.push(
      `Có ${violations.missedReportCount} kỳ báo cáo bị bỏ lỡ cần lưu ý.`,
    );
    bump(violations.missedReportCount >= 3 ? 3 : 2);
  }
  if (violations.lateReturnCount > 0) {
    warnings.push(
      `Có ${violations.lateReturnCount} đơn trả cây trễ hạn cần khắc phục.`,
    );
    bump(violations.lateReturnCount >= 2 ? 3 : 2);
  }
  if (violations.cancelledOrderCount > 0) {
    warnings.push(
      `Có ${violations.cancelledOrderCount} lần huỷ/bỏ đơn sau khi đã nhận.`,
    );
    bump(violations.cancelledOrderCount >= 3 ? 3 : 1);
  }

  if (input.reportOnTimeRatePct !== null) {
    if (input.reportOnTimeRatePct < 80) {
      warnings.push(
        `Tỷ lệ nộp báo cáo đúng hạn đang thấp (${input.reportOnTimeRatePct}%).`,
      );
      bump(3);
    } else if (input.reportOnTimeRatePct < 90) {
      warnings.push(
        `Tỷ lệ nộp báo cáo đúng hạn dưới 90% (${input.reportOnTimeRatePct}%).`,
      );
      bump(2);
    } else if (input.reportOnTimeRatePct < 95) {
      bump(1);
    }
  }

  if (input.providerCancellationRatePct !== null) {
    if (input.providerCancellationRatePct > 10) {
      warnings.push(
        `Tỷ lệ huỷ đơn do lỗi nhà vườn cao (${input.providerCancellationRatePct}%).`,
      );
      bump(3);
    } else if (input.providerCancellationRatePct > 5) {
      warnings.push(
        `Tỷ lệ huỷ đơn do lỗi nhà vườn vượt 5% (${input.providerCancellationRatePct}%).`,
      );
      bump(2);
    } else if (input.providerCancellationRatePct > 0) {
      bump(1);
    }
  }

  if (input.acceptanceRatePct !== null && input.acceptanceRatePct < 80) {
    warnings.push(
      `Tỷ lệ nhận đơn đang dưới 80% (${input.acceptanceRatePct}%).`,
    );
    bump(1);
  }

  if (input.ratingAvg !== null) {
    if (input.ratingAvg < 3.5) {
      warnings.push(`Điểm đánh giá trung bình thấp (${input.ratingAvg}/5).`);
      bump(3);
    } else if (input.ratingAvg < 4.0) {
      warnings.push(
        `Điểm đánh giá trung bình dưới 4.0 (${input.ratingAvg}/5).`,
      );
      bump(2);
    } else if (input.ratingAvg < 4.5) {
      bump(1);
    }
  }

  if (level === 0 && totalViolations > 0) {
    level = 1;
  }

  const STATUS_BY_LEVEL: readonly AccountHealthStatus[] = [
    'EXCELLENT',
    'GOOD',
    'WARNING',
    'CRITICAL',
  ];

  return {
    overallStatus: STATUS_BY_LEVEL[level],
    ratingAvg: input.ratingAvg,
    acceptanceRatePct: input.acceptanceRatePct,
    completionRatePct: input.completionRatePct,
    reportOnTimeRatePct: input.reportOnTimeRatePct,
    providerCancellationRatePct: input.providerCancellationRatePct,
    openConversations: input.chat.openConversations,
    unreadMessages: input.chat.unreadMessages,
    conversationsAwaitingReply: input.chat.conversationsAwaitingReply,
    violations: { ...violations },
    warnings,
  };
}

/**
 * Ước tính tiền công + phí lấy cây vườn sẽ thực nhận cho các đơn đang giữ trong ký quỹ (chưa COMPLETED).
 * Dùng lại `computeSettlement` & `computeAddonSettlement` (trừ 12% trên giá dịch vụ + add-on, 0% trên phí lấy cây).
 */
export function computeEstimatedEscrowEarnings(
  orders: ReadonlyArray<{
    id: string;
    finalTotal: string | null;
    provisionalTotal: string;
    pickupFeeSnapshot: string;
  }>,
  paidAddonsByOrderId: ReadonlyMap<string, readonly AddonLine[]>,
): string {
  let total = 0n;
  for (const order of orders) {
    const serviceAmount = BigInt(order.finalTotal ?? order.provisionalTotal);
    const pickupFee = BigInt(order.pickupFeeSnapshot);
    const base = computeSettlement({ serviceAmount, pickupFee });
    const addonLines = paidAddonsByOrderId.get(order.id);
    const addonNet = addonLines?.length
      ? computeAddonSettlement([...addonLines]).providerReceives
      : 0n;
    total += base.providerReceives + addonNet;
  }
  return total.toString();
}

export function buildOrderFunnel(
  rawCounts: Partial<Record<OrderStatus, number>>,
): DashboardOrderFunnel {
  const byStatus = {} as Record<ProviderVisibleOrderStatus, number>;
  let total = 0;

  for (const status of PROVIDER_VISIBLE_ORDER_STATUSES) {
    const count = rawCounts[status] ?? 0;
    byStatus[status] = count;
    total += count;
  }

  return {
    total,
    byStatus,
    groups: {
      pendingConfirmation: byStatus.PENDING_PROVIDER,
      preparing:
        byStatus.AGREEMENT_PENDING +
        byStatus.AWAITING_PAYMENT +
        byStatus.PAID +
        byStatus.HANDOVER_IN_PROGRESS +
        byStatus.HANDOVER_AWAITING_CONFIRM,
      inCare: byStatus.IN_CARE,
      returning: byStatus.RETURN_IN_PROGRESS + byStatus.RETURN_AWAITING_CONFIRM,
      completed: byStatus.COMPLETED,
      disputed: byStatus.DISPUTED,
      cancelledOrClosed:
        byStatus.CANCELLED + byStatus.REJECTED + byStatus.EXPIRED,
    },
  };
}

export function severityForTask(
  category: DashboardTaskItemCategory,
  dueAt: Date | null,
  isOverdue: boolean,
  now: Date,
): DashboardTaskSeverity {
  if (isOverdue) {
    return 'CRITICAL';
  }
  const msLeft = dueAt ? dueAt.getTime() - now.getTime() : null;
  if (category === 'SECURITY_DEPOSIT') {
    return 'CRITICAL';
  }
  if (msLeft !== null && msLeft <= 6 * HOUR_MS) {
    return 'CRITICAL';
  }
  if (
    category === 'DISPUTE' ||
    category === 'FEEDBACK' ||
    category === 'RETURN'
  ) {
    return msLeft !== null && msLeft <= 24 * HOUR_MS ? 'CRITICAL' : 'HIGH';
  }
  if (category === 'PENDING_RESPONSE' || category === 'CARE_REPORT') {
    return msLeft !== null && msLeft <= 12 * HOUR_MS ? 'HIGH' : 'MEDIUM';
  }
  if (category === 'PICKUP' || category === 'SIGNATURE') {
    return msLeft !== null && msLeft <= 24 * HOUR_MS ? 'HIGH' : 'MEDIUM';
  }
  if (category === 'ADDON') {
    return 'MEDIUM';
  }
  return 'LOW';
}

export interface TaskOrderMeta {
  id: string;
  orderCode: string;
  status: OrderStatus;
  customerName: string | null;
  packageName: string | null;
  plantCount: number;
}

export function classifyOrderTask(
  order: TaskOrderMeta,
  action: NextAction | null,
  isOverdue: boolean,
  now: Date,
): DashboardTaskItem | null {
  if (!action || action.actor !== 'YOU') {
    return null;
  }
  const category = NEXT_ACTION_CATEGORY_MAP[action.code];
  if (!category) {
    return null;
  }
  const duePassed =
    action.dueAt !== null && action.dueAt.getTime() <= now.getTime();
  const effectiveOverdue =
    isOverdue ||
    (category === 'RETURN' && duePassed) ||
    (category === 'CARE_REPORT' && duePassed) ||
    (category === 'ABANDONED_HOLD' && duePassed);

  return {
    id: `order:${order.id}:${action.code}`,
    category,
    actionCode: action.code,
    severity: severityForTask(category, action.dueAt, effectiveOverdue, now),
    isOverdue: effectiveOverdue,
    message: action.message,
    dueAt: action.dueAt,
    onTimeout: action.onTimeout,
    orderId: order.id,
    orderCode: order.orderCode,
    orderStatus: order.status,
    customerName: order.customerName,
    packageName: order.packageName,
    plantCount: order.plantCount,
  };
}

export function buildFeedbackTask(
  order: TaskOrderMeta,
  feedback: { id: string; periodIndex: number; replyDueAt: Date },
  now: Date,
): DashboardTaskItem {
  const isOverdue = feedback.replyDueAt.getTime() < now.getTime();
  return {
    id: `feedback:${feedback.id}`,
    category: 'FEEDBACK',
    actionCode: 'REPLY_CARE_FEEDBACK',
    severity: severityForTask('FEEDBACK', feedback.replyDueAt, isOverdue, now),
    isOverdue,
    message: `Trả lời phản ánh của khách về báo cáo kỳ ${feedback.periodIndex}.`,
    dueAt: feedback.replyDueAt,
    onTimeout: 'Quá hạn bị ghi lỗi vườn (im lặng).',
    orderId: order.id,
    orderCode: order.orderCode,
    orderStatus: order.status,
    customerName: order.customerName,
    packageName: order.packageName,
    plantCount: order.plantCount,
    feedbackId: feedback.id,
  };
}

export function buildAddonTask(
  order: TaskOrderMeta,
  addon: { id: string; title: string },
  now: Date,
): DashboardTaskItem {
  return {
    id: `addon:${addon.id}`,
    category: 'ADDON',
    actionCode: 'COMPLETE_ADDON',
    severity: severityForTask('ADDON', null, false, now),
    isOverdue: false,
    message: `Hoàn tất (hoặc hoàn tiền) dịch vụ phát sinh "${addon.title}".`,
    dueAt: null,
    onTimeout: null,
    orderId: order.id,
    orderCode: order.orderCode,
    orderStatus: order.status,
    customerName: order.customerName,
    packageName: order.packageName,
    plantCount: order.plantCount,
    addonId: addon.id,
  };
}

export function sortDashboardTasks(
  tasks: DashboardTaskItem[],
): DashboardTaskItem[] {
  return [...tasks].sort((a, b) => {
    if (a.isOverdue !== b.isOverdue) {
      return a.isOverdue ? -1 : 1;
    }
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    const aDue = a.dueAt ? a.dueAt.getTime() : Number.POSITIVE_INFINITY;
    const bDue = b.dueAt ? b.dueAt.getTime() : Number.POSITIVE_INFINITY;
    if (aDue !== bDue) {
      return aDue - bDue;
    }
    const codeDiff = a.orderCode.localeCompare(b.orderCode);
    if (codeDiff !== 0) {
      return codeDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

export function buildEmptyCategoryCounts(): Record<
  DashboardTaskItemCategory,
  number
> {
  return {
    PENDING_RESPONSE: 0,
    SIGNATURE: 0,
    PICKUP: 0,
    SECURITY_DEPOSIT: 0,
    CARE_REPORT: 0,
    ADDON: 0,
    RETURN: 0,
    FEEDBACK: 0,
    DISPUTE: 0,
    ABANDONED_HOLD: 0,
  };
}

export function countTasksByCategory(
  tasks: readonly DashboardTaskItem[],
): Record<DashboardTaskItemCategory, number> {
  const counts = buildEmptyCategoryCounts();
  for (const task of tasks) {
    counts[task.category] += 1;
  }
  return counts;
}

export function buildToDoSummary(input: {
  categoryCounts: Record<DashboardTaskItemCategory, number>;
  pendingPackages: number;
  rejectedPackages: number;
  suspendedPackages: number;
  unreadMessages: number;
  unreadNotifications: number;
}): DashboardTodoSummary {
  const c = input.categoryCounts;
  const totalActionRequired =
    c.PENDING_RESPONSE +
    c.SIGNATURE +
    c.PICKUP +
    c.SECURITY_DEPOSIT +
    c.CARE_REPORT +
    c.ADDON +
    c.RETURN +
    c.FEEDBACK +
    c.DISPUTE +
    c.ABANDONED_HOLD;

  return {
    pendingOrders: c.PENDING_RESPONSE,
    awaitingSignature: c.SIGNATURE,
    awaitingPickup: c.PICKUP,
    awaitingSecurityDeposit: c.SECURITY_DEPOSIT,
    careReportsDue: c.CARE_REPORT,
    awaitingReturn: c.RETURN,
    openAddonsToComplete: c.ADDON,
    feedbacksAwaitingReply: c.FEEDBACK,
    openDisputes: c.DISPUTE,
    abandonedPlantsHolding: c.ABANDONED_HOLD,
    pendingPackages: input.pendingPackages,
    rejectedPackages: input.rejectedPackages,
    suspendedPackages: input.suspendedPackages,
    unreadMessages: input.unreadMessages,
    unreadNotifications: input.unreadNotifications,
    totalActionRequired,
  };
}
