import type { ConfigService } from '@nestjs/config';
import { DEFAULT_DISBURSE_HOLD_MINUTES, disburseHoldMs } from './settle-order';

const config = (value: unknown) =>
  ({ get: jest.fn(() => value) }) as unknown as ConfigService;

describe('disburseHoldMs', () => {
  it('không đặt env → mặc định 4320 phút (3 ngày)', () => {
    expect(DEFAULT_DISBURSE_HOLD_MINUTES).toBe(4320);
    expect(disburseHoldMs(config(undefined))).toBe(3 * 24 * 60 * 60 * 1000);
  });

  it('env = 0 (máy demo) → chi ngay, không rơi về mặc định', () => {
    expect(disburseHoldMs(config(0))).toBe(0);
  });

  it('env = 5 phút → 300.000 ms', () => {
    expect(disburseHoldMs(config(5))).toBe(300_000);
  });
});
