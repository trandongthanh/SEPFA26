import type { EntityManager } from 'typeorm';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { markFaultExit } from './fault-exit';

// EntityManager giả: cột fault_exit_at của 1 đơn + bộ đếm bỏ đơn của vườn.
function fakeManager() {
  const state = { faultExitAt: null as Date | null, cancelled: 0 };
  const manager = {
    createQueryBuilder: () => {
      let at: Date | null = null;
      const builder = {
        update: () => builder,
        set: (value: { faultExitAt: Date }) => {
          at = value.faultExitAt;
          return builder;
        },
        where: () => builder,
        andWhere: () => builder,
        // WHERE fault_exit_at IS NULL: chỉ lần đầu đổi được dòng.
        execute: () => {
          if (state.faultExitAt !== null) {
            return Promise.resolve({ affected: 0 });
          }
          state.faultExitAt = at;
          return Promise.resolve({ affected: 1 });
        },
      };
      return builder;
    },
    increment: jest.fn((entity: unknown, where: unknown, column: string) => {
      expect(entity).toBe(ProviderProfile);
      expect(where).toEqual({ id: 'provider-1' });
      expect(column).toBe('cancelledOrderCount');
      state.cancelled += 1;
      return Promise.resolve();
    }),
  };
  return { manager: manager as unknown as EntityManager, state };
}

describe('markFaultExit', () => {
  const T = new Date('2026-12-14T02:00:00.000Z');
  const F = new Date('2026-12-14T03:00:00.000Z');

  it('gọi 2 lần (cửa mở vì bỏ báo cáo lúc bấm, rồi phản ánh thành lỗi) → ghi 1 lần, vườn +1 bỏ đơn đúng 1 lần', async () => {
    const { manager, state } = fakeManager();
    const order: { id: string; providerId: string; faultExitAt?: Date | null } =
      { id: 'order-1', providerId: 'provider-1', faultExitAt: null };
    expect(await markFaultExit(manager, order, T)).toBe(true);
    expect(order.faultExitAt).toEqual(T);
    expect(await markFaultExit(manager, order, F)).toBe(false);
    expect(state).toEqual({ faultExitAt: T, cancelled: 1 });
    // Mốc đã ghi không bị lần sau đè.
    expect(order.faultExitAt).toEqual(T);
  });
});
