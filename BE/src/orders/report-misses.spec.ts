import type { ServiceOrder } from './entities/service-order.entity';
import { finalReportPending, missesToRecord } from './report-misses';

const vn = (iso: string) => new Date(`${iso}+07:00`);
const DAY = 24 * 60 * 60 * 1000;

// Gói 30 ngày / 7 ngày một lần, có bản chụp gói.
const order = (over: Partial<ServiceOrder> = {}) =>
  ({
    status: 'IN_CARE',
    careStartedAt: vn('2026-12-01T14:00:00'),
    careDueAt: new Date(vn('2026-12-01T14:00:00').getTime() + 30 * DAY),
    serviceEndAt: null,
    durationDaysSnapshot: 30,
    reportFrequencySnapshot: 7,
    packageSnapshot: { careSchedule: [] },
    ...over,
  }) as unknown as ServiceOrder;

describe('finalReportPending (chặn trả cây khi chưa nộp kỳ cuối)', () => {
  // Nhận 14:00 01/12 → ngày 1 = 02/12, ngày 30 = 31/12; hạn chăm 14:00 31/12; kỳ 5 nộp trong 31/12.
  it('14:00 31/12, kỳ 5 chưa nộp → chặn (trả kỳ 5); đã nộp → không chặn', () => {
    const now = vn('2026-12-31T14:00:00');
    expect(finalReportPending(order(), [1, 2, 3, 4], now)?.periodIndex).toBe(5);
    expect(finalReportPending(order(), [1, 2, 3, 4, 5], now)).toBeNull();
  });

  it('00:00 01/01 cửa sổ kỳ 5 đã đóng → không chặn (kỳ 5 sẽ ghi bỏ lỡ)', () => {
    expect(
      finalReportPending(order(), [], vn('2027-01-01T00:00:00')),
    ).toBeNull();
  });

  it('nhận cây 09:00 01/12 → hạn chăm 09:00 31/12, cửa sổ kỳ 5 (30/12) đã đóng → không bao giờ chặn', () => {
    const morning = order({
      careStartedAt: vn('2026-12-01T09:00:00'),
      careDueAt: new Date(vn('2026-12-01T09:00:00').getTime() + 30 * DAY),
    });
    expect(
      finalReportPending(morning, [], vn('2026-12-31T09:00:00')),
    ).toBeNull();
  });

  it('chưa hết hạn chăm / khách lấy sớm / đơn cũ không bản chụp → không chặn', () => {
    expect(
      finalReportPending(order(), [], vn('2026-12-31T13:59:00')),
    ).toBeNull();
    expect(
      finalReportPending(
        order({ serviceEndAt: vn('2026-12-31T10:00:00') }),
        [],
        vn('2026-12-31T14:00:00'),
      ),
    ).toBeNull();
    expect(
      finalReportPending(
        order({ packageSnapshot: null }),
        [],
        vn('2026-12-31T14:00:00'),
      ),
    ).toBeNull();
  });
});

describe('missesToRecord', () => {
  it('chỉ kỳ MISSED chưa ghi: 17/12 (nhận 14:00 01/12 → kỳ 1 = 07–09/12, kỳ 2 = 14–16/12) → kỳ 1, 2; đã ghi cả hai → []', () => {
    const now = vn('2026-12-17T08:00:00');
    expect(
      missesToRecord(order(), now, undefined).map((p) => p.periodIndex),
    ).toEqual([1, 2]);
    expect(missesToRecord(order(), now, new Set([1, 2]))).toEqual([]);
  });

  it('lấy sớm khi kỳ 1 đang mở (08/12) → không ghi kỳ 1; đơn cũ → []', () => {
    const early = order({ serviceEndAt: vn('2026-12-08T10:00:00') });
    expect(missesToRecord(early, vn('2026-12-17T08:00:00'), undefined)).toEqual(
      [],
    );
    expect(
      missesToRecord(
        order({ packageSnapshot: null }),
        vn('2026-12-17T08:00:00'),
        undefined,
      ),
    ).toEqual([]);
  });
});
