import { BadRequestException } from '@nestjs/common';
import type { NextAction } from '../orders/order-next-action';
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
  parseVnDateKey,
  resolveDashboardPeriod,
  sortDashboardTasks,
  vnDateStartUtc,
  type TaskOrderMeta,
} from './provider-dashboard.rules';

describe('provider-dashboard.rules', () => {
  describe('parseVnDateKey & vnDateStartUtc', () => {
    it('chấp nhận ngày hợp lệ kể cả năm nhuận 29/02/2024', () => {
      expect(parseVnDateKey('2026-12-31')).toBe('2026-12-31');
      expect(parseVnDateKey('2024-02-29')).toBe('2024-02-29');
    });

    it('từ chối ngày sai định dạng hoặc không tồn tại', () => {
      expect(parseVnDateKey('2026-02-31')).toBeNull();
      expect(parseVnDateKey('2025-02-29')).toBeNull();
      expect(parseVnDateKey('2026-13-01')).toBeNull();
      expect(parseVnDateKey('31/12/2026')).toBeNull();
    });

    it('đổi 00:00 giờ VN sang 17:00Z ngày hôm trước', () => {
      expect(vnDateStartUtc('2026-12-02').toISOString()).toBe(
        '2026-12-01T17:00:00.000Z',
      );
    });
  });

  describe('resolveDashboardPeriod', () => {
    // 2026-12-01T17:30:00Z = 2026-12-02 00:30 giờ VN
    const vnMidnightPlus = new Date('2026-12-01T17:30:00.000Z');

    it('TODAY dùng múi giờ VN (không lệch sang 01/12 theo UTC) và tự chọn HOUR', () => {
      const period = resolveDashboardPeriod({ range: 'TODAY' }, vnMidnightPlus);
      expect(period.fromDate).toBe('2026-12-02');
      expect(period.toDate).toBe('2026-12-02');
      expect(period.from.toISOString()).toBe('2026-12-01T17:00:00.000Z');
      expect(period.toExclusive.toISOString()).toBe('2026-12-02T17:00:00.000Z');
      expect(period.previousFromDate).toBe('2026-12-01');
      expect(period.previousToDate).toBe('2026-12-01');
      expect(period.granularity).toBe('HOUR');
      expect(period.timezone).toBe('Asia/Ho_Chi_Minh');
    });

    it('mặc định 30D với kỳ trước liền kề đủ 30 ngày và granularity DAY', () => {
      const period = resolveDashboardPeriod(
        {},
        new Date('2026-12-30T05:00:00Z'),
      );
      expect(period.range).toBe('30D');
      expect(period.fromDate).toBe('2026-12-01');
      expect(period.toDate).toBe('2026-12-30');
      expect(period.spanDays).toBe(30);
      expect(period.previousFromDate).toBe('2026-11-01');
      expect(period.previousToDate).toBe('2026-11-30');
      expect(period.granularity).toBe('DAY');
    });

    it('7D và THIS_MONTH tính đúng khoảng ngày VN', () => {
      const p7 = resolveDashboardPeriod(
        { range: '7D' },
        new Date('2026-12-10T03:00:00Z'),
      );
      expect(p7.fromDate).toBe('2026-12-04');
      expect(p7.toDate).toBe('2026-12-10');
      expect(p7.previousFromDate).toBe('2026-11-27');
      expect(p7.previousToDate).toBe('2026-12-03');

      const pm = resolveDashboardPeriod(
        { range: 'THIS_MONTH' },
        new Date('2026-12-10T03:00:00Z'),
      );
      expect(pm.fromDate).toBe('2026-12-01');
      expect(pm.toDate).toBe('2026-12-10');
      expect(pm.spanDays).toBe(10);
      expect(pm.previousFromDate).toBe('2026-11-21');
      expect(pm.previousToDate).toBe('2026-11-30');
    });

    it('CUSTOM tự chuyển MONTH khi > 92 ngày', () => {
      const period = resolveDashboardPeriod(
        { range: 'CUSTOM', from: '2026-01-01', to: '2026-06-30' },
        vnMidnightPlus,
      );
      expect(period.spanDays).toBe(181);
      expect(period.granularity).toBe('MONTH');
    });

    it('CUSTOM kiểm tra đầy đủ lỗi đầu vào', () => {
      expect(() =>
        resolveDashboardPeriod(
          { range: 'CUSTOM', from: '2026-12-01' },
          vnMidnightPlus,
        ),
      ).toThrow(new BadRequestException('DATE_RANGE_REQUIRED'));

      expect(() =>
        resolveDashboardPeriod(
          { range: 'CUSTOM', from: '2026-02-31', to: '2026-03-01' },
          vnMidnightPlus,
        ),
      ).toThrow(new BadRequestException('INVALID_DATE_FORMAT'));

      expect(() =>
        resolveDashboardPeriod(
          { range: 'CUSTOM', from: '2026-12-10', to: '2026-12-01' },
          vnMidnightPlus,
        ),
      ).toThrow(new BadRequestException('INVALID_DATE_RANGE'));

      expect(() =>
        resolveDashboardPeriod(
          { range: 'CUSTOM', from: '2025-01-01', to: '2026-01-02' },
          vnMidnightPlus,
        ),
      ).toThrow(new BadRequestException('DATE_RANGE_TOO_LARGE'));

      expect(() =>
        resolveDashboardPeriod(
          { range: '7D', granularity: 'HOUR' },
          vnMidnightPlus,
        ),
      ).toThrow(new BadRequestException('INVALID_GRANULARITY'));
    });

    it('cho phép granularity HOUR khi span <= 2 ngày', () => {
      const period = resolveDashboardPeriod(
        {
          range: 'CUSTOM',
          from: '2026-12-01',
          to: '2026-12-02',
          granularity: 'HOUR',
        },
        vnMidnightPlus,
      );
      const buckets = buildTimeBuckets(period);
      expect(buckets).toHaveLength(48);
      expect(buckets[0]).toEqual({
        bucket: '2026-12-01T00:00:00+07:00',
        label: '01/12 00:00',
      });
      expect(buckets[47]).toEqual({
        bucket: '2026-12-02T23:00:00+07:00',
        label: '02/12 23:00',
      });
    });
  });

  describe('buildTimeBuckets', () => {
    it('sinh đủ 24 bucket HOUR cho 1 ngày', () => {
      const buckets = buildTimeBuckets({
        fromDate: '2026-12-02',
        toDate: '2026-12-02',
        spanDays: 1,
        granularity: 'HOUR',
      });
      expect(buckets).toHaveLength(24);
      expect(buckets[0]).toEqual({
        bucket: '2026-12-02T00:00:00+07:00',
        label: '00:00',
      });
      expect(buckets[23].label).toBe('23:00');
    });

    it('sinh đủ bucket DAY và MONTH qua giao thừa', () => {
      const days = buildTimeBuckets({
        fromDate: '2026-12-30',
        toDate: '2027-01-02',
        spanDays: 4,
        granularity: 'DAY',
      });
      expect(days.map((d) => d.bucket)).toEqual([
        '2026-12-30',
        '2026-12-31',
        '2027-01-01',
        '2027-01-02',
      ]);

      const months = buildTimeBuckets({
        fromDate: '2026-11-15',
        toDate: '2027-02-05',
        spanDays: 83,
        granularity: 'MONTH',
      });
      expect(months).toEqual([
        { bucket: '2026-11', label: '11/2026' },
        { bucket: '2026-12', label: '12/2026' },
        { bucket: '2027-01', label: '01/2027' },
        { bucket: '2027-02', label: '02/2027' },
      ]);
    });
  });

  describe('computeChangePct, computeRatePct, computeAverageBigInt', () => {
    it('tính phần trăm thay đổi bằng bigint chính xác', () => {
      expect(computeChangePct(0n, 0n)).toBe(0);
      expect(computeChangePct(500_000n, 0n)).toBeNull();
      expect(computeChangePct(150_000n, 100_000n)).toBe(50);
      expect(computeChangePct(75_000n, 100_000n)).toBe(-25);
      expect(computeChangePct(101n, 300n)).toBe(-66.3);
      expect(
        computeChangePct(
          9_000_000_000_000_000_000n,
          4_500_000_000_000_000_000n,
        ),
      ).toBe(100);
    });

    it('computeRatePct trả null khi mẫu số = 0', () => {
      expect(computeRatePct(0, 0)).toBeNull();
      expect(computeRatePct(2, 3)).toBe(66.7);
    });

    it('computeAverageBigInt làm tròn half-up về đồng nguyên', () => {
      expect(computeAverageBigInt(1_000_000n, 0)).toBe('0');
      expect(computeAverageBigInt(100n, 3)).toBe('33');
      expect(computeAverageBigInt(101n, 2)).toBe('51');
    });
  });

  describe('evaluateAccountReadiness', () => {
    const completeProfile = {
      verificationStatus: 'APPROVED' as const,
      verificationNote: null,
      address: '12 Nguyễn Văn Bảo',
      dateOfBirth: '15/08/1988',
      placeOfOrigin: 'Lâm Đồng',
      bankName: 'Vietcombank',
      bankAccount: '9876543210',
      bankHolder: 'NGUYEN VAN A',
      bankBin: '970436',
      gpsLat: '10.822000',
      gpsLng: '106.687000',
      account: {
        fullName: 'Nguyễn Văn A',
        phone: 'encrypted-phone',
        status: 'ACTIVE',
      },
    };

    it('trả về NOT_SUBMITTED và CREATE_PROFILE khi chưa có hồ sơ', () => {
      const readiness = evaluateAccountReadiness(null, 0);
      expect(readiness.hasProfile).toBe(false);
      expect(readiness.verificationStatus).toBe('NOT_SUBMITTED');
      expect(readiness.missingSteps).toEqual(['CREATE_PROFILE']);
    });

    it('hồ sơ APPROVED đầy đủ + có gói đang mở => sẵn sàng toàn bộ', () => {
      const readiness = evaluateAccountReadiness(completeProfile, 2);
      expect(readiness.canAcceptNewOrders).toBe(true);
      expect(readiness.canServeAcceptedOrders).toBe(true);
      expect(readiness.missingSteps).toEqual([]);
    });

    it('hồ sơ thiếu ngân hàng/GPS/gói hoạt động và PENDING nhưng account ACTIVE vẫn làm tiếp đơn cũ', () => {
      const readiness = evaluateAccountReadiness(
        {
          ...completeProfile,
          verificationStatus: 'PENDING',
          bankAccount: null,
          gpsLat: null,
          gpsLng: null,
        },
        0,
      );
      expect(readiness.canAcceptNewOrders).toBe(false);
      expect(readiness.canServeAcceptedOrders).toBe(true);
      expect(readiness.missingSteps).toEqual([
        'ADD_BANK_ACCOUNT',
        'SET_GPS_LOCATION',
        'WAIT_PROFILE_APPROVAL',
        'CREATE_ACTIVE_PACKAGE',
      ]);
    });

    it('hồ sơ REJECTED thêm FIX_REJECTED_PROFILE và chặn phục vụ đơn', () => {
      const readiness = evaluateAccountReadiness(
        {
          ...completeProfile,
          verificationStatus: 'REJECTED',
          verificationNote: 'Thiếu thông tin',
          account: { ...completeProfile.account, status: 'PENDING' },
        },
        1,
      );
      expect(readiness.canServeAcceptedOrders).toBe(false);
      expect(readiness.missingSteps).toEqual(['FIX_REJECTED_PROFILE']);
    });
  });

  describe('evaluateAccountHealth', () => {
    const baseChat = {
      openConversations: 2,
      unreadMessages: 1,
      conversationsAwaitingReply: 1,
    };

    it('EXCELLENT khi chỉ số đẹp và không có vi phạm', () => {
      const result = evaluateAccountHealth({
        ratingAvg: 4.9,
        acceptanceRatePct: 95,
        completionRatePct: 100,
        reportOnTimeRatePct: 100,
        providerCancellationRatePct: 0,
        violations: {
          cancelledOrderCount: 0,
          lateReturnCount: 0,
          missedReportCount: 0,
          faultVerdictCount: 0,
        },
        chat: baseChat,
      });
      expect(result.overallStatus).toBe('EXCELLENT');
      expect(result.warnings).toEqual([]);
    });

    it('GOOD khi có 1 lần huỷ đơn nhưng tỷ lệ vẫn ổn', () => {
      const result = evaluateAccountHealth({
        ratingAvg: 4.6,
        acceptanceRatePct: 90,
        completionRatePct: 92,
        reportOnTimeRatePct: 96,
        providerCancellationRatePct: 2,
        violations: {
          cancelledOrderCount: 1,
          lateReturnCount: 0,
          missedReportCount: 0,
          faultVerdictCount: 0,
        },
        chat: baseChat,
      });
      expect(result.overallStatus).toBe('GOOD');
      expect(result.warnings.length).toBe(1);
    });

    it('WARNING khi tỷ lệ báo cáo đúng hạn < 90% hoặc có lỗi phán xử', () => {
      const result = evaluateAccountHealth({
        ratingAvg: 4.3,
        acceptanceRatePct: 85,
        completionRatePct: 90,
        reportOnTimeRatePct: 85,
        providerCancellationRatePct: 6,
        violations: {
          cancelledOrderCount: 0,
          lateReturnCount: 0,
          missedReportCount: 0,
          faultVerdictCount: 1,
        },
        chat: baseChat,
      });
      expect(result.overallStatus).toBe('WARNING');
      expect(result.warnings.length).toBeGreaterThanOrEqual(3);
    });

    it('CRITICAL khi rating < 3.5 hoặc vi phạm nặng', () => {
      const result = evaluateAccountHealth({
        ratingAvg: 3.2,
        acceptanceRatePct: 70,
        completionRatePct: 60,
        reportOnTimeRatePct: 75,
        providerCancellationRatePct: 12,
        violations: {
          cancelledOrderCount: 3,
          lateReturnCount: 2,
          missedReportCount: 3,
          faultVerdictCount: 2,
        },
        chat: baseChat,
      });
      expect(result.overallStatus).toBe('CRITICAL');
      expect(result.warnings.length).toBeGreaterThanOrEqual(5);
    });
  });

  describe('computeEstimatedEscrowEarnings', () => {
    it('trừ đúng 12% trên giá dịch vụ + add-on và 0% trên phí lấy cây', () => {
      // Order 1: finalTotal = 1_000_000, pickupFee = 60_000 => 880_000 + 60_000 = 940_000
      // Addon: 100_000 (customerFee 6_000) => 88_000
      // Order 2: finalTotal = null, provisional = 400_000, pickupFee = 50_000 => 352_000 + 50_000 = 402_000
      // Total = 1_430_000
      const addons = new Map([
        ['o1', [{ amount: 100_000n, customerFee: 6_000n }]],
      ]);
      const sum = computeEstimatedEscrowEarnings(
        [
          {
            id: 'o1',
            finalTotal: '1000000',
            provisionalTotal: '1200000',
            pickupFeeSnapshot: '60000',
          },
          {
            id: 'o2',
            finalTotal: null,
            provisionalTotal: '400000',
            pickupFeeSnapshot: '50000',
          },
        ],
        addons,
      );
      expect(sum).toBe('1430000');
    });
  });

  describe('buildOrderFunnel', () => {
    it('điền đủ 14 trạng thái (không gồm DRAFT) và tính đúng tổng nhóm', () => {
      const funnel = buildOrderFunnel({
        PENDING_PROVIDER: 2,
        AGREEMENT_PENDING: 1,
        PAID: 3,
        IN_CARE: 4,
        RETURN_IN_PROGRESS: 1,
        COMPLETED: 10,
        DISPUTED: 1,
        CANCELLED: 2,
        EXPIRED: 1,
      });
      expect(funnel.byStatus).not.toHaveProperty('DRAFT');
      expect(Object.keys(funnel.byStatus)).toHaveLength(14);
      expect(funnel.total).toBe(25);
      expect(funnel.groups).toEqual({
        pendingConfirmation: 2,
        preparing: 4,
        inCare: 4,
        returning: 1,
        completed: 10,
        disputed: 1,
        cancelledOrClosed: 3,
      });
    });
  });

  describe('task classification, sorting & todo summary', () => {
    const now = new Date('2026-12-10T10:00:00.000Z');
    const orderMeta: TaskOrderMeta = {
      id: 'order-1',
      orderCode: 'LC-0001',
      status: 'IN_CARE',
      customerName: 'Trần Khách',
      packageName: 'Gói 30 ngày',
      plantCount: 3,
    };

    it('chỉ giữ action của YOU và phân loại chính xác', () => {
      const otherParty: NextAction = {
        actor: 'OTHER_PARTY',
        code: 'WAIT_PAYMENT',
        message: 'Chờ khách thanh toán',
        dueAt: null,
        onTimeout: null,
      };
      expect(classifyOrderTask(orderMeta, otherParty, false, now)).toBeNull();

      const payDeposit = classifyOrderTask(
        { ...orderMeta, status: 'HANDOVER_AWAITING_CONFIRM' },
        {
          actor: 'YOU',
          code: 'PAY_SECURITY_DEPOSIT',
          message: 'Nộp tiền bảo đảm',
          dueAt: new Date('2026-12-10T12:00:00.000Z'),
          onTimeout: 'Quá hạn đơn tự huỷ',
        },
        false,
        now,
      );
      expect(payDeposit?.category).toBe('SECURITY_DEPOSIT');
      expect(payDeposit?.severity).toBe('CRITICAL');
    });

    it('sắp xếp ưu tiên quá hạn -> mức độ -> hạn gần nhất', () => {
      const overdueLow = classifyOrderTask(
        { ...orderMeta, id: 'o-overdue', orderCode: 'LC-0009' },
        {
          actor: 'YOU',
          code: 'HOLD_PLANTS',
          message: 'Giữ cây',
          dueAt: new Date('2026-12-09T10:00:00.000Z'),
          onTimeout: null,
        },
        false,
        now,
      )!;
      const urgentSoon = buildFeedbackTask(
        { ...orderMeta, id: 'o-fb', orderCode: 'LC-0002' },
        {
          id: 'fb-1',
          periodIndex: 2,
          replyDueAt: new Date('2026-12-10T13:00:00.000Z'),
        },
        now,
      );
      const normalAddon = buildAddonTask(
        { ...orderMeta, id: 'o-addon', orderCode: 'LC-0001' },
        { id: 'ad-1', title: 'Bón kích rễ' },
        now,
      );
      const sorted = sortDashboardTasks([normalAddon, urgentSoon, overdueLow]);
      expect(sorted.map((t) => t.id)).toEqual([
        overdueLow.id,
        urgentSoon.id,
        normalAddon.id,
      ]);

      const counts = countTasksByCategory(sorted);
      const todo = buildToDoSummary({
        categoryCounts: counts,
        pendingPackages: 2,
        rejectedPackages: 1,
        suspendedPackages: 1,
        unreadMessages: 5,
        unreadNotifications: 4,
      });
      expect(todo.totalActionRequired).toBe(3);
      expect(todo.abandonedPlantsHolding).toBe(1);
      expect(todo.feedbacksAwaitingReply).toBe(1);
      expect(todo.openAddonsToComplete).toBe(1);
      expect(todo.pendingPackages).toBe(2);
      expect(todo.unreadMessages).toBe(5);
      expect(todo.unreadNotifications).toBe(4);
    });
  });
});
