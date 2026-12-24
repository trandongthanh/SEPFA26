import { ConflictException } from '@nestjs/common';
import { In, type EntityManager } from 'typeorm';
import {
  closeAddonsForCancel,
  closeAddonsForRejectedPlants,
  expireAddon,
  expireOverdueAddons,
  restartAddonRespondWindow,
} from './addon-expiry';
import type { AddonStatus } from './addon-rules';
import { AddonProposal } from './entities/addon-proposal.entity';

/**
 * Các hàm đóng / gia hạn đề xuất add-on chạy trong transaction của nơi gọi — test bằng manager giả:
 * kiểm câu tìm (khoá dòng, lọc đúng), đề xuất nào bị đóng với lý do gì, và khi nào phải ném 409.
 */
describe('addon-expiry', () => {
  let find: jest.Mock;
  let update: jest.Mock;
  let findOneByOrFail: jest.Mock;
  let manager: EntityManager;
  const now = new Date('2026-12-01T10:00:00.000Z');

  const proposal = (
    id: string,
    status: AddonStatus,
    extra: Partial<AddonProposal> = {},
  ) =>
    Object.assign(new AddonProposal(), {
      id,
      serviceOrderId: 'order-1',
      status,
      respondDueAt: new Date('2026-11-01T00:00:00.000Z'),
      paymentDueAt: null,
      expiredReason: null,
      expiredAt: null,
      ...extra,
    });

  beforeEach(() => {
    find = jest.fn();
    update = jest.fn().mockResolvedValue({ affected: 1 });
    findOneByOrFail = jest.fn();
    manager = { find, update, findOneByOrFail } as unknown as EntityManager;
  });

  describe('expireAddon', () => {
    it('câu UPDATE kèm trạng thái lúc đọc → chỉ ghi khi dòng chưa ai đổi', async () => {
      const accepted = proposal('a', 'ACCEPTED');
      const result = await expireAddon(manager, accepted, 'NOT_PAID', now);
      expect(update).toHaveBeenCalledWith(
        AddonProposal,
        { id: 'a', status: 'ACCEPTED' },
        { status: 'EXPIRED', expiredReason: 'NOT_PAID', expiredAt: now },
      );
      expect(result).toBe(accepted);
      expect(result.status).toBe('EXPIRED');
      expect(findOneByOrFail).not.toHaveBeenCalled();
    });

    it('0 dòng bị đổi (tiền vừa về) → trả đề xuất đọc lại từ DB', async () => {
      const paid = proposal('a', 'PAID');
      update.mockResolvedValue({ affected: 0 });
      findOneByOrFail.mockResolvedValue(paid);
      const result = await expireAddon(
        manager,
        proposal('a', 'ACCEPTED'),
        'NOT_PAID',
        now,
      );
      expect(findOneByOrFail).toHaveBeenCalledWith(AddonProposal, { id: 'a' });
      expect(result).toBe(paid);
    });

    it('đề xuất đã PAID → 409, không ghi', async () => {
      await expect(
        expireAddon(manager, proposal('a', 'PAID'), 'NOT_PAID', now),
      ).rejects.toThrow(ConflictException);
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('closeAddonsForCancel', () => {
    it('khoá dòng mọi đề xuất đang mở; PENDING → EXPIRED / ORDER_CANCELLED', async () => {
      const a = proposal('a', 'PENDING');
      const b = proposal('b', 'PENDING');
      find.mockResolvedValue([a, b]);

      await closeAddonsForCancel(manager, 'order-1', now);

      expect(find).toHaveBeenCalledWith(AddonProposal, {
        where: {
          serviceOrderId: 'order-1',
          status: In(['PENDING', 'ACCEPTED', 'PAID']),
        },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      for (const item of [a, b]) {
        expect(item).toMatchObject({
          status: 'EXPIRED',
          expiredReason: 'ORDER_CANCELLED',
          expiredAt: now,
        });
      }
      expect(update).toHaveBeenCalledTimes(2);
    });

    it('không có đề xuất nào → không ghi gì', async () => {
      find.mockResolvedValue([]);
      await closeAddonsForCancel(manager, 'order-1', now);
      expect(update).not.toHaveBeenCalled();
    });

    it.each(['ACCEPTED', 'PAID'] as const)(
      'gặp đề xuất %s (không thể có trước IN_CARE) → 409 ADDON_OPEN, không đóng cái nào',
      async (status) => {
        const pending = proposal('a', 'PENDING');
        find.mockResolvedValue([pending, proposal('b', status)]);
        await expect(
          closeAddonsForCancel(manager, 'order-1', now),
        ).rejects.toThrow(new ConflictException('ADDON_OPEN'));
        expect(update).not.toHaveBeenCalled();
        expect(pending.status).toBe('PENDING');
      },
    );
  });

  describe('closeAddonsForRejectedPlants', () => {
    it('chỉ đóng đề xuất gắn cây bị từ chối → EXPIRED / PLANT_REJECTED', async () => {
      const onRejected = proposal('a', 'PENDING', { plantId: 'plant-x' });
      find.mockResolvedValue([onRejected]);

      await closeAddonsForRejectedPlants(manager, 'order-1', ['plant-x'], now);

      expect(find).toHaveBeenCalledWith(AddonProposal, {
        where: {
          serviceOrderId: 'order-1',
          plantId: In(['plant-x']),
          status: In(['PENDING', 'ACCEPTED', 'PAID']),
        },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      expect(onRejected).toMatchObject({
        status: 'EXPIRED',
        expiredReason: 'PLANT_REJECTED',
        expiredAt: now,
      });
    });

    it('không có cây nào bị từ chối → không truy vấn, không ghi', async () => {
      await closeAddonsForRejectedPlants(manager, 'order-1', [], now);
      expect(find).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it('gặp ACCEPTED trên cây bị từ chối → 409 ADDON_OPEN', async () => {
      find.mockResolvedValue([
        proposal('a', 'ACCEPTED', { plantId: 'plant-x' }),
      ]);
      await expect(
        closeAddonsForRejectedPlants(manager, 'order-1', ['plant-x'], now),
      ).rejects.toThrow(new ConflictException('ADDON_OPEN'));
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('restartAddonRespondWindow', () => {
    it('đặt lại hạn trả lời mọi đề xuất PENDING = lúc vào IN_CARE + 48 giờ, trả số đề xuất', async () => {
      find.mockResolvedValue([
        proposal('a', 'PENDING'),
        proposal('b', 'PENDING'),
      ]);

      expect(await restartAddonRespondWindow(manager, 'order-1', now)).toBe(2);
      expect(find).toHaveBeenCalledWith(AddonProposal, {
        where: { serviceOrderId: 'order-1', status: 'PENDING' },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      expect(update).toHaveBeenCalledWith(
        AddonProposal,
        { id: In(['a', 'b']) },
        { respondDueAt: new Date('2026-12-03T10:00:00.000Z') },
      );
    });

    it('không có đề xuất chờ → trả 0, không ghi', async () => {
      find.mockResolvedValue([]);
      expect(await restartAddonRespondWindow(manager, 'order-1', now)).toBe(0);
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('expireOverdueAddons', () => {
    it('đơn chưa IN_CARE: PENDING quá hạn ghi lúc tạo vẫn giữ nguyên', async () => {
      const pending = proposal('a', 'PENDING');
      find.mockResolvedValue([pending]);
      await expireOverdueAddons(
        manager,
        'order-1',
        now,
        'HANDOVER_IN_PROGRESS',
      );
      expect(pending.status).toBe('PENDING');
      expect(update).not.toHaveBeenCalled();
    });

    it('đơn IN_CARE: PENDING quá hạn → EXPIRED / NO_RESPONSE', async () => {
      const pending = proposal('a', 'PENDING');
      find.mockResolvedValue([pending]);
      await expireOverdueAddons(manager, 'order-1', now, 'IN_CARE');
      expect(pending).toMatchObject({
        status: 'EXPIRED',
        expiredReason: 'NO_RESPONSE',
      });
    });
  });
});
