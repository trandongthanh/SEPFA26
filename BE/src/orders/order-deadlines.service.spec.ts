import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import type { NotificationsService } from '../notifications/notifications.service';
import type { SecurityDeposit } from '../payments/entities/security-deposit.entity';
import { settleOrder } from '../payments/settle-order';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import type { DisputesService } from './disputes.service';
import type { Dispute } from './entities/dispute.entity';
import type { Handover } from './entities/handover.entity';
import { ServiceOrder } from './entities/service-order.entity';
import type { HandoverService } from './handover.service';
import type { OrderCancelService } from './order-cancel.service';
import {
  OrderDeadlinesService,
  SWEEP_BATCH_SIZE,
  UNPAID_DEPOSIT_EXPIRED_REASON,
} from './order-deadlines.service';
import type { OrderStateService } from './order-state.service';

// Chia tiền đã có test riêng (settlement.spec.ts + e2e) — ở đây chỉ kiểm bộ quét có gọi hay không.
// Khoảng chờ đối soát mặc định 3 ngày (env DISBURSE_HOLD_MINUTES = 4320).
const HOLD_MS = 4320 * 60 * 1000;
jest.mock('../payments/settle-order', () => ({
  // Kết quả mặc định: lần chia không làm đơn thành "qua cửa".
  settleOrder: jest.fn(() => Promise.resolve({ becameFaultExit: null })),
  // Không có dòng phản ánh chờ → bộ quét tự xác nhận chia tiền như cũ.
  loadOrderLabor: jest.fn(() => Promise.resolve({ pending: false })),
  disburseHoldMs: jest.fn(() => 4320 * 60 * 1000),
}));

const NOW = new Date('2026-11-18T09:00:00Z');
const PAST = new Date(NOW.getTime() - 60_000);
const FUTURE = new Date(NOW.getTime() + 60_000);

// Repo giả: createQueryBuilder().…().getMany() trả danh sách ứng viên cho trước.
function repoReturning(rows: object[]) {
  const builder: Record<string, jest.Mock> = {};
  for (const method of [
    'select',
    'innerJoin',
    'where',
    'andWhere',
    'orderBy',
    'limit',
  ]) {
    builder[method] = jest.fn().mockReturnValue(builder);
  }
  builder.getMany = jest.fn().mockResolvedValue(rows);
  return { repo: { createQueryBuilder: jest.fn(() => builder) }, builder };
}

function build(
  rows: {
    deposits?: object[];
    handovers?: object[];
    disputes?: object[];
    orders?: object[];
  } = {},
) {
  const deposits = repoReturning(rows.deposits ?? []);
  const handovers = repoReturning(rows.handovers ?? []);
  const disputes = repoReturning(rows.disputes ?? []);
  // Năm hạn thêm 17/11 đọc ứng viên từ bảng đơn; mặc định không có ứng viên nào.
  const orders = repoReturning(rows.orders ?? []);
  const orderCancel = {
    declineRefund: jest.fn().mockResolvedValue('KEEP_PICKUP_FEE'),
    closeOrder: jest
      .fn()
      .mockResolvedValue({ customerRefund: 0n, declaredReturn: 0n }),
  };
  const manager = {
    findOne: jest.fn(),
    update: jest.fn().mockResolvedValue(undefined),
    increment: jest.fn().mockResolvedValue(undefined),
  };
  // Mỗi lần gọi transaction = một transaction riêng; callback ném lỗi thì transaction ném lại y như TypeORM.
  const dataSource = {
    transaction: jest.fn((work: (m: EntityManager) => Promise<unknown>) =>
      work(manager as unknown as EntityManager),
    ),
  };
  const orderState = { lock: jest.fn(), apply: jest.fn() };
  const handoverService = {
    cancelForUnpaidDeposit: jest.fn().mockResolvedValue(undefined),
    finalizeReturn: jest.fn().mockResolvedValue(NOW),
  };
  const disputesService = {
    escalateDispute: jest.fn<Promise<boolean>, [unknown, string, Date]>(),
  };
  const notifications = {
    notifyOrderProviderSafe: jest.fn().mockResolvedValue(undefined),
    notifyOrderPartiesSafe: jest
      .fn<Promise<void>, [unknown, unknown]>()
      .mockResolvedValue(undefined),
    notifyAdminsSafe: jest.fn().mockResolvedValue(undefined),
  };
  const service = new OrderDeadlinesService(
    deposits.repo as unknown as Repository<SecurityDeposit>,
    handovers.repo as unknown as Repository<Handover>,
    disputes.repo as unknown as Repository<Dispute>,
    dataSource as unknown as DataSource,
    orderState as unknown as OrderStateService,
    handoverService as unknown as HandoverService,
    disputesService as unknown as DisputesService,
    orders.repo as unknown as Repository<ServiceOrder>,
    orderCancel as unknown as OrderCancelService,
    { get: jest.fn() } as unknown as ConfigService,
    notifications as unknown as NotificationsService,
  );
  return {
    service,
    manager,
    dataSource,
    orderState,
    handoverService,
    disputesService,
    notifications,
    builders: {
      deposits: deposits.builder,
      handovers: handovers.builder,
      disputes: disputes.builder,
      orders: orders.builder,
    },
  };
}

describe('OrderDeadlinesService', () => {
  let logError: jest.SpyInstance<void, unknown[]>;

  beforeEach(() => {
    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    (settleOrder as jest.Mock)
      .mockReset()
      .mockResolvedValue({ becameFaultExit: null });
  });

  afterEach(() => {
    logError.mockRestore();
  });

  describe('escalateDisputes', () => {
    it('mỗi tranh chấp một transaction; lỗi ở một dòng chỉ ghi log, dòng sau vẫn chạy; chỉ đếm dòng thật sự chuyển', async () => {
      const t = build({
        disputes: [
          { id: 'd1', serviceOrderId: 'o1' },
          { id: 'd2', serviceOrderId: 'o2' },
          { id: 'd3', serviceOrderId: 'o3' },
          { id: 'd4', serviceOrderId: 'o4' },
        ],
      });
      t.disputesService.escalateDispute
        .mockResolvedValueOnce(true)
        .mockRejectedValueOnce(new Error('deadlock detected'))
        // Hai bên vừa đồng ý đúng lúc quét → bỏ qua êm, không tính.
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      await expect(t.service.escalateDisputes(NOW)).resolves.toBe(2);

      expect(t.dataSource.transaction).toHaveBeenCalledTimes(4);
      expect(
        t.disputesService.escalateDispute.mock.calls.map((call) => [
          call[1],
          call[2],
        ]),
      ).toEqual([
        ['d1', NOW],
        ['d2', NOW],
        ['d3', NOW],
        ['d4', NOW],
      ]);
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0][0]).toContain('d2');
      expect(logError.mock.calls[0][0]).toContain('o2');
    });

    it('lọc NEGOTIATING đã quá hạn theo `now` truyền vào, giới hạn mỗi lượt', async () => {
      const t = build();
      await expect(t.service.escalateDisputes(NOW)).resolves.toBe(0);
      const b = t.builders.disputes;
      expect(b.where).toHaveBeenCalledWith('d.status = :status', {
        status: 'NEGOTIATING',
      });
      expect(b.andWhere).toHaveBeenCalledWith('d.negotiationDueAt <= :now', {
        now: NOW,
      });
      expect(b.limit).toHaveBeenCalledWith(SWEEP_BATCH_SIZE);
      expect(t.dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('expireUnpaidDeposits', () => {
    it('khoá đơn → kiểm lại khoản còn PENDING + đã quá hạn → huỷ với lý do hết hạn 2 giờ', async () => {
      const t = build({ deposits: [{ id: 'dep1', serviceOrderId: 'o1' }] });
      t.orderState.lock.mockResolvedValue({ id: 'o1' });
      t.manager.findOne.mockResolvedValue({ id: 'dep1', dueAt: PAST });

      await expect(t.service.expireUnpaidDeposits(NOW)).resolves.toBe(1);

      expect(t.handoverService.cancelForUnpaidDeposit).toHaveBeenCalledWith(
        t.manager,
        'o1',
        UNPAID_DEPOSIT_EXPIRED_REASON,
        // Hệ thống tự huỷ → cancelled_by = SYSTEM (vườn tự bấm huỷ mới là PROVIDER).
        'SYSTEM',
      );
      expect(UNPAID_DEPOSIT_EXPIRED_REASON).toContain('2 giờ');
      // Khoá đơn TRƯỚC khoản bảo đảm (cùng thứ tự với webhook / nút huỷ → không khoá chéo).
      expect(t.orderState.lock.mock.invocationCallOrder[0]).toBeLessThan(
        t.manager.findOne.mock.invocationCallOrder[0],
      );
    });

    it('vườn vừa nộp / vừa huỷ (không còn PENDING), hoặc hạn bị dời về sau → bỏ qua êm, không ghi lỗi', async () => {
      const t = build({
        deposits: [
          { id: 'dep1', serviceOrderId: 'o1' },
          { id: 'dep2', serviceOrderId: 'o2' },
          { id: 'dep3', serviceOrderId: 'o3' },
        ],
      });
      t.orderState.lock
        .mockResolvedValueOnce({ id: 'o1' })
        .mockResolvedValueOnce({ id: 'o2' })
        .mockResolvedValueOnce(null);
      t.manager.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'dep2', dueAt: FUTURE });

      await expect(t.service.expireUnpaidDeposits(NOW)).resolves.toBe(0);

      expect(t.handoverService.cancelForUnpaidDeposit).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
    });

    it('huỷ một đơn ném lỗi → ghi log kèm id, đơn kế tiếp vẫn được huỷ', async () => {
      const t = build({
        deposits: [
          { id: 'dep1', serviceOrderId: 'o1' },
          { id: 'dep2', serviceOrderId: 'o2' },
        ],
      });
      t.orderState.lock.mockImplementation((_m: unknown, id: string) =>
        Promise.resolve({ id }),
      );
      t.manager.findOne.mockResolvedValue({ dueAt: PAST });
      t.handoverService.cancelForUnpaidDeposit
        .mockRejectedValueOnce(new Error('ESCROW_BALANCE_INSUFFICIENT'))
        .mockResolvedValueOnce({ becameFaultExit: null });

      await expect(t.service.expireUnpaidDeposits(NOW)).resolves.toBe(1);

      expect(t.handoverService.cancelForUnpaidDeposit).toHaveBeenCalledTimes(2);
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0][0]).toContain('dep1');
    });
  });

  describe('autoConfirmReturns', () => {
    const candidate = [{ id: 'h1', serviceOrderId: 'o1' }];

    it('đơn còn chờ khách + phiên quá 48 giờ → COMPLETED, phiên AUTO_CONFIRMED, chia tiền không hoàn không đền', async () => {
      const t = build({ handovers: candidate });
      const order = { id: 'o1', status: 'RETURN_AWAITING_CONFIRM' };
      t.orderState.lock.mockResolvedValue(order);
      t.manager.findOne.mockResolvedValue({
        id: 'h1',
        customerConfirmDueAt: PAST,
      });

      await expect(t.service.autoConfirmReturns(NOW)).resolves.toBe(1);

      expect(t.orderState.apply).toHaveBeenCalledWith(
        t.manager,
        order,
        'COMPLETED',
      );
      expect(t.handoverService.finalizeReturn).toHaveBeenCalledWith(
        t.manager,
        'h1',
        'AUTO_CONFIRMED',
      );
      // Không truyền R / C → mặc định 0 / 0.
      expect(settleOrder).toHaveBeenCalledWith(t.manager, order, NOW, HOLD_MS);
    });

    it.each([
      ['khách vừa mở tranh chấp (đơn DISPUTED)', 'DISPUTED', null],
      ['khách vừa bấm xác nhận (đơn COMPLETED)', 'COMPLETED', null],
      ['phiên không còn AWAITING_CUSTOMER', 'RETURN_AWAITING_CONFIRM', null],
      [
        'chưa tới hạn 48 giờ',
        'RETURN_AWAITING_CONFIRM',
        { id: 'h1', customerConfirmDueAt: FUTURE },
      ],
    ])('%s → bỏ qua êm, không đổi gì', async (_name, status, handover) => {
      const t = build({ handovers: candidate });
      t.orderState.lock.mockResolvedValue({ id: 'o1', status });
      t.manager.findOne.mockResolvedValue(handover);

      await expect(t.service.autoConfirmReturns(NOW)).resolves.toBe(0);

      expect(t.orderState.apply).not.toHaveBeenCalled();
      expect(t.handoverService.finalizeReturn).not.toHaveBeenCalled();
      expect(settleOrder).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
    });

    it('lần chia vừa ghi "qua cửa" (vườn im lặng chưa được quét) → báo hai bên EARLY_RETURN_BECAME_FAULT_EXIT đúng 1 lần, sau commit', async () => {
      const t = build({ handovers: candidate });
      const order = {
        id: 'o1',
        orderCode: 'LC-1',
        customerId: 'c1',
        providerId: 'p1',
        status: 'RETURN_AWAITING_CONFIRM',
      };
      t.orderState.lock.mockResolvedValue(order);
      t.manager.findOne.mockResolvedValue({
        id: 'h1',
        customerConfirmDueAt: PAST,
      });
      const faultExitAt = new Date('2026-11-16T03:00:00.000Z');
      (settleOrder as jest.Mock).mockResolvedValueOnce({
        becameFaultExit: { faultExitAt, reasons: ['CARE_FEEDBACK_FAULT'] },
      });

      await expect(t.service.autoConfirmReturns(NOW)).resolves.toBe(1);

      const sent = t.notifications.notifyOrderPartiesSafe.mock.calls.filter(
        ([, payload]) =>
          (payload as { customer: { metadata?: { event?: string } } }).customer
            .metadata?.event === 'EARLY_RETURN_BECAME_FAULT_EXIT',
      );
      expect(sent).toHaveLength(1);
      expect(sent[0][0]).toBe(order);
      expect(sent[0][1]).toMatchObject({
        customer: {
          metadata: {
            reasons: ['CARE_FEEDBACK_FAULT'],
            faultExitAt: faultExitAt.toISOString(),
          },
        },
        provider: { metadata: { event: 'EARLY_RETURN_BECAME_FAULT_EXIT' } },
      });
    });

    it('chia tiền lỗi ở đơn đầu → ghi log, đơn sau vẫn tự hoàn tất', async () => {
      const t = build({
        handovers: [
          { id: 'h1', serviceOrderId: 'o1' },
          { id: 'h2', serviceOrderId: 'o2' },
        ],
      });
      t.orderState.lock.mockImplementation((_m: unknown, id: string) =>
        Promise.resolve({ id, status: 'RETURN_AWAITING_CONFIRM' }),
      );
      t.manager.findOne.mockResolvedValue({
        id: 'h',
        customerConfirmDueAt: PAST,
      });
      (settleOrder as jest.Mock)
        .mockRejectedValueOnce(new Error('ESCROW_BALANCE_INSUFFICIENT'))
        .mockResolvedValueOnce({ becameFaultExit: null });

      await expect(t.service.autoConfirmReturns(NOW)).resolves.toBe(1);

      expect(settleOrder).toHaveBeenCalledTimes(2);
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0][0]).toContain('h1');
    });
  });

  describe('chặng trả cây (nhắc 6 giờ / trễ hạn / chờ xét bỏ cây)', () => {
    const HOUR_MS = 60 * 60 * 1000;
    const returning = (over: object = {}) => ({
      id: 'o1',
      orderCode: 'LC-1',
      customerId: 'c1',
      providerId: 'p1',
      status: 'IN_CARE',
      returnDueAt: new Date(NOW.getTime() + 5 * HOUR_MS),
      returnRemindedAt: null,
      returnLateAt: null,
      ...over,
    });

    it('nhắc vườn: lọc hạn trong 6 giờ tới, khoá đơn, ghi return_reminded_at, báo vườn RETURN_DUE_SOON', async () => {
      const t = build({ orders: [{ id: 'o1' }] });
      t.orderState.lock.mockResolvedValue(returning());

      await expect(t.service.remindReturnsDue(NOW)).resolves.toBe(1);
      expect(t.builders.orders.andWhere).toHaveBeenCalledWith(
        'o.returnDueAt <= :remindFrom',
        { remindFrom: new Date(NOW.getTime() + 6 * HOUR_MS) },
      );
      expect(t.builders.orders.limit).toHaveBeenCalledWith(SWEEP_BATCH_SIZE);
      expect(t.manager.update).toHaveBeenCalledWith(
        ServiceOrder,
        { id: 'o1' },
        { returnRemindedAt: NOW },
      );
      expect(t.notifications.notifyOrderProviderSafe).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        expect.objectContaining({
          type: 'SYSTEM_ANNOUNCEMENT',
          refEntity: 'ORDER',
          refId: 'o1',
          metadata: expect.objectContaining({
            event: 'RETURN_DUE_SOON',
            orderCode: 'LC-1',
          }) as unknown,
        }),
      );
    });

    it('nhắc vườn: sau khi khoá thấy đã nhắc / hạn bị dời ra xa → bỏ qua êm, không ghi, không báo', async () => {
      const t = build({ orders: [{ id: 'o1' }, { id: 'o2' }] });
      t.orderState.lock
        .mockResolvedValueOnce(returning({ returnRemindedAt: PAST }))
        .mockResolvedValueOnce(
          returning({
            id: 'o2',
            returnDueAt: new Date(NOW.getTime() + 7 * HOUR_MS),
          }),
        );

      await expect(t.service.remindReturnsDue(NOW)).resolves.toBe(0);
      expect(t.manager.update).not.toHaveBeenCalled();
      expect(t.notifications.notifyOrderProviderSafe).not.toHaveBeenCalled();
    });

    it('trễ hạn: ghi return_late_at, vườn +1 lần trả trễ, báo hai bên + Admin RETURN_LATE; không đổi trạng thái', async () => {
      const t = build({ orders: [{ id: 'o1' }] });
      t.orderState.lock.mockResolvedValue(
        returning({ status: 'RETURN_IN_PROGRESS', returnDueAt: PAST }),
      );

      await expect(t.service.flagLateReturns(NOW)).resolves.toBe(1);
      expect(t.manager.update).toHaveBeenCalledWith(
        ServiceOrder,
        { id: 'o1' },
        { returnLateAt: NOW },
      );
      expect(t.manager.increment).toHaveBeenCalledWith(
        ProviderProfile,
        { id: 'p1' },
        'lateReturnCount',
        1,
      );
      expect(t.orderState.apply).not.toHaveBeenCalled();
      const parties = t.notifications.notifyOrderPartiesSafe.mock
        .calls[0][1] as {
        customer: { metadata: { event: string } };
        provider: { metadata: { event: string } };
      };
      expect(parties.customer.metadata.event).toBe('RETURN_LATE');
      expect(parties.provider.metadata.event).toBe('RETURN_LATE');
      expect(t.notifications.notifyAdminsSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            event: 'RETURN_LATE',
          }) as unknown,
        }),
      );
    });

    it('trễ hạn: đơn đã đánh dấu trễ (lượt quét chồng nhau) → không cộng lần trễ lần 2', async () => {
      const t = build({ orders: [{ id: 'o1' }] });
      t.orderState.lock.mockResolvedValue(
        returning({ returnDueAt: PAST, returnLateAt: PAST }),
      );

      await expect(t.service.flagLateReturns(NOW)).resolves.toBe(0);
      expect(t.manager.increment).not.toHaveBeenCalled();
      expect(t.notifications.notifyAdminsSafe).not.toHaveBeenCalled();
    });

    it('chờ xét bỏ cây: vắng 1 lần quá 48 giờ chưa chọn giờ → abandon_review_at, báo Admin ABANDON_REVIEW', async () => {
      const t = build({ orders: [{ id: 'o1' }] });
      const absentReportedAt = new Date(NOW.getTime() - 48 * HOUR_MS - 60_000);
      t.orderState.lock.mockResolvedValue({
        id: 'o1',
        orderCode: 'LC-1',
        customerId: 'c1',
        providerId: 'p1',
        status: 'IN_CARE',
        customerAbsentCount: 1,
        absentReportedAt,
        redeliveryAt: null,
        abandonReviewAt: null,
        abandonedAt: null,
      });

      await expect(t.service.flagAbandonReviews(NOW)).resolves.toBe(1);
      expect(t.builders.orders.andWhere).toHaveBeenCalledWith(
        'o.absentReportedAt < :cutoff',
        { cutoff: new Date(NOW.getTime() - 48 * HOUR_MS) },
      );
      expect(t.manager.update).toHaveBeenCalledWith(
        ServiceOrder,
        { id: 'o1' },
        { abandonReviewAt: NOW },
      );
      expect(t.notifications.notifyAdminsSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          refId: 'o1',
          metadata: expect.objectContaining({
            event: 'ABANDON_REVIEW',
          }) as unknown,
        }),
      );
      expect(t.notifications.notifyOrderPartiesSafe).not.toHaveBeenCalled();
    });

    it('chờ xét bỏ cây: khách vừa chọn giờ giao lại ngay trước khi khoá → bỏ qua êm', async () => {
      const t = build({ orders: [{ id: 'o1' }] });
      t.orderState.lock.mockResolvedValue({
        id: 'o1',
        status: 'IN_CARE',
        customerAbsentCount: 1,
        absentReportedAt: new Date(NOW.getTime() - 49 * HOUR_MS),
        redeliveryAt: FUTURE,
        abandonReviewAt: null,
        abandonedAt: null,
      });

      await expect(t.service.flagAbandonReviews(NOW)).resolves.toBe(0);
      expect(t.manager.update).not.toHaveBeenCalled();
    });
  });

  describe('sweep (tác vụ 1 phút)', () => {
    it('gọi lần lượt ba hạn với cùng một `now`, trả số dòng từng hạn', async () => {
      const t = build();
      const order: string[] = [];
      // Ghi kỳ bỏ lỡ + phản ánh im lặng chạy TRƯỚC tự xác nhận trả cây (đơn chia tiền trong lượt đã đủ sự việc).
      jest.spyOn(t.service, 'recordMissedReports').mockImplementation(() => {
        order.push('misses');
        return Promise.resolve(0);
      });
      jest.spyOn(t.service, 'recordSilentFeedbacks').mockImplementation(() => {
        order.push('silence');
        return Promise.resolve(0);
      });
      const deposits = jest
        .spyOn(t.service, 'expireUnpaidDeposits')
        .mockImplementation(() => {
          order.push('deposits');
          return Promise.resolve(1);
        });
      const returns = jest
        .spyOn(t.service, 'autoConfirmReturns')
        .mockImplementation(() => {
          order.push('returns');
          return Promise.resolve(2);
        });
      const disputes = jest
        .spyOn(t.service, 'escalateDisputes')
        .mockImplementation(() => {
          order.push('disputes');
          return Promise.resolve(3);
        });

      await expect(t.service.sweep(NOW)).resolves.toEqual({
        expiredDeposits: 1,
        autoConfirmedReturns: 2,
        escalatedDisputes: 3,
        expiredOrders: 0,
        cancelledUnsigned: 0,
        cancelledUnpaid: 0,
        cancelledNoShows: 0,
        cancelledUnconfirmed: 0,
        remindedReturns: 0,
        lateReturns: 0,
        abandonReviews: 0,
        missedReports: 0,
        feedbackReplyReminders: 0,
        silentFeedbacks: 0,
        feedbackAdminReminders: 0,
        feedbackExitReminders: 0,
      });
      expect(order).toEqual([
        'misses',
        'silence',
        'deposits',
        'returns',
        'disputes',
      ]);
      expect(deposits).toHaveBeenCalledWith(NOW);
      expect(returns).toHaveBeenCalledWith(NOW);
      expect(disputes).toHaveBeenCalledWith(NOW);
    });

    it('cờ running: lượt trước chưa xong thì lượt sau bỏ qua (null); xong rồi thì chạy lại được', async () => {
      const t = build();
      let release!: (value: number) => void;
      // Bước đầu tiên của lượt quét là ghi kỳ bỏ lỡ (chạy trước tự xác nhận trả cây).
      const first = jest
        .spyOn(t.service, 'recordMissedReports')
        .mockImplementationOnce(
          () => new Promise<number>((resolve) => (release = resolve)),
        );

      const running = t.service.sweep(NOW);
      await expect(t.service.sweep(NOW)).resolves.toBeNull();
      expect(first).toHaveBeenCalledTimes(1);

      release(0);
      await expect(running).resolves.toEqual({
        expiredDeposits: 0,
        autoConfirmedReturns: 0,
        escalatedDisputes: 0,
        expiredOrders: 0,
        cancelledUnsigned: 0,
        cancelledUnpaid: 0,
        cancelledNoShows: 0,
        cancelledUnconfirmed: 0,
        remindedReturns: 0,
        lateReturns: 0,
        abandonReviews: 0,
        missedReports: 0,
        feedbackReplyReminders: 0,
        silentFeedbacks: 0,
        feedbackAdminReminders: 0,
        feedbackExitReminders: 0,
      });
      await expect(t.service.sweep(NOW)).resolves.not.toBeNull();
      expect(first).toHaveBeenCalledTimes(2);
    });

    it('một hạn hỏng ngay từ câu lọc (mất kết nối) → ghi log, hai hạn còn lại vẫn chạy, cờ running được nhả', async () => {
      const t = build();
      jest
        .spyOn(t.service, 'expireUnpaidDeposits')
        .mockRejectedValue(new Error('connection terminated'));
      const returns = jest
        .spyOn(t.service, 'autoConfirmReturns')
        .mockResolvedValue(1);
      const disputes = jest
        .spyOn(t.service, 'escalateDisputes')
        .mockResolvedValue(1);

      await expect(t.service.sweep(NOW)).resolves.toEqual({
        expiredDeposits: 0,
        autoConfirmedReturns: 1,
        escalatedDisputes: 1,
        expiredOrders: 0,
        cancelledUnsigned: 0,
        cancelledUnpaid: 0,
        cancelledNoShows: 0,
        cancelledUnconfirmed: 0,
        remindedReturns: 0,
        lateReturns: 0,
        abandonReviews: 0,
        missedReports: 0,
        feedbackReplyReminders: 0,
        silentFeedbacks: 0,
        feedbackAdminReminders: 0,
        feedbackExitReminders: 0,
      });
      expect(returns).toHaveBeenCalledTimes(1);
      expect(disputes).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledTimes(1);
      await expect(t.service.sweep(NOW)).resolves.not.toBeNull();
    });
  });
});
