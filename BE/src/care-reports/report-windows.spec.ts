import {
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
  it('30 ngày, 7 ngày/lần → 6–8, 13–15, 20–22, 27–29, kỳ cuối chỉ ngày 30 (ngày trùng thuộc kỳ trước)', () => {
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
  it('nhận cây 22:00 01/12: 23:59 01/12 là ngày 1, 00:00 02/12 là ngày 2', () => {
    const start = vn('2026-12-01T22:00:00');
    expect(careDayOf(start, vn('2026-12-01T23:59:00'))).toBe(1);
    expect(careDayOf(start, vn('2026-12-02T00:00:00'))).toBe(2);
    expect(careDayOf(start, vn('2026-12-08T10:00:00'))).toBe(8);
  });

  it('vnDayStart: ngày 9 = 00:00 09/12 giờ VN', () => {
    expect(vnDayStart(vn('2026-12-01T22:00:00'), 9).toISOString()).toBe(
      '2026-12-08T17:00:00.000Z',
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
