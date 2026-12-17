import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { CustomerProfile } from '../customers/entities/customer-profile.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { expireAddon } from './addon-expiry';
import { refundPaidAddon } from './addon-refund';
import { EarlyReturnService } from './early-return.service';
import { ServiceOrder } from './entities/service-order.entity';
import type { OrderStateService } from './order-state.service';

jest.mock('./addon-expiry', () => ({ expireAddon: jest.fn() }));
jest.mock('./addon-refund', () => ({ refundPaidAddon: jest.fn() }));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Đơn mẫu: chăm từ 08:00 01/12 (+07), gói 30 ngày; khách bấm lấy sớm 14:00 10/12 (+07) = 07:00Z.
const CARE_START = new Date('2026-12-01T01:00:00Z');
const NOW = new Date('2026-12-10T07:00:00Z');

const baseOrder = (over: Partial<ServiceOrder> = {}): ServiceOrder =>
  ({
    id: 'order-1',
    orderCode: 'LC-0001',
    customerId: 'customer-1',
    providerId: 'provider-1',
    status: 'IN_CARE',
    careStartedAt: CARE_START,
    careDueAt: new Date(CARE_START.getTime() + 30 * DAY),
    serviceEndAt: null,
    returnDueAt: null,
    customerAbsentCount: 0,
    absentReportedAt: null,
    redeliveryAt: null,
    ...over,
  }) as ServiceOrder;

const addon = (id: string, status: string) => ({
  id,
  status,
  addonCode: `AO-${id}`,
  price: '100000',
  customerFee: '6000',
});

describe('EarlyReturnService', () => {
  const customerRepo = { findOne: jest.fn() };
  const orderRepo = { findOne: jest.fn() };
  const manager = { find: jest.fn(), update: jest.fn() };
  const dataSource = {
    transaction: jest.fn((cb: (m: typeof manager) => unknown) => cb(manager)),
  };
  const orderState = { lock: jest.fn() };
  const notifications = { notifyOrderProviderSafe: jest.fn() };
  let service: EarlyReturnService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW });
    customerRepo.findOne.mockResolvedValue({ id: 'customer-1' });
    orderRepo.findOne.mockResolvedValue(baseOrder());
    orderState.lock.mockResolvedValue(baseOrder());
    manager.find.mockResolvedValue([]);
    service = new EarlyReturnService(
      orderRepo as unknown as Repository<ServiceOrder>,
      customerRepo as unknown as Repository<CustomerProfile>,
      {} as Repository<ProviderProfile>,
      dataSource as unknown as DataSource,
      orderState as unknown as OrderStateService,
      {} as ConfigService,
      notifications as unknown as NotificationsService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('request — lấy cây về sớm', () => {
    it('không phải đơn của khách → 404 ORDER_NOT_FOUND', async () => {
      orderRepo.findOne.mockResolvedValue(null);
      await expect(service.request('acc-1', 'order-1', {})).rejects.toThrow(
        new NotFoundException('ORDER_NOT_FOUND'),
      );
    });

    it('đơn không IN_CARE → 409 INVALID_STATE_TRANSITION', async () => {
      orderState.lock.mockResolvedValue(
        baseOrder({ status: 'RETURN_IN_PROGRESS' }),
      );
      await expect(service.request('acc-1', 'order-1', {})).rejects.toThrow(
        new ConflictException('INVALID_STATE_TRANSITION'),
      );
    });

    it('đã bấm rồi → 409 EARLY_RETURN_ALREADY_REQUESTED', async () => {
      orderState.lock.mockResolvedValue(
        baseOrder({ serviceEndAt: new Date(NOW.getTime() - HOUR) }),
      );
      await expect(service.request('acc-1', 'order-1', {})).rejects.toThrow(
        new ConflictException('EARLY_RETURN_ALREADY_REQUESTED'),
      );
    });

    it('đúng mốc hết hạn chăm → 409 CARE_ALREADY_DUE', async () => {
      orderState.lock.mockResolvedValue(baseOrder({ careDueAt: NOW }));
      await expect(service.request('acc-1', 'order-1', {})).rejects.toThrow(
        new ConflictException('CARE_ALREADY_DUE'),
      );
    });

    it('đã có lần báo vắng → 409 RETURN_ABSENCE_PENDING', async () => {
      orderState.lock.mockResolvedValue(baseOrder({ customerAbsentCount: 1 }));
      await expect(service.request('acc-1', 'order-1', {})).rejects.toThrow(
        new ConflictException('RETURN_ABSENCE_PENDING'),
      );
    });

    it.each([
      ['thiếu quyết định cho add-on PAID', []],
      [
        'addonId lạ',
        [
          { addonId: 'a-paid', decision: 'KEEP' },
          { addonId: 'a-la', decision: 'CANCEL' },
        ],
      ],
      [
        'trùng addonId',
        [
          { addonId: 'a-paid', decision: 'KEEP' },
          { addonId: 'a-paid', decision: 'CANCEL' },
        ],
      ],
      [
        'quyết định cho add-on không PAID',
        [{ addonId: 'a-pending', decision: 'CANCEL' }],
      ],
    ])('%s → 400 ADDON_DECISION_REQUIRED', async (_label, decisions) => {
      manager.find.mockResolvedValue([
        addon('a-paid', 'PAID'),
        addon('a-pending', 'PENDING'),
      ]);
      await expect(
        service.request('acc-1', 'order-1', {
          addonDecisions: decisions as never,
        }),
      ).rejects.toThrow(new BadRequestException('ADDON_DECISION_REQUIRED'));
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('hợp lệ: PENDING/ACCEPTED hết hạn EARLY_RETURN, CANCEL hoàn 106.000, KEEP giữ; ghi hạn trả +24 giờ', async () => {
      const pending = addon('a-pending', 'PENDING');
      const accepted = addon('a-accepted', 'ACCEPTED');
      const cancel = addon('a-cancel', 'PAID');
      const keep = addon('a-keep', 'PAID');
      manager.find.mockResolvedValue([pending, accepted, cancel, keep]);

      const result = await service.request('acc-1', 'order-1', {
        addonDecisions: [
          { addonId: 'a-cancel', decision: 'CANCEL' },
          { addonId: 'a-keep', decision: 'KEEP' },
        ],
      });

      // Khoá ĐƠN trước, rồi mới khoá ĐỀ XUẤT.
      expect(orderState.lock).toHaveBeenCalledWith(manager, 'order-1');
      expect(manager.find).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        }),
      );
      expect(expireAddon).toHaveBeenCalledTimes(2);
      expect(expireAddon).toHaveBeenCalledWith(
        manager,
        pending,
        'EARLY_RETURN',
        NOW,
      );
      expect(expireAddon).toHaveBeenCalledWith(
        manager,
        accepted,
        'EARLY_RETURN',
        NOW,
      );
      expect(refundPaidAddon).toHaveBeenCalledTimes(1);
      expect(refundPaidAddon).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ id: 'order-1' }),
        cancel,
        NOW,
        expect.objectContaining({
          byAccountId: 'acc-1',
          reason: 'Khách huỷ khi lấy cây về sớm',
        }),
      );
      const returnDueAt = new Date('2026-12-11T07:00:00Z');
      expect(manager.update).toHaveBeenCalledWith(
        ServiceOrder,
        { id: 'order-1' },
        {
          serviceEndAt: NOW,
          returnDueAt,
          returnRemindedAt: null,
          faultMissedDays: null,
        },
      );
      expect(result).toEqual({
        orderId: 'order-1',
        serviceEndAt: NOW,
        returnDueAt,
        earlyReturn: null,
        refundedAddons: [{ addonId: 'a-cancel', amount: '106000' }],
      });
      expect(notifications.notifyOrderProviderSafe).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'order-1' }),
        expect.objectContaining({
          type: 'SYSTEM_ANNOUNCEMENT',
          refEntity: 'ORDER',
          refId: 'order-1',
          metadata: expect.objectContaining({
            event: 'EARLY_RETURN_REQUESTED',
            returnDueAt: returnDueAt.toISOString(),
          }) as unknown,
        }),
      );
    });

    it('không có add-on, body rỗng → OK, không hoàn gì', async () => {
      const result = await service.request('acc-1', 'order-1', {});
      expect(result.refundedAddons).toEqual([]);
      expect(refundPaidAddon).not.toHaveBeenCalled();
    });

    it('now lấy SAU khi khoá đơn: chờ khoá 2 giây thì serviceEndAt = lúc có khoá', async () => {
      const afterLock = new Date(NOW.getTime() + 2000);
      orderState.lock.mockImplementation(() => {
        jest.setSystemTime(afterLock);
        return Promise.resolve(baseOrder());
      });
      const result = await service.request('acc-1', 'order-1', {});
      expect(result.serviceEndAt).toEqual(afterLock);
      expect(manager.update).toHaveBeenCalledWith(
        ServiceOrder,
        { id: 'order-1' },
        expect.objectContaining({ serviceEndAt: afterLock }),
      );
    });

    it('chờ khoá vượt qua hạn chăm → 409 CARE_ALREADY_DUE (kiểm bằng now sau khoá)', async () => {
      const careDueAt = new Date(NOW.getTime() + 1000);
      orderState.lock.mockImplementation(() => {
        jest.setSystemTime(careDueAt);
        return Promise.resolve(baseOrder({ careDueAt }));
      });
      await expect(service.request('acc-1', 'order-1', {})).rejects.toThrow(
        new ConflictException('CARE_ALREADY_DUE'),
      );
    });

    it('đồng hồ lệch: now < careStartedAt vài ms → serviceEndAt = careStartedAt (không ghi mốc trước lúc bắt đầu chăm)', async () => {
      const careStartedAt = new Date(NOW.getTime() + 5);
      orderState.lock.mockResolvedValue(baseOrder({ careStartedAt }));
      const result = await service.request('acc-1', 'order-1', {});
      expect(result.serviceEndAt).toEqual(careStartedAt);
      expect(manager.update).toHaveBeenCalledWith(
        ServiceOrder,
        { id: 'order-1' },
        {
          serviceEndAt: careStartedAt,
          returnDueAt: new Date(NOW.getTime() + DAY),
          returnRemindedAt: null,
          faultMissedDays: null,
        },
      );
    });
  });

  describe('reschedule — chọn lại giờ giao', () => {
    // Báo vắng 18:00 01/12 (+07) = 11:00Z; khách chọn lúc 20:00 01/12 (+07) = 13:00Z.
    const ABSENT_AT = new Date('2026-12-01T11:00:00Z');
    const PICK_NOW = new Date('2026-12-01T13:00:00Z');
    const absentOrder = (over: Partial<ServiceOrder> = {}) =>
      baseOrder({
        customerAbsentCount: 1,
        absentReportedAt: ABSENT_AT,
        ...over,
      });

    beforeEach(() => {
      jest.setSystemTime(PICK_NOW);
      orderState.lock.mockResolvedValue(absentOrder());
    });

    it('không phải đơn của khách → 404 ORDER_NOT_FOUND', async () => {
      customerRepo.findOne.mockResolvedValue(null);
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-02T19:00:00+07:00',
        }),
      ).rejects.toThrow(new NotFoundException('ORDER_NOT_FOUND'));
    });

    it.each([
      ['chưa có lần vắng', { customerAbsentCount: 0, absentReportedAt: null }],
      ['đơn không IN_CARE', { status: 'RETURN_IN_PROGRESS' as const }],
    ])('%s → 409 RESCHEDULE_NOT_AVAILABLE', async (_label, over) => {
      orderState.lock.mockResolvedValue(absentOrder(over));
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-02T19:00:00+07:00',
        }),
      ).rejects.toThrow(new ConflictException('RESCHEDULE_NOT_AVAILABLE'));
    });

    it.each([
      ['đã chọn giờ rồi', { redeliveryAt: new Date('2026-12-02T12:00:00Z') }],
      ['đã vắng 2 lần', { customerAbsentCount: 2 }],
    ])('%s → 409 RESCHEDULE_ALREADY_USED', async (_label, over) => {
      orderState.lock.mockResolvedValue(absentOrder(over));
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-02T19:00:00+07:00',
        }),
      ).rejects.toThrow(new ConflictException('RESCHEDULE_ALREADY_USED'));
    });

    it('quá 48 giờ sau báo vắng (1 ms) → 409 RESCHEDULE_WINDOW_CLOSED', async () => {
      jest.setSystemTime(new Date(ABSENT_AT.getTime() + 48 * HOUR + 1));
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-03T18:00:00+07:00',
        }),
      ).rejects.toThrow(new ConflictException('RESCHEDULE_WINDOW_CLOSED'));
    });

    it('3 giờ cuối của khung 48 giờ (báo vắng + 45 giờ + 1 ms, + 48 giờ) → 409 RESCHEDULE_WINDOW_CLOSED, không phải TOO_SOON', async () => {
      for (const offset of [45 * HOUR + 1, 48 * HOUR]) {
        jest.setSystemTime(new Date(ABSENT_AT.getTime() + offset));
        await expect(
          service.reschedule('acc-1', 'order-1', {
            redeliveryAt: '2026-12-03T18:00:00+07:00',
          }),
        ).rejects.toThrow(new ConflictException('RESCHEDULE_WINDOW_CLOSED'));
      }
    });

    it('đúng báo vắng + 45 giờ (15:00 03/12) vẫn chọn được 18:00 03/12', async () => {
      jest.setSystemTime(new Date(ABSENT_AT.getTime() + 45 * HOUR));
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-03T18:00:00+07:00',
        }),
      ).resolves.toBeDefined();
    });

    it('giờ chọn < bây giờ + 3 giờ − 5 phút → 400 REDELIVERY_TOO_SOON', async () => {
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-01T22:54:59+07:00',
        }),
      ).rejects.toThrow(new BadRequestException('REDELIVERY_TOO_SOON'));
    });

    it('sai số 5 phút: FE gửi redeliveryEarliest lấy từ GET trước đó (sớm hơn bây giờ + 3 giờ ≤ 5 phút) → vẫn nhận', async () => {
      for (const hhmm of ['22:55:00', '22:59:00']) {
        await expect(
          service.reschedule('acc-1', 'order-1', {
            redeliveryAt: `2026-12-01T${hhmm}+07:00`,
          }),
        ).resolves.toBeDefined();
      }
    });

    it('giờ chọn > báo vắng + 48 giờ → 400 REDELIVERY_TOO_LATE', async () => {
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-03T18:01:00+07:00',
        }),
      ).rejects.toThrow(new BadRequestException('REDELIVERY_TOO_LATE'));
    });

    it('hợp lệ 19:00 02/12 → hạn trả 19:30, đặt lại nhắc, không đụng returnLateAt; báo vườn', async () => {
      const result = await service.reschedule('acc-1', 'order-1', {
        redeliveryAt: '2026-12-02T19:00:00+07:00',
      });
      const redeliveryAt = new Date('2026-12-02T12:00:00Z');
      const returnDueAt = new Date('2026-12-02T12:30:00Z');
      expect(manager.update).toHaveBeenCalledWith(
        ServiceOrder,
        { id: 'order-1' },
        { redeliveryAt, returnDueAt, returnRemindedAt: null },
      );
      expect(result).toEqual({ orderId: 'order-1', redeliveryAt, returnDueAt });
      expect(notifications.notifyOrderProviderSafe).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          type: 'SYSTEM_ANNOUNCEMENT',
          metadata: expect.objectContaining({
            event: 'REDELIVERY_SCHEDULED',
          }) as unknown,
        }),
      );
    });

    it('hai mốc biên đều được: đúng bây giờ + 3 giờ và đúng báo vắng + 48 giờ', async () => {
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-01T23:00:00+07:00',
        }),
      ).resolves.toBeDefined();
      await expect(
        service.reschedule('acc-1', 'order-1', {
          redeliveryAt: '2026-12-03T18:00:00+07:00',
        }),
      ).resolves.toBeDefined();
    });
  });
});
