import {
  computeCareReportSchedule,
  computeWindowReportSchedule,
} from './care-report-schedule';

const DAY = 24 * 60 * 60 * 1000;
const start = new Date('2026-11-01T00:00:00Z');
const due = new Date(start.getTime() + 30 * DAY);

describe('computeCareReportSchedule', () => {
  it('chưa bắt đầu chăm → null', () => {
    expect(
      computeCareReportSchedule({
        status: 'PAID',
        careStartedAt: null,
        careDueAt: null,
        reportFrequencyDays: 7,
        submittedCount: 0,
      }),
    ).toBeNull();
  });

  it('chăm 15 ngày, báo cáo 7 ngày/lần, mới gửi 1 → trễ, kỳ tới ngày 14', () => {
    const r = computeCareReportSchedule({
      status: 'IN_CARE',
      careStartedAt: start,
      careDueAt: due,
      reportFrequencyDays: 7,
      submittedCount: 1,
      now: new Date(start.getTime() + 15 * DAY),
    })!;
    expect(r.expectedCount).toBe(2);
    expect(r.isReportOverdue).toBe(true);
    expect(r.nextReportDueAt).toEqual(new Date(start.getTime() + 14 * DAY));
  });

  it('gửi đủ → không trễ', () => {
    const r = computeCareReportSchedule({
      status: 'IN_CARE',
      careStartedAt: start,
      careDueAt: due,
      reportFrequencyDays: 7,
      submittedCount: 2,
      now: new Date(start.getTime() + 15 * DAY),
    })!;
    expect(r.isReportOverdue).toBe(false);
  });

  it('quá hạn chăm: tính cả kỳ cuối ngắn (30 ngày / 7 → 5 kỳ), kỳ tới không vượt care_due_at', () => {
    const r = computeCareReportSchedule({
      status: 'IN_CARE',
      careStartedAt: start,
      careDueAt: due,
      reportFrequencyDays: 7,
      submittedCount: 4,
      now: new Date(start.getTime() + 40 * DAY),
    })!;
    expect(r.expectedCount).toBe(5);
    expect(r.totalPeriods).toBe(5);
    expect(r.isReportOverdue).toBe(true);
    expect(r.nextReportDueAt).toEqual(due);
  });

  it('đã nộp đủ mọi kỳ → không trễ, không còn kỳ tới', () => {
    const r = computeCareReportSchedule({
      status: 'IN_CARE',
      careStartedAt: start,
      careDueAt: due,
      reportFrequencyDays: 7,
      submittedCount: 5,
      now: new Date(start.getTime() + 40 * DAY),
    })!;
    expect(r.isReportOverdue).toBe(false);
    expect(r.nextReportDueAt).toBeNull();
  });

  it('đơn đã rời IN_CARE → không trễ, không có kỳ tới', () => {
    const r = computeCareReportSchedule({
      status: 'COMPLETED',
      careStartedAt: start,
      careDueAt: due,
      reportFrequencyDays: 7,
      submittedCount: 0,
      now: new Date(start.getTime() + 40 * DAY),
    })!;
    expect(r.isReportOverdue).toBe(false);
    expect(r.nextReportDueAt).toBeNull();
  });

  it('lấy sớm 14:00 10/12 (bắt đầu 08:00 01/12, 7 ngày/lần): chỉ còn 1 kỳ, đã nộp 1 → hết kỳ, không trễ', () => {
    const careStartedAt = new Date('2026-12-01T01:00:00Z');
    const base = {
      status: 'IN_CARE',
      careStartedAt,
      careDueAt: new Date(careStartedAt.getTime() + 30 * DAY),
      reportFrequencyDays: 7,
      serviceEndAt: new Date('2026-12-10T07:00:00Z'),
      now: new Date('2026-12-10T08:00:00Z'),
    };
    const done = computeCareReportSchedule({ ...base, submittedCount: 1 })!;
    expect(done.totalPeriods).toBe(1);
    expect(done.expectedCount).toBe(1);
    expect(done.isReportOverdue).toBe(false);
    expect(done.nextReportDueAt).toBeNull();

    const missing = computeCareReportSchedule({ ...base, submittedCount: 0 })!;
    expect(missing.isReportOverdue).toBe(true);
    expect(missing.nextReportDueAt).toEqual(new Date('2026-12-08T01:00:00Z'));
  });

  it('lấy sớm sau khi vườn đã nộp kỳ đang dở (nộp kỳ 2 ngày 09/12, khách bấm 10/12) → tổng = 2, không hiện "2/1"', () => {
    const careStartedAt = new Date('2026-12-01T01:00:00Z');
    const s = computeCareReportSchedule({
      status: 'IN_CARE',
      careStartedAt,
      careDueAt: new Date(careStartedAt.getTime() + 30 * DAY),
      reportFrequencyDays: 7,
      submittedCount: 2,
      serviceEndAt: new Date('2026-12-10T07:00:00Z'),
      now: new Date('2026-12-10T08:00:00Z'),
    })!;
    expect(s.totalPeriods).toBe(2);
    expect(s.expectedCount).toBe(1);
    expect(s.isReportOverdue).toBe(false);
    expect(s.nextReportDueAt).toBeNull();
  });
});

describe('computeWindowReportSchedule (đơn có bản chụp gói)', () => {
  const vn = (iso: string) => new Date(`${iso}+07:00`);
  const base = {
    status: 'IN_CARE',
    careStartedAt: vn('2026-12-01T09:00:00'),
    careDueAt: vn('2026-12-31T09:00:00'),
    serviceEndAt: null,
    durationDays: 30,
    reportFrequencyDays: 7,
  };

  it('hôm nay 16/12, đã nộp kỳ 1 → bỏ lỡ 1 (kỳ 2), hạn kế tiếp = hết 22/12 (kỳ 3), cờ trễ kỳ bật', () => {
    expect(
      computeWindowReportSchedule({
        ...base,
        submittedPeriods: [1],
        now: vn('2026-12-16T09:00:00'),
      }),
    ).toEqual({
      nextReportDueAt: vn('2026-12-23T00:00:00'),
      isReportOverdue: true,
      submittedCount: 1,
      expectedCount: 2,
      totalPeriods: 5,
      missedCount: 1,
      finalReportRequired: false,
    });
  });

  it('lấy sớm 07/12 khi kỳ 1 đang mở, trả xong không nộp → 0/0 (kỳ 1 huỷ), không phải "0/1", không bỏ lỡ', () => {
    expect(
      computeWindowReportSchedule({
        ...base,
        status: 'COMPLETED',
        serviceEndAt: vn('2026-12-07T10:00:00'),
        submittedPeriods: [],
        now: vn('2026-12-09T09:00:00'),
      }),
    ).toMatchObject({
      submittedCount: 0,
      expectedCount: 0,
      totalPeriods: 0,
      missedCount: 0,
      nextReportDueAt: null,
    });
  });

  it('nhận 14:00 01/12: 14:00 31/12 (hết hạn chăm) kỳ 5 chưa nộp → finalReportRequired; nộp rồi → false', () => {
    const late = {
      ...base,
      careStartedAt: vn('2026-12-01T14:00:00'),
      careDueAt: vn('2026-12-31T14:00:00'),
      now: vn('2026-12-31T14:00:00'),
    };
    expect(
      computeWindowReportSchedule({ ...late, submittedPeriods: [1, 2, 3, 4] })!
        .finalReportRequired,
    ).toBe(true);
    expect(
      computeWindowReportSchedule({
        ...late,
        submittedPeriods: [1, 2, 3, 4, 5],
      })!.finalReportRequired,
    ).toBe(false);
  });

  it('đang trong cửa sổ kỳ 2 (14/12) chưa nộp → hạn = hết 15/12, chưa bỏ lỡ', () => {
    const schedule = computeWindowReportSchedule({
      ...base,
      submittedPeriods: [1],
      now: vn('2026-12-14T09:00:00'),
    })!;
    expect(schedule.nextReportDueAt).toEqual(vn('2026-12-16T00:00:00'));
    expect(schedule.missedCount).toBe(0);
  });

  it('chưa nhận cây → null', () => {
    expect(
      computeWindowReportSchedule({
        ...base,
        careStartedAt: null,
        submittedPeriods: [],
      }),
    ).toBeNull();
  });
});
