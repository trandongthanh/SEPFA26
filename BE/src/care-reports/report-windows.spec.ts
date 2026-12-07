import {
  reportPeriodStates,
  careDay1Key,
  careDayOf,
  checkEnvironment,
  reportWindows,
  vnDayStart,
  windowOfDay,
} from './report-windows';

const vn = (iso: string) => new Date(`${iso}+07:00`);
const span = (w: { openDay: number; closeDay: number }) => [
  w.openDay,
  w.closeDay,
];

describe('reportWindows', () => {
  it('30 ngày, 7 ngày/lần → 6–8, 13–15, 20–22, 27–29, kỳ cuối chỉ ngày 30', () => {
    expect(reportWindows(30, 7).map(span)).toEqual([
      [6, 8],
      [13, 15],
      [20, 22],
      [27, 29],
      [30, 30],
    ]);
  });

  it('kỳ cuối không vượt ngày cuối gói: 28 ngày, 7 ngày/lần → kỳ 4 là 27–28', () => {
    expect(reportWindows(28, 7).map(span)).toEqual([
      [6, 8],
      [13, 15],
      [20, 22],
      [27, 28],
    ]);
  });

  it('tần suất 3 ngày: cửa sổ sát nhau nhưng không chồng (2–4, 5–7, …)', () => {
    expect(reportWindows(9, 3).map(span)).toEqual([
      [2, 4],
      [5, 7],
      [8, 9],
    ]);
  });

  it('kỳ cuối chỉ cách kỳ trước 1 ngày → ngày cuối gói dành cho kỳ cuối, kỳ trước bị cắt 1 ngày', () => {
    expect(reportWindows(15, 7).map(span)).toEqual([
      [6, 8],
      [13, 14],
      [15, 15],
    ]);
    expect(reportWindows(7, 3).map(span)).toEqual([
      [2, 4],
      [5, 6],
      [7, 7],
    ]);
    expect(reportWindows(10, 3).map(span)).toEqual([
      [2, 4],
      [5, 7],
      [8, 9],
      [10, 10],
    ]);
    expect(reportWindows(8, 7).map(span)).toEqual([
      [6, 7],
      [8, 8],
    ]);
    // Mọi gói 1–90 ngày, tần suất 3–30: cửa sổ nào cũng mở ≤ đóng, không chồng, đủ ⌈ngày/tần suất⌉ kỳ.
    for (let d = 1; d <= 90; d++) {
      for (let f = 3; f <= Math.min(30, d); f++) {
        const ws = reportWindows(d, f);
        expect(ws).toHaveLength(Math.ceil(d / f));
        ws.forEach((w, i) => {
          expect(w.openDay).toBeLessThanOrEqual(w.closeDay);
          expect(w.closeDay).toBeLessThanOrEqual(d);
          if (i > 0) {
            expect(w.openDay).toBeGreaterThan(ws[i - 1].closeDay);
          }
        });
      }
    }
  });

  it('tần suất 1–2 ngày → chỉ đúng ngày báo cáo', () => {
    expect(reportWindows(6, 2).map(span)).toEqual([
      [2, 2],
      [4, 4],
      [6, 6],
    ]);
    expect(reportWindows(3, 1).map(span)).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  it('lấy cây về sớm ngày 18 → chỉ còn kỳ có ngày báo cáo ≤ 18, giữ đúng số kỳ', () => {
    expect(
      reportWindows(30, 7, 18).map((w) => [w.periodIndex, w.reportDay]),
    ).toEqual([
      [1, 7],
      [2, 14],
    ]);
  });

  it('windowOfDay: ngày 9–12 nằm giữa hai cửa sổ → null', () => {
    const windows = reportWindows(30, 7);
    expect(windowOfDay(windows, 8)!.periodIndex).toBe(1);
    expect(windowOfDay(windows, 9)).toBeNull();
    expect(windowOfDay(windows, 12)).toBeNull();
    expect(windowOfDay(windows, 13)!.periodIndex).toBe(2);
    expect(windowOfDay(windows, 29)!.periodIndex).toBe(4);
    expect(windowOfDay(windows, 30)!.periodIndex).toBe(5);
  });
});

describe('careDayOf / vnDayStart', () => {
  it('nhận cây 09:00 01/12 (trước 12:00): 23:59 01/12 là ngày 1, 00:00 02/12 là ngày 2', () => {
    const start = vn('2026-12-01T09:00:00');
    expect(careDayOf(start, vn('2026-12-01T23:59:00'))).toBe(1);
    expect(careDayOf(start, vn('2026-12-02T00:00:00'))).toBe(2);
    expect(careDayOf(start, vn('2026-12-08T10:00:00'))).toBe(8);
  });

  it('mốc 12:00 làm tròn tới nửa đêm gần nhất: 11:59 → ngày 1 = 01/12; 12:00 và 23:30 → ngày 1 = 02/12', () => {
    expect(careDay1Key(vn('2026-12-01T11:59:59'))).toBe('2026-12-01');
    expect(careDay1Key(vn('2026-12-01T12:00:00'))).toBe('2026-12-02');
    expect(careDay1Key(vn('2026-12-31T23:30:00'))).toBe('2027-01-01');
    // Đơn chị Lan: gói 7 ngày, nhận 23:30 01/12 → tối 01/12 là ngày 0 (chưa có kỳ), 08/12 là ngày 7.
    const lan = vn('2026-12-01T23:30:00');
    expect(careDayOf(lan, vn('2026-12-01T23:45:00'))).toBe(0);
    expect(careDayOf(lan, vn('2026-12-02T08:00:00'))).toBe(1);
    expect(careDayOf(lan, vn('2026-12-08T20:00:00'))).toBe(7);
    expect(windowOfDay(reportWindows(7, 1), 0)).toBeNull();
  });

  it('vnDayStart: ngày 9 = 00:00 09/12 giờ VN (nhận sáng 01/12); nhận 22:00 01/12 → ngày 9 = 00:00 10/12', () => {
    expect(vnDayStart(vn('2026-12-01T09:00:00'), 9).toISOString()).toBe(
      '2026-12-08T17:00:00.000Z',
    );
    expect(vnDayStart(vn('2026-12-01T22:00:00'), 9).toISOString()).toBe(
      '2026-12-09T17:00:00.000Z',
    );
  });
});

describe('checkEnvironment', () => {
  const env = {
    tempMinC: 22,
    tempMaxC: 32,
    humidityMinPct: 65,
    humidityMaxPct: 80,
    lightMinLux: 10000,
    lightMaxLux: 20000,
  };

  it('trong khoảng (tính cả hai đầu) → IN_RANGE, outOfRange false', () => {
    expect(
      checkEnvironment(
        { airTemperature: 32, airHumidity: 65, lightIntensity: 15000 },
        env,
      ),
    ).toEqual({
      temperature: 'IN_RANGE',
      humidity: 'IN_RANGE',
      light: 'IN_RANGE',
      outOfRange: false,
    });
  });

  it('35 °C → HIGH, ẩm 60% → LOW, outOfRange true', () => {
    expect(
      checkEnvironment(
        { airTemperature: 35, airHumidity: 60, lightIntensity: 15000 },
        env,
      ),
    ).toEqual({
      temperature: 'HIGH',
      humidity: 'LOW',
      light: 'IN_RANGE',
      outOfRange: true,
    });
  });
});

// Gói 30 ngày / 7 ngày một lần, nhận 09:00 01/12 → kỳ 1 = 06–08/12, kỳ 2 = 13–15/12.
describe('reportPeriodStates (một hàm dùng chung)', () => {
  const start = vn('2026-12-01T09:00:00');
  const states = (o: {
    now: string;
    serviceEndAt?: string;
    orderStatus?: string;
    submitted?: number[];
  }) =>
    reportPeriodStates({
      durationDays: 30,
      reportFrequencyDays: 7,
      careStartedAt: start,
      serviceEndAt: o.serviceEndAt ? vn(o.serviceEndAt) : null,
      orderStatus: o.orderStatus ?? 'IN_CARE',
      submittedPeriods: o.submitted ?? [],
      now: vn(o.now),
    }).map((p) => [p.periodIndex, p.state, p.cancelReason]);

  it('đơn thường: 16/12 đã nộp kỳ 1 → kỳ 1 SUBMITTED, kỳ 2 MISSED, kỳ 3 UPCOMING', () => {
    expect(
      states({ now: '2026-12-16T09:00:00', submitted: [1] }).slice(0, 3),
    ).toEqual([
      [1, 'SUBMITTED', null],
      [2, 'MISSED', null],
      [3, 'UPCOMING', null],
    ]);
  });

  it('lấy sớm 07/12 khi kỳ 1 đang mở, đơn còn IN_CARE → kỳ 1 OPEN (vẫn nộp được), kỳ sau CANCELLED', () => {
    expect(
      states({
        now: '2026-12-07T11:00:00',
        serviceEndAt: '2026-12-07T10:00:00',
      }).slice(0, 2),
    ).toEqual([
      [1, 'OPEN', null],
      [2, 'CANCELLED', 'EARLY_RETURN'],
    ]);
  });

  it('lấy sớm 07/12, vườn đã đi trả (RETURN_IN_PROGRESS) → kỳ 1 CANCELLED · EARLY_RETURN', () => {
    expect(
      states({
        now: '2026-12-07T11:00:00',
        serviceEndAt: '2026-12-07T10:00:00',
        orderStatus: 'RETURN_IN_PROGRESS',
      })[0],
    ).toEqual([1, 'CANCELLED', 'EARLY_RETURN']);
  });

  it('lấy sớm 07/12, khách vắng nên về IN_CARE, hôm nay 09/12 → kỳ 1 vẫn CANCELLED (không bỏ lỡ oan)', () => {
    expect(
      states({
        now: '2026-12-09T08:00:00',
        serviceEndAt: '2026-12-07T10:00:00',
      })[0],
    ).toEqual([1, 'CANCELLED', 'EARLY_RETURN']);
  });

  it('lấy sớm đúng ngày đóng 08/12 → không bắt buộc; lấy sớm 09/12 → kỳ 1 MISSED', () => {
    expect(
      states({
        now: '2026-12-09T08:00:00',
        serviceEndAt: '2026-12-08T08:00:00',
      })[0],
    ).toEqual([1, 'CANCELLED', 'EARLY_RETURN']);
    expect(
      states({
        now: '2026-12-09T08:00:00',
        serviceEndAt: '2026-12-09T00:10:00',
      })[0],
    ).toEqual([1, 'MISSED', null]);
  });

  it('lấy sớm 14:00 06/12 (ngày báo cáo 07 > 06) → CANCELLED; đã nộp sáng 06/12 thì vẫn SUBMITTED', () => {
    expect(
      states({
        now: '2026-12-06T15:00:00',
        serviceEndAt: '2026-12-06T14:00:00',
      })[0],
    ).toEqual([1, 'CANCELLED', 'EARLY_RETURN']);
    expect(
      states({
        now: '2026-12-06T15:00:00',
        serviceEndAt: '2026-12-06T14:00:00',
        submitted: [1],
      })[0],
    ).toEqual([1, 'SUBMITTED', null]);
  });

  it('lấy sớm tối hôm nhận cây (ngày 0) → mọi kỳ CANCELLED, không MISSED', () => {
    const late = reportPeriodStates({
      durationDays: 7,
      reportFrequencyDays: 1,
      careStartedAt: vn('2026-12-01T14:00:00'),
      serviceEndAt: vn('2026-12-01T20:00:00'),
      orderStatus: 'IN_CARE',
      submittedPeriods: [],
      now: vn('2026-12-03T09:00:00'),
    });
    expect(late.every((p) => p.state === 'CANCELLED')).toBe(true);
  });

  it('Admin chốt khách bỏ cây (COMPLETED) khi kỳ 2 đang mở → kỳ 2 CANCELLED · ORDER_ENDED, kỳ 1 đã đóng vẫn MISSED', () => {
    expect(
      states({ now: '2026-12-14T09:00:00', orderStatus: 'COMPLETED' }).slice(
        0,
        3,
      ),
    ).toEqual([
      [1, 'MISSED', null],
      [2, 'CANCELLED', 'ORDER_ENDED'],
      [3, 'CANCELLED', 'ORDER_ENDED'],
    ]);
  });

  it('chưa nhận cây → tất cả UPCOMING', () => {
    expect(
      reportPeriodStates({
        durationDays: 14,
        reportFrequencyDays: 7,
        careStartedAt: null,
        serviceEndAt: null,
        orderStatus: 'PAID',
        submittedPeriods: [],
        now: vn('2026-12-01T09:00:00'),
      }).map((p) => p.state),
    ).toEqual(['UPCOMING', 'UPCOMING']);
  });
});
