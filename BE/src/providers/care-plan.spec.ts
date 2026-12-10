import {
  CareEnvironment,
  CareTask,
  checkCarePlan,
  expandCareCalendar,
  reportDays,
} from './care-plan';

const ENV: CareEnvironment = {
  tempMinC: 22,
  tempMaxC: 32,
  humidityMinPct: 65,
  humidityMaxPct: 80,
  lightMinLux: 10000,
  lightMaxLux: 20000,
};

const WATER: CareTask = {
  category: 'WATERING',
  everyDays: 2,
  startDay: 1,
  detail: 'Tưới đẫm giá thể buổi sáng',
};
const REPOT: CareTask = {
  category: 'REPOTTING',
  everyDays: null,
  startDay: 1,
  detail: 'Thay vỏ thông mới',
};

describe('checkCarePlan', () => {
  it('lộ trình + môi trường hợp lệ → null', () => {
    expect(
      checkCarePlan({
        durationDays: 30,
        reportFrequencyDays: 7,
        careSchedule: [WATER, REPOT],
        careEnvironment: ENV,
      }),
    ).toBeNull();
  });

  it('ngày bắt đầu đúng ngày cuối gói vẫn hợp lệ; vượt 1 ngày → CARE_TASK_DAY_OUT_OF_RANGE', () => {
    const at = (startDay: number) =>
      checkCarePlan({
        durationDays: 30,
        reportFrequencyDays: 7,
        careSchedule: [{ ...REPOT, startDay }],
        careEnvironment: ENV,
      });
    expect(at(30)).toBeNull();
    expect(at(31)).toBe('CARE_TASK_DAY_OUT_OF_RANGE');
  });

  it('lặp mỗi 30 ngày với gói 30 ngày hợp lệ; mỗi 31 ngày → CARE_TASK_INTERVAL_OUT_OF_RANGE', () => {
    const every = (everyDays: number) =>
      checkCarePlan({
        durationDays: 30,
        reportFrequencyDays: 7,
        careSchedule: [{ ...WATER, everyDays }],
        careEnvironment: ENV,
      });
    expect(every(30)).toBeNull();
    expect(every(31)).toBe('CARE_TASK_INTERVAL_OUT_OF_RANGE');
  });

  it.each([
    ['nhiệt', { tempMinC: 32, tempMaxC: 32 }],
    ['ẩm', { humidityMinPct: 80, humidityMaxPct: 65 }],
    ['ánh sáng', { lightMinLux: 20000, lightMaxLux: 20000 }],
  ])('cặp %s min ≥ max → CARE_ENVIRONMENT_RANGE_INVALID', (_name, patch) => {
    expect(
      checkCarePlan({
        durationDays: 30,
        reportFrequencyDays: 7,
        careSchedule: [WATER],
        careEnvironment: { ...ENV, ...patch },
      }),
    ).toBe('CARE_ENVIRONMENT_RANGE_INVALID');
  });

  it('tần suất báo cáo bằng số ngày gói hợp lệ; lớn hơn → REPORT_FREQUENCY_OUT_OF_RANGE', () => {
    const freq = (reportFrequencyDays: number) =>
      checkCarePlan({
        durationDays: 7,
        reportFrequencyDays,
        careSchedule: [{ ...WATER, startDay: 1, everyDays: 2 }],
        careEnvironment: ENV,
      });
    expect(freq(7)).toBeNull();
    expect(freq(8)).toBe('REPORT_FREQUENCY_OUT_OF_RANGE');
  });
});

describe('reportDays', () => {
  it('gói 30 ngày, 7 ngày/lần → 7, 14, 21, 28, 30 (kỳ cuối = ngày cuối gói)', () => {
    expect(reportDays(30, 7)).toEqual([7, 14, 21, 28, 30]);
  });

  it('gói 28 ngày, 7 ngày/lần → không lặp ngày 28', () => {
    expect(reportDays(28, 7)).toEqual([7, 14, 21, 28]);
  });

  it('tần suất ≥ số ngày gói → chỉ ngày cuối', () => {
    expect(reportDays(10, 14)).toEqual([10]);
  });
});

describe('expandCareCalendar', () => {
  it('gói cũ chưa khai (null) → configured false, không có ngày', () => {
    const cal = expandCareCalendar({
      durationDays: 30,
      reportFrequencyDays: 7,
      careSchedule: null,
    });
    expect(cal.configured).toBe(false);
    expect(cal.days).toEqual([]);
  });

  it('tưới mỗi 2 ngày từ ngày 1 + thay giá thể 1 lần ngày 1 + báo cáo 7 ngày', () => {
    const cal = expandCareCalendar({
      durationDays: 30,
      reportFrequencyDays: 7,
      careSchedule: [WATER, REPOT],
    });
    expect(cal.configured).toBe(true);
    const byDay = new Map(cal.days.map((d) => [d.day, d]));

    // Ngày 1: tưới + thay giá thể, đúng thứ tự vườn khai.
    expect(byDay.get(1)!.tasks.map((t) => t.category)).toEqual([
      'WATERING',
      'REPOTTING',
    ]);
    // Tưới các ngày lẻ 1..29, thay giá thể chỉ 1 lần.
    const wateringDays = cal.days
      .filter((d) => d.tasks.some((t) => t.category === 'WATERING'))
      .map((d) => d.day);
    expect(wateringDays).toEqual([
      1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29,
    ]);
    expect(
      cal.days.filter((d) => d.tasks.some((t) => t.category === 'REPOTTING')),
    ).toHaveLength(1);

    // Ngày báo cáo: 7, 21 trùng ngày tưới; 14, 28, 30 chỉ có báo cáo (không việc).
    expect(cal.days.filter((d) => d.isReportDay).map((d) => d.day)).toEqual([
      7, 14, 21, 28, 30,
    ]);
    expect(byDay.get(14)!.tasks).toEqual([]);
    expect(byDay.get(7)!.tasks).toHaveLength(1);
    // Thưa: ngày 2 không việc, không báo cáo → không có trong danh sách.
    expect(byDay.has(2)).toBe(false);
    // Tăng dần theo ngày.
    const order = cal.days.map((d) => d.day);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('việc bắt đầu muộn (ngày 3, mỗi 7 ngày) → 3, 10, 17, 24', () => {
    const cal = expandCareCalendar({
      durationDays: 30,
      reportFrequencyDays: 30,
      careSchedule: [
        {
          category: 'FERTILIZING',
          everyDays: 7,
          startDay: 3,
          detail: 'NPK 20-20-20, 1 g/lít',
        },
      ],
    });
    expect(
      cal.days.filter((d) => d.tasks.length > 0).map((d) => d.day),
    ).toEqual([3, 10, 17, 24]);
  });
});
