import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { CustomerProfile } from '../customers/entities/customer-profile.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { closeAddonsForReturn } from './addon-expiry';
import { refundPaidAddon } from './addon-refund';
import type { CancelReturnDto } from './dto/cancel-return.dto';
import { Handover } from './entities/handover.entity';
import { HandoverCancelPhoto } from './entities/handover-cancel-photo.entity';
import type { Plant } from './entities/plant.entity';
import type { ServiceOrder } from './entities/service-order.entity';
import { HandoverService } from './handover.service';
import type { OrderCancelService } from './order-cancel.service';
import type { OrderStateService } from './order-state.service';

jest.mock('./addon-expiry', () => ({
  closeAddonsForCancel: jest.fn(),
  closeAddonsForRejectedPlants: jest.fn(),
  closeAddonsForReturn: jest.fn(),
}));
jest.mock('./addon-refund', () => ({ refundPaidAddon: jest.fn() }));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-10T07:00:00Z');
// Địa chỉ lấy cây (Q1, TP.HCM); ảnh tại cổng ≈ 0 m, ảnh ở Thủ Đức ≈ 10 km.
const PICKUP = { lat: '10.776900', lng: '106.700900' };
const NEAR = {
  photoUrl: 'https://x/cong.jpg',
  gpsLat: 10.7769,
  gpsLng: 106.7009,
};
const FAR = { photoUrl: 'https://x/xa.jpg', gpsLat: 10.85, gpsLng: 106.77 };

const order = (over: Partial<ServiceOrder> = {}): ServiceOrder =>
  ({
    id: 'order-1',
    orderCode: 'LC-0001',
    customerId: 'customer-1',
    providerId: 'provider-1',
    status: 'RETURN_IN_PROGRESS',
    careStartedAt: new Date(NOW.getTime() - 9 * DAY),
    careDueAt: new Date(NOW.getTime() + 21 * DAY),
    pickupGpsLat: PICKUP.lat,
    pickupGpsLng: PICKUP.lng,
    serviceEndAt: null,
    returnDueAt: new Date(NOW.getTime() + 2 * HOUR),
    returnLateAt: null,
    customerAbsentCount: 0,
    absentReportedAt: null,
    redeliveryAt: null,
    abandonReviewAt: null,
    ...over,
  }) as ServiceOrder;

describe('HandoverService — trả cây (lấy sớm / khách vắng)', () => {
  const orderRepo = { findOne: jest.fn() };
  const providerRepo = { findOne: jest.fn() };
  const handoverRepo = { findOne: jest.fn() };
  const manager = {
    find: jest.fn(),
    findOne: jest.fn(),
    save: jest.fn((v: unknown) => Promise.resolve(v)),
    create: jest.fn((_e: unknown, v: object) => v),
    update: jest.fn(),
  };
  const dataSource = {
    transaction: jest.fn((cb: (m: typeof manager) => unknown) => cb(manager)),
  };
  const orderState = { transition: jest.fn() };
  const notifications = {
    notifyOrderCustomerSafe: jest.fn(),
    notifyAdminsSafe: jest.fn(),
  };
  let service: HandoverService;
  let locked: ServiceOrder;

  const absentDto = (photos = [NEAR]): CancelReturnDto => ({
    reason: 'Gọi 3 cuộc không nghe',
    reasonCode: 'CUSTOMER_ABSENT',
    photos,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW });
    providerRepo.findOne.mockResolvedValue({
      id: 'provider-1',
      verificationStatus: 'APPROVED',
    });
    orderRepo.findOne.mockResolvedValue(order());
    handoverRepo.findOne.mockResolvedValue({ id: 'handover-out' });
    locked = order({ status: 'IN_CARE' });
    orderState.transition.mockImplementation(() => Promise.resolve(locked));
    manager.find.mockResolvedValue([]);
    manager.findOne.mockResolvedValue({ id: 'handover-out' });
    service = new HandoverService(
      orderRepo as unknown as Repository<ServiceOrder>,
      {} as Repository<Plant>,
      handoverRepo as unknown as Repository<Handover>,
      {} as Repository<CustomerProfile>,
      providerRepo as unknown as Repository<ProviderProfile>,
      dataSource as unknown as DataSource,
      orderState as unknown as OrderStateService,
      {} as OrderCancelService,
      {} as ConfigService,
      notifications as unknown as NotificationsService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('cancelReturn', () => {
    it('OTHER (mặc định): như cũ, không dừng hạn trả, không đổi lần vắng', async () => {
      const result = await service.cancelReturn('acc-p', 'order-1', {
        reason: 'Xe hỏng',
      });
      expect(result).toEqual({ status: 'IN_CARE', customerAbsentCount: 0 });
      expect(locked.returnDueAt).toEqual(new Date(NOW.getTime() + 2 * HOUR));
      // Phiên OUT tìm + khoá trong transaction (sau khi khoá đơn), update kèm điều kiện còn IN_PROGRESS.
      expect(manager.findOne).toHaveBeenCalledWith(Handover, {
        where: {
          serviceOrderId: 'order-1',
          handoverType: 'OUT',
          status: 'IN_PROGRESS',
        },
        lock: { mode: 'pessimistic_write' },
      });
      expect(handoverRepo.findOne).not.toHaveBeenCalled();
      expect(manager.update).toHaveBeenCalledWith(
        Handover,
        { id: 'handover-out', status: 'IN_PROGRESS' },
        {
          status: 'CANCELLED',
          note: 'Xe hỏng',
          cancelReasonCode: 'OTHER',
        },
      );
      expect(notifications.notifyOrderCustomerSafe).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ type: 'RETURN_CANCELLED' }),
      );
    });

    it('vắng lần 1 hợp lệ: lưu ảnh kèm khoảng cách, +1 lần vắng, dừng hạn trả, báo khách kèm hạn chọn giờ', async () => {
      const result = await service.cancelReturn(
        'acc-p',
        'order-1',
        absentDto([NEAR, FAR]),
      );
      expect(result).toEqual({ status: 'IN_CARE', customerAbsentCount: 1 });
      expect(locked.absentReportedAt).toEqual(NOW);
      expect(locked.returnDueAt).toBeNull();
      expect(locked.abandonReviewAt).toBeNull();
      expect(manager.create).toHaveBeenCalledWith(
        HandoverCancelPhoto,
        expect.objectContaining({ handoverId: 'handover-out', distanceM: 0 }),
      );
      expect(manager.update).toHaveBeenCalledWith(
        Handover,
        { id: 'handover-out', status: 'IN_PROGRESS' },
        expect.objectContaining({ cancelReasonCode: 'CUSTOMER_ABSENT' }),
      );
      // Báo vắng 14:00 10/12 (giờ VN) → hạn 48 giờ 14:00 12/12; phải bấm chọn trước 11:00 12/12 (+45 giờ).
      expect(notifications.notifyOrderCustomerSafe).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          type: 'SYSTEM_ANNOUNCEMENT',
          body: expect.stringContaining(
            'Vui lòng chọn lại giờ giao trước 11:00 12/12.',
          ) as unknown,
          metadata: expect.objectContaining({
            event: 'CUSTOMER_ABSENT',
            rescheduleDeadline: new Date(
              NOW.getTime() + 48 * HOUR,
            ).toISOString(),
            rescheduleChooseBy: new Date(
              NOW.getTime() + 45 * HOUR,
            ).toISOString(),
          }) as unknown,
        }),
      );
      expect(notifications.notifyAdminsSafe).not.toHaveBeenCalled();
    });

    it('vắng lần 2 trong [giờ giao lại, +30 phút] → chờ Admin, báo Admin ABANDON_REVIEW', async () => {
      locked = order({
        status: 'IN_CARE',
        customerAbsentCount: 1,
        absentReportedAt: new Date(NOW.getTime() - DAY),
        redeliveryAt: new Date(NOW.getTime() - 30 * 60 * 1000),
      });
      const result = await service.cancelReturn(
        'acc-p',
        'order-1',
        absentDto(),
      );
      expect(result.customerAbsentCount).toBe(2);
      expect(locked.abandonReviewAt).toEqual(NOW);
      expect(notifications.notifyAdminsSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            event: 'ABANDON_REVIEW',
          }) as unknown,
        }),
      );
    });

    it('đã vắng 2 lần → 409 ABSENCE_LIMIT_REACHED', async () => {
      locked = order({ status: 'IN_CARE', customerAbsentCount: 2 });
      await expect(
        service.cancelReturn('acc-p', 'order-1', absentDto()),
      ).rejects.toThrow(new ConflictException('ABSENCE_LIMIT_REACHED'));
    });

    it('vắng lần 2 lúc giờ giao lại + 31 phút (đã quá hạn trả) → vẫn nhận, không còn mốc trên', async () => {
      locked = order({
        status: 'IN_CARE',
        customerAbsentCount: 1,
        absentReportedAt: new Date(NOW.getTime() - DAY),
        redeliveryAt: new Date(NOW.getTime() - 31 * 60 * 1000),
      });
      const result = await service.cancelReturn(
        'acc-p',
        'order-1',
        absentDto(),
      );
      expect(result.customerAbsentCount).toBe(2);
    });

    it.each([
      ['chưa chọn giờ giao lại', null],
      ['trước giờ giao lại 1 ms', new Date(NOW.getTime() + 1)],
    ])('vắng lần 2 %s → 409 CUSTOMER_ABSENT_OUTSIDE_WINDOW', async (_l, at) => {
      locked = order({
        status: 'IN_CARE',
        customerAbsentCount: 1,
        redeliveryAt: at,
      });
      await expect(
        service.cancelReturn('acc-p', 'order-1', absentDto()),
      ).rejects.toThrow(
        new ConflictException('CUSTOMER_ABSENT_OUTSIDE_WINDOW'),
      );
    });

    it('0 ảnh → 400 ABSENCE_PHOTO_REQUIRED', async () => {
      await expect(
        service.cancelReturn('acc-p', 'order-1', absentDto([])),
      ).rejects.toThrow(new BadRequestException('ABSENCE_PHOTO_REQUIRED'));
    });

    it('không ảnh nào ≤ 500 m (kể cả ảnh không GPS) → 400 ABSENCE_GPS_TOO_FAR, không lưu ảnh', async () => {
      await expect(
        service.cancelReturn(
          'acc-p',
          'order-1',
          absentDto([FAR, { photoUrl: 'https://x/nogps.jpg' } as typeof NEAR]),
        ),
      ).rejects.toThrow(new BadRequestException('ABSENCE_GPS_TOO_FAR'));
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('đơn không có toạ độ hợp lệ → bỏ qua kiểm GPS, vẫn lưu ảnh', async () => {
      locked = order({
        status: 'IN_CARE',
        pickupGpsLat: 'abc' as unknown as string,
      });
      const result = await service.cancelReturn(
        'acc-p',
        'order-1',
        absentDto([FAR]),
      );
      expect(result.customerAbsentCount).toBe(1);
    });

    it.each([
      ['chuỗi rỗng', ''],
      ['null', null],
    ])(
      'toạ độ lấy cây %s → coi như không có toạ độ (không phải 0,0): bỏ qua GPS, distanceM = null',
      async (_l, value) => {
        locked = order({
          status: 'IN_CARE',
          pickupGpsLat: value as unknown as string,
          pickupGpsLng: value as unknown as string,
        });
        const result = await service.cancelReturn(
          'acc-p',
          'order-1',
          absentDto([FAR]),
        );
        expect(result.customerAbsentCount).toBe(1);
        expect(manager.create).toHaveBeenCalledWith(
          HandoverCancelPhoto,
          expect.objectContaining({
            handoverId: 'handover-out',
            distanceM: null,
          }),
        );
      },
    );

    it('không còn phiên OUT đang mở lúc đã khoá đơn → 500 HANDOVER_NOT_FOUND, không ghi gì', async () => {
      manager.findOne.mockResolvedValue(null);
      await expect(
        service.cancelReturn('acc-p', 'order-1', absentDto()),
      ).rejects.toThrow(new InternalServerErrorException('HANDOVER_NOT_FOUND'));
      expect(manager.save).not.toHaveBeenCalled();
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('ảnh vắng gắn đúng phiên vừa khoá trong transaction', async () => {
      manager.findOne.mockResolvedValue({ id: 'handover-locked' });
      await service.cancelReturn('acc-p', 'order-1', absentDto());
      expect(manager.create).toHaveBeenCalledWith(
        HandoverCancelPhoto,
        expect.objectContaining({ handoverId: 'handover-locked' }),
      );
      expect(manager.update).toHaveBeenCalledWith(
        Handover,
        { id: 'handover-locked', status: 'IN_PROGRESS' },
        expect.anything(),
      );
    });
  });

  describe('startReturn', () => {
    beforeEach(() => {
      locked = order({ status: 'RETURN_IN_PROGRESS' });
      manager.save.mockImplementation((v: unknown) =>
        Promise.resolve({ id: 'handover-new', ...(v as object) }),
      );
    });

    it('đơn thường chưa hết hạn chăm → 409 CARE_NOT_DUE', async () => {
      orderRepo.findOne.mockResolvedValue(order({ status: 'IN_CARE' }));
      await expect(service.startReturn('acc-p', 'order-1')).rejects.toThrow(
        new ConflictException('CARE_NOT_DUE'),
      );
    });

    it.each([
      [
        'vắng 1 lần, khách chưa chọn lại giờ',
        { customerAbsentCount: 1, redeliveryAt: null },
        'AWAITING_REDELIVERY_TIME',
      ],
      [
        'vắng 2 lần, chờ Admin xét bỏ cây',
        { customerAbsentCount: 2, redeliveryAt: NOW, abandonReviewAt: NOW },
        'AWAITING_ADMIN_REVIEW',
      ],
    ])(
      '%s → 409 %s (kiểm trên bản đã khoá), không mở phiên',
      async (_l, over, code) => {
        orderRepo.findOne.mockResolvedValue(
          order({ status: 'IN_CARE', serviceEndAt: NOW }),
        );
        locked = order({
          status: 'RETURN_IN_PROGRESS',
          serviceEndAt: NOW,
          ...over,
        });
        await expect(service.startReturn('acc-p', 'order-1')).rejects.toThrow(
          new ConflictException(code),
        );
        expect(manager.save).not.toHaveBeenCalled();
        expect(closeAddonsForReturn).not.toHaveBeenCalled();
      },
    );

    it('đơn đã chọn lại giờ giao → mở phiên dù chưa hết hạn chăm', async () => {
      orderRepo.findOne.mockResolvedValue(
        order({ status: 'IN_CARE', customerAbsentCount: 1, redeliveryAt: NOW }),
      );
      locked = order({
        status: 'RETURN_IN_PROGRESS',
        customerAbsentCount: 1,
        redeliveryAt: NOW,
      });
      await expect(service.startReturn('acc-p', 'order-1')).resolves.toEqual({
        handoverId: 'handover-new',
        status: 'RETURN_IN_PROGRESS',
      });
      expect(refundPaidAddon).not.toHaveBeenCalled();
    });

    it('đơn lấy sớm: add-on PAID (khách chọn Giữ, chưa xong) → hệ thống tự hoàn rồi mới đóng add-on', async () => {
      orderRepo.findOne.mockResolvedValue(
        order({ status: 'IN_CARE', serviceEndAt: NOW }),
      );
      locked = order({ status: 'RETURN_IN_PROGRESS', serviceEndAt: NOW });
      const keep = { id: 'a-keep', status: 'PAID', addonCode: 'AO-1' };
      manager.find.mockResolvedValue([keep]);
      await service.startReturn('acc-p', 'order-1');
      expect(manager.find).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        }),
      );
      expect(refundPaidAddon).toHaveBeenCalledWith(
        manager,
        locked,
        keep,
        NOW,
        expect.objectContaining({
          byAccountId: null,
          reason: 'Tự hoàn: chưa làm xong lúc mở phiên trả',
        }),
      );
      expect(closeAddonsForReturn).toHaveBeenCalled();
    });
  });
});
