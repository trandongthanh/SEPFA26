import { providerFaultStatus } from './provider-fault';

// Giờ VN (UTC+7). Nhận cây 08:00 01/12 (trước 12:00) → ngày chăm 1 = 01/12.
const vn = (local: string) => new Date(`${local}+07:00`);
const CARE_STARTED_AT = vn('2026-12-01T08:00:00');

const status = (
  durationDays: number,
  reportFrequencyDays: number,
  now: Date,
  submittedPeriods: number[] = [],
) =>
  providerFaultStatus({
    durationDays,
    reportFrequencyDays,
    careStartedAt: CARE_STARTED_AT,
    now,
    submittedPeriods,
  });

describe('providerFaultStatus — kỳ bỏ lỡ liên tiếp cộng ≥ 6 ngày', () => {
  describe('đơn mẫu gói 30 ngày / 3 ngày (cửa sổ kỳ 1 ngày 2–4, kỳ 2 ngày 5–7, kỳ 3 ngày 8–10)', () => {
    it.each([
      [
        'không nộp gì, 23:59:59.999 07/12 → chỉ kỳ 1 đã đóng: 3 ngày, chưa đủ',
        '2026-12-07T23:59:59.999',
        [],
        { eligible: false, missedRunDays: 3, missedDaysTotal: 3 },
      ],
      [
        'không nộp gì, 00:00 08/12 → kỳ 2 vừa đóng: 6 ngày, đủ',
        '2026-12-08T00:00:00',
        [],
        { eligible: true, missedRunDays: 6, missedDaysTotal: 6 },
      ],
      [
        'bỏ kỳ 1 + 2, 08:00 08/12 nộp kỳ 3 (đang mở) → đếm lại 0, tổng vẫn 6',
        '2026-12-08T09:00:00',
        [3],
        { eligible: false, missedRunDays: 0, missedDaysTotal: 6 },
      ],
      [
        'nộp kỳ 1, bỏ kỳ 2 + 3, 00:00 11/12 → run 6, tổng 6',
        '2026-12-11T00:00:00',
        [1],
        { eligible: true, missedRunDays: 6, missedDaysTotal: 6 },
      ],
      [
        'nộp kỳ 1, bỏ kỳ 2, 23:59 10/12 (kỳ 3 chưa đóng) → run 3',
        '2026-12-10T23:59:00',
        [1],
        { eligible: false, missedRunDays: 3, missedDaysTotal: 3 },
      ],
      [
        'bỏ 1, nộp 2, bỏ 3 + 4, 00:00 14/12 → run 6, tổng 9 (trừ tiền theo tổng)',
        '2026-12-14T00:00:00',
        [2],
        { eligible: true, missedRunDays: 6, missedDaysTotal: 9 },
      ],
      [
        'bỏ xen kẽ (nộp 2, 4) tới 00:00 17/12 → run 3, tổng 9: không bao giờ đủ',
        '2026-12-17T00:00:00',
        [2, 4],
        { eligible: false, missedRunDays: 3, missedDaysTotal: 9 },
      ],
      [
        'nộp đủ 8 kỳ, bỏ kỳ 9 + 10 (cuối gói), 00:00 31/12 → đủ (sau đó vẫn đủ)',
        '2026-12-31T09:00:00',
        [1, 2, 3, 4, 5, 6, 7, 8],
        { eligible: true, missedRunDays: 6, missedDaysTotal: 6 },
      ],
    ])('%s', (_label, now, submitted, expected) => {
      expect(status(30, 3, vn(now), submitted)).toEqual(expected);
    });
  });

  // Không nộp gì: mốc mở nút = lúc cửa sổ đóng làm run chạm 6 ngày (00:00 giờ VN), 1 ms trước đó chưa đủ.
  it.each([
    ['30/7: bỏ kỳ 1 (7 ngày) là đủ', 30, 7, '2026-12-09T00:00:00', 7],
    ['14/7: bỏ kỳ 1 là đủ', 14, 7, '2026-12-09T00:00:00', 7],
    [
      '7/7 (1 kỳ, cửa sổ 6–7): đủ lúc kỳ duy nhất đóng',
      7,
      7,
      '2026-12-08T00:00:00',
      7,
    ],
    ['7/1 (đúng ngày): phải bỏ 6 kỳ', 7, 1, '2026-12-07T00:00:00', 6],
    ['10/4 (kỳ 4, 4, 2): bỏ 2 kỳ = 8 ngày', 10, 4, '2026-12-10T00:00:00', 8],
    ['60/10: bỏ kỳ 1 (10 ngày)', 60, 10, '2026-12-12T00:00:00', 10],
    ['90/30: bỏ kỳ 1 (30 ngày)', 90, 30, '2027-01-01T00:00:00', 30],
    [
      '365/365: chỉ đủ lúc kỳ duy nhất đóng',
      365,
      365,
      '2027-12-01T00:00:00',
      365,
    ],
  ])('%s', (_label, duration, frequency, openAt, runDays) => {
    const open = vn(openAt);
    const before = status(duration, frequency, new Date(open.getTime() - 1));
    expect(before.eligible).toBe(false);
    expect(status(duration, frequency, open)).toEqual({
      eligible: true,
      missedRunDays: runDays,
      missedDaysTotal: runDays,
    });
  });

  it('kỳ cuối ngắn (30/7: 7, 7, 7, 7, 2) — nộp 4 kỳ đầu, bỏ kỳ cuối 2 ngày → không đủ', () => {
    expect(status(30, 7, vn('2027-01-05T00:00:00'), [1, 2, 3, 4])).toEqual({
      eligible: false,
      missedRunDays: 2,
      missedDaysTotal: 2,
    });
  });

  it('chưa tới ngày nào (ngay lúc nhận cây) → 0', () => {
    expect(status(30, 3, CARE_STARTED_AT)).toEqual({
      eligible: false,
      missedRunDays: 0,
      missedDaysTotal: 0,
    });
  });
});
