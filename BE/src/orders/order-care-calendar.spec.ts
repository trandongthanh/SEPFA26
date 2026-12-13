import type { PackageCarePlan } from '../providers/care-plan';
import { vnDateKey } from '../care-reports/report-windows';
import {
  buildOrderCareCalendar,
  type OrderCareCalendarInput,
} from './order-care-calendar';

// Gói 30 ngày, báo cáo 7 ngày/lần → ngày báo cáo 7, 14, 21, 28, 30.
const PLAN: PackageCarePlan = {
  careSchedule: [
    { category: 'WATERING', everyDays: 2, startDay: 1, detail: 'Tưới' },
    {
      category: 'REPOTTING',
      everyDays: null,
      startDay: 1,
      detail: 'Thay giá thể',
    },
  ],
  inclusions: ['Tưới theo lộ trình'],
  exclusions: null,
  acceptanceConditions: ['Cây không thối nhũn'],
  careEnvironment: {
    tempMinC: 22,
    tempMaxC: 32,
    humidityMinPct: 65,
    humidityMaxPct: 80,
    lightMinLux: 10000,
    lightMaxLux: 20000,
  },
  committedMetrics: [],
  suitableSpecies: null,
};

// 14:37 01/12/2026 giờ VN = 07:37Z.
const START = new Date('2026-12-01T02:37:00Z'); // 09:37 01/12 giờ VN (trước 12:00 → ngày 1 = 01/12)
const vn = (iso: string) => new Date(`${iso}+07:00`);

const build = (over: Partial<OrderCareCalendarInput> = {}) =>
  buildOrderCareCalendar({
    carePlan: PLAN,
    durationDays: 30,
    reportFrequencyDays: 7,
    careStartedAt: START,
    serviceEndAt: null,
    orderStatus: 'IN_CARE',
    reports: [],
    now: vn('2026-12-15T10:00:00'),
    ...over,
  });

const dayOf = (cal: ReturnType<typeof build>, day: number) =>
  cal.days.find((d) => d.day === day)!;

describe('vnDateKey', () => {
  it('lấy ngày theo giờ VN, không theo UTC', () => {
    // 17:30Z 01/12 = 00:30 02/12 giờ VN.
    expect(vnDateKey(new Date('2026-12-01T17:30:00Z'))).toBe('2026-12-02');
    expect(vnDateKey(new Date('2026-12-01T16:59:59Z'))).toBe('2026-12-01');
  });
});

describe('buildOrderCareCalendar', () => {
  it('ngày 1 = ngày nhận cây (giờ VN); ngày k = ngày 1 + (k−1); hôm nay 15/12 = ngày 15', () => {
    const cal = build();
    expect(cal.configured).toBe(true);
    expect(cal.startDate).toBe('2026-12-01');
    expect(dayOf(cal, 1).date).toBe('2026-12-01');
    expect(dayOf(cal, 30).date).toBe('2026-12-30');
    expect(cal.today).toEqual({ day: 15, date: '2026-12-15' });
    expect(dayOf(cal, 15).isToday).toBe(true);
    expect(dayOf(cal, 13).isPast).toBe(true);
    expect(dayOf(cal, 17).isPast).toBe(false);
  });

  it('nhận cây 11:59 01/12 → ngày 1 là 01/12; 22:00 01/12 hoặc 00:30 02/12 → ngày 1 là 02/12', () => {
    expect(build({ careStartedAt: vn('2026-12-01T11:59:00') }).startDate).toBe(
      '2026-12-01',
    );
    expect(build({ careStartedAt: vn('2026-12-01T22:00:00') }).startDate).toBe(
      '2026-12-02',
    );
    expect(build({ careStartedAt: vn('2026-12-02T00:30:00') }).startDate).toBe(
      '2026-12-02',
    );
  });

  it('trạng thái báo cáo theo cửa sổ ±1 ngày (hiển thị): đã nộp / quá hạn / đang mở / sắp tới', () => {
    const submittedAt = vn('2026-12-07T09:00:00');
    const cal = build({
      reports: [{ id: 'r1', periodIndex: 1, submittedAt, isLate: false }],
      now: vn('2026-12-15T10:00:00'),
    });
    expect(dayOf(cal, 7).report).toEqual({
      periodIndex: 1,
      status: 'SUBMITTED',
      cancelReason: null,
      openDate: '2026-12-06',
      closeDate: '2026-12-08',
      reportId: 'r1',
      submittedAt,
      isLate: false,
      periodCode: null,
    });
    // Ngày 14: hôm nay 15 = ngày báo cáo + 1 → vẫn trong cửa sổ.
    expect(dayOf(cal, 14).report!.status).toBe('OPEN');
    expect(dayOf(cal, 21).report!.status).toBe('UPCOMING');
    // Sang 16/12 (ngày 14 + 2) chưa nộp → đơn có bản chụp: bỏ lỡ (khoá); đơn cũ: quá hạn.
    const later = build({ now: vn('2026-12-16T00:05:00') });
    expect(dayOf(later, 14).report!.status).toBe('MISSED');
    expect(
      dayOf(build({ carePlan: null, now: vn('2026-12-16T00:05:00') }), 14)
        .report!.status,
    ).toBe('OVERDUE');
    // 12/12 = ngày 12 < 14 − 1 → chưa mở; 13/12 = ngày 13 → mở.
    expect(
      dayOf(build({ now: vn('2026-12-12T23:59:00') }), 14).report!.status,
    ).toBe('UPCOMING');
    expect(
      dayOf(build({ now: vn('2026-12-13T00:00:00') }), 14).report!.status,
    ).toBe('OPEN');
  });

  it('kỳ cuối chỉ nộp đúng ngày 30 (ngày 29 thuộc kỳ 4): 29/12 kỳ 5 chưa mở, 30/12 mở', () => {
    const at29 = build({ now: vn('2026-12-29T10:00:00') });
    expect(dayOf(at29, 28).report!.status).toBe('OPEN');
    expect(dayOf(at29, 30).report).toMatchObject({
      status: 'UPCOMING',
      openDate: '2026-12-30',
      closeDate: '2026-12-30',
    });
    expect(
      dayOf(build({ now: vn('2026-12-30T10:00:00') }), 30).report!.status,
    ).toBe('OPEN');
  });

  it('kỳ cuối rơi vào ngày cuối gói (ngày 30 = kỳ 5)', () => {
    const cal = build();
    expect(
      cal.days
        .filter((d) => d.report)
        .map((d) => [d.day, d.report!.periodIndex]),
    ).toEqual([
      [7, 1],
      [14, 2],
      [21, 3],
      [28, 4],
      [30, 5],
    ]);
  });

  it('khách lấy cây về sớm 18/12 → ngày sau 18 bị gạch, báo cáo các kỳ đó CANCELLED', () => {
    const cal = build({
      serviceEndAt: vn('2026-12-18T14:00:00'),
      now: vn('2026-12-19T10:00:00'),
    });
    expect(cal.serviceEndDay).toBe(18);
    expect(dayOf(cal, 17).isCancelled).toBe(false);
    expect(dayOf(cal, 19).isCancelled).toBe(true);
    expect(dayOf(cal, 21).report!.status).toBe('CANCELLED');
    expect(dayOf(cal, 21).report!.cancelReason).toBe('EARLY_RETURN');
  });

  it('lấy sớm 07/12 khi kỳ 1 (06–08/12) đang mở: còn IN_CARE → OPEN; vườn đã đi trả → CANCELLED · EARLY_RETURN', () => {
    const early = {
      serviceEndAt: vn('2026-12-07T10:00:00'),
      now: vn('2026-12-07T11:00:00'),
    };
    expect(dayOf(build(early), 7).report!.status).toBe('OPEN');
    const returning = build({ ...early, orderStatus: 'RETURN_IN_PROGRESS' });
    expect(dayOf(returning, 7).report).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'EARLY_RETURN',
    });
    // Ngày 07 không sau ngày lấy sớm → ô ngày không gạch; hai cờ độc lập.
    expect(dayOf(returning, 7).isCancelled).toBe(false);
  });

  it('đơn chưa nhận cây → không có ngày thật, báo cáo UPCOMING', () => {
    const cal = build({ careStartedAt: null });
    expect(cal.startDate).toBeNull();
    expect(cal.today).toBeNull();
    expect(dayOf(cal, 1).date).toBeNull();
    expect(dayOf(cal, 7).report!.status).toBe('UPCOMING');
  });

  it('đơn cũ không bản chụp → configured false, vẫn có 5 ngày báo cáo, không việc', () => {
    const cal = build({ carePlan: null });
    expect(cal.configured).toBe(false);
    expect(cal.days.map((d) => d.day)).toEqual([7, 14, 21, 28, 30]);
    expect(cal.days.every((d) => d.tasks.length === 0)).toBe(true);
  });

  it('hôm nay quá số ngày gói → today null', () => {
    expect(build({ now: vn('2027-01-05T10:00:00') }).today).toBeNull();
  });
});
