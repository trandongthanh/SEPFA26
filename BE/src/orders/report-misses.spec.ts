import type { ServiceOrder } from './entities/service-order.entity';
import {
  finalReportPending,
  missesToRecord,
  openReportToRemind,
} from './report-misses';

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

describe('openReportToRemind (nhắc 07:00 kỳ đang mở)', () => {
  // Nhận 09:00 01/12 → ngày 1 = 01/12; gói 30/7: kỳ 1 nộp 06–08/12, kỳ 5 chỉ ngày 30 (30/12).
  const morning = order({ careStartedAt: vn('2026-12-01T09:00:00') });

  it('07:00 05/12 kỳ 1 chưa mở → không nhắc', () => {
    expect(
      openReportToRemind(morning, [], vn('2026-12-05T07:00:00')),
    ).toBeNull();
  });

  it('07:00 06/12 và 07/12 → nhắc kỳ 1/5, hạn 08/12, chưa phải ngày cuối', () => {
    for (const day of ['06', '07']) {
      const r = openReportToRemind(morning, [], vn(`2026-12-${day}T07:00:00`));
      expect(r).toMatchObject({
        totalPeriods: 5,
        closesOn: '08/12',
        isLastDay: false,
      });
      expect(r?.period.periodIndex).toBe(1);
    }
  });

  it('07:00 08/12 → nhắc ngày cuối; đã nộp kỳ 1 → không nhắc', () => {
    const now = vn('2026-12-08T07:00:00');
    expect(openReportToRemind(morning, [], now)?.isLastDay).toBe(true);
    expect(openReportToRemind(morning, [1], now)).toBeNull();
  });

  it('kỳ 5 chỉ ngày 30/12 → nhắc ngày cuối', () => {
    const r = openReportToRemind(
      morning,
      [1, 2, 3, 4],
      vn('2026-12-30T07:00:00'),
    );
    expect(r).toMatchObject({ closesOn: '30/12', isLastDay: true });
    expect(r?.period.periodIndex).toBe(5);
  });

  it('đơn cũ (không bản chụp gói) → null', () => {
    expect(
      openReportToRemind(
        order({ packageSnapshot: null }),
        [],
        vn('2026-12-06T07:00:00'),
      ),
    ).toBeNull();
  });
});
