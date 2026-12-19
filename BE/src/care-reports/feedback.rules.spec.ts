import {
  checkFeedbackCreate,
  checkFeedbackPlants,
  checkFeedbackReply,
  classifyOnReply,
  effectiveOutcome,
  FEEDBACK_ADMIN_WINDOW_MS,
  isAwaitingReply,
  isInScope,
  isSilent,
  replyDueAtOf,
  resolveAction,
  type FeedbackCreateFacts,
} from './feedback.rules';
import { periodDayRange } from './report-windows';

// Đơn mẫu: gói 30 ngày, báo cáo 3 ngày/lần; vườn nộp kỳ 2 lúc 08:30 06/12 (giờ VN), khách phản ánh 09:00 06/12.
const SUBMITTED = new Date('2026-12-06T01:30:00Z');
const SENT = new Date('2026-12-06T02:00:00Z');
const DUE = replyDueAtOf(SENT); // 09:00 08/12 giờ VN
const HOUR = 60 * 60 * 1000;
const at = (base: Date, ms: number) => new Date(base.getTime() + ms);

const facts = (
  over: Partial<FeedbackCreateFacts> = {},
): FeedbackCreateFacts => ({
  orderStatus: 'IN_CARE',
  serviceEndAt: null,
  monitored: true,
  reportPeriodIndex: 2,
  latestPeriodIndex: 2,
  reportSubmittedAt: SUBMITTED,
  reportHasFeedback: false,
  awaitingReply: false,
  feedbackCount: 0,
  now: SENT,
  ...over,
});

describe('feedback.rules — khách gửi phản ánh', () => {
  it('đủ điều kiện → null', () => {
    expect(checkFeedbackCreate(facts())).toBeNull();
  });

  it.each([
    [
      'đơn không đang chăm',
      { orderStatus: 'RETURN_IN_PROGRESS' },
      'CARE_FEEDBACK_ORDER_NOT_IN_CARE',
    ],
    [
      'khách đã bấm lấy về',
      { serviceEndAt: SENT },
      'CARE_FEEDBACK_ORDER_NOT_IN_CARE',
    ],
    [
      'đơn cũ không có luật giám sát',
      { monitored: false },
      'CARE_FEEDBACK_NOT_SUPPORTED',
    ],
    [
      'không phải báo cáo mới nhất',
      { reportPeriodIndex: 1 },
      'CARE_FEEDBACK_NOT_LATEST_REPORT',
    ],
    [
      'báo cáo đã có phản ánh',
      { reportHasFeedback: true },
      'CARE_FEEDBACK_ALREADY_EXISTS',
    ],
    [
      'còn phản ánh chờ vườn trả lời',
      { awaitingReply: true },
      'CARE_FEEDBACK_AWAITING_REPLY',
    ],
    ['đã đủ 3 phản ánh', { feedbackCount: 3 }, 'CARE_FEEDBACK_LIMIT_REACHED'],
  ] as const)('%s → %s', (_label, over, code) => {
    expect(checkFeedbackCreate(facts(over))).toBe(code);
  });

  it('cửa gửi 48 giờ sau lúc nộp: đúng 48:00:00 vẫn được, 48:00:00.001 → WINDOW_CLOSED', () => {
    expect(
      checkFeedbackCreate(facts({ now: at(SUBMITTED, 48 * HOUR) })),
    ).toBeNull();
    expect(
      checkFeedbackCreate(facts({ now: at(SUBMITTED, 48 * HOUR + 1) })),
    ).toBe('CARE_FEEDBACK_WINDOW_CLOSED');
  });

  it('dòng chờ Admin không chặn (awaitingReply chỉ tính chờ vườn), phản ánh thứ 3 vẫn được', () => {
    expect(checkFeedbackCreate(facts({ feedbackCount: 2 }))).toBeNull();
  });

  it('nội dung cây: trùng / ngoài đơn / bộ phận sai → PLANT_INVALID', () => {
    const cared = ['A', 'B'];
    expect(
      checkFeedbackPlants([{ plantId: 'A', parts: ['ROOT'] }], cared),
    ).toBeNull();
    expect(
      checkFeedbackPlants(
        [
          { plantId: 'A', parts: ['LEAF', 'STEM', 'ROOT'] },
          { plantId: 'B', parts: ['LEAF'] },
        ],
        cared,
      ),
    ).toBeNull();
    for (const plants of [
      [],
      [
        { plantId: 'A', parts: ['ROOT'] },
        { plantId: 'A', parts: ['LEAF'] },
      ],
      [{ plantId: 'C', parts: ['ROOT'] }],
      [{ plantId: 'A', parts: [] }],
      [{ plantId: 'A', parts: ['ROOT', 'ROOT'] }],
      [{ plantId: 'A', parts: ['FLOWER'] }],
    ]) {
      expect(checkFeedbackPlants(plants, cared)).toBe(
        'CARE_FEEDBACK_PLANT_INVALID',
      );
    }
  });

  it('khoảng ngày kỳ: gói 30/3 kỳ 1 = 1..3, kỳ 2 = 4..6, kỳ 10 = 28..30; gói 30/7 kỳ 5 = 29..30; kỳ ngoài gói → null', () => {
    expect(periodDayRange(30, 3, 1)).toEqual({ fromDay: 1, toDay: 3 });
    expect(periodDayRange(30, 3, 2)).toEqual({ fromDay: 4, toDay: 6 });
    expect(periodDayRange(30, 3, 10)).toEqual({ fromDay: 28, toDay: 30 });
    expect(periodDayRange(30, 7, 5)).toEqual({ fromDay: 29, toDay: 30 });
    expect(periodDayRange(30, 3, 11)).toBeNull();
    expect(periodDayRange(30, 3, 0)).toBeNull();
  });
});

describe('feedback.rules — hạn trả lời của vườn', () => {
  const pending = { replyDueAt: DUE, repliedAt: null };

  it('47:59:59 và đúng 48:00:00 còn trả lời được; 48:00:00.001 → REPLY_CLOSED + im lặng', () => {
    for (const ms of [48 * HOUR - 1000, 48 * HOUR]) {
      const now = at(SENT, ms);
      expect(checkFeedbackReply(pending, now)).toBeNull();
      expect(isAwaitingReply(pending, now)).toBe(true);
      expect(isSilent(pending, now)).toBe(false);
    }
    const late = at(SENT, 48 * HOUR + 1);
    expect(checkFeedbackReply(pending, late)).toBe(
      'CARE_FEEDBACK_REPLY_CLOSED',
    );
    expect(isAwaitingReply(pending, late)).toBe(false);
    expect(isSilent(pending, late)).toBe(true);
  });

  it('đã trả lời → ALREADY_REPLIED (kể cả trước hạn), không bao giờ im lặng', () => {
    const replied = { replyDueAt: DUE, repliedAt: at(SENT, HOUR) };
    expect(checkFeedbackReply(replied, at(SENT, 2 * HOUR))).toBe(
      'CARE_FEEDBACK_ALREADY_REPLIED',
    );
    expect(isSilent(replied, at(SENT, 100 * HOUR))).toBe(false);
  });
});

describe('feedback.rules — phân loại lúc vườn trả lời', () => {
  const now = at(SENT, 5 * HOUR);

  it('mọi bộ phận trong cờ → NO_DEDUCTION dù vườn kháng (bước 1 thắng)', () => {
    expect(isInScope({ riskParts: ['LEAF', 'ROOT'] }, ['ROOT'])).toBe(true);
    expect(
      classifyOnReply({ parts: ['ROOT'], riskParts: ['ROOT'] }, true, now),
    ).toEqual({
      outcome: 'NO_DEDUCTION',
      inScope: true,
      faultAt: null,
      adminDueAt: null,
    });
  });

  it('một phần ngoài cờ + kháng → PENDING_ADMIN, hạn Admin = now + 72 giờ', () => {
    expect(isInScope({ riskParts: ['LEAF'] }, ['LEAF', 'ROOT'])).toBe(false);
    expect(
      classifyOnReply(
        { parts: ['LEAF', 'ROOT'], riskParts: ['LEAF'] },
        true,
        now,
      ),
    ).toEqual({
      outcome: 'PENDING_ADMIN',
      inScope: false,
      faultAt: null,
      adminDueAt: at(now, FEEDBACK_ADMIN_WINDOW_MS),
    });
  });

  it('ngoài cờ, không kháng → FAULT, mốc lỗi = lúc trả lời', () => {
    expect(
      classifyOnReply({ parts: ['ROOT'], riskParts: [] }, false, now),
    ).toEqual({
      outcome: 'FAULT',
      inScope: false,
      faultAt: now,
      adminDueAt: null,
    });
  });
});

describe('feedback.rules — kết quả có hiệu lực (im lặng tính theo giờ)', () => {
  it('chưa trả lời, quá hạn → FAULT với mốc = hạn trả lời — kể cả cây có bộ phận trong cờ (dòng chưa phân loại)', () => {
    const row = { outcome: 'PENDING_REPLY' as const, faultAt: null };
    expect(
      effectiveOutcome(row, { replyDueAt: DUE, repliedAt: null }, at(DUE, 1)),
    ).toEqual({
      outcome: 'FAULT',
      faultAt: DUE,
    });
    expect(
      effectiveOutcome(row, { replyDueAt: DUE, repliedAt: null }, DUE),
    ).toEqual({
      outcome: 'PENDING_REPLY',
      faultAt: null,
    });
  });

  it('mốc lỗi đặt 1 lần: dòng đã có fault_at thì giữ nguyên', () => {
    const recorded = at(DUE, 0);
    const row = { outcome: 'FAULT' as const, faultAt: recorded };
    expect(
      effectiveOutcome(
        row,
        { replyDueAt: DUE, repliedAt: null },
        at(DUE, 10 * HOUR),
      ).faultAt,
    ).toBe(recorded);
  });
});

describe('feedback.rules — Admin phán', () => {
  const inCare = { status: 'IN_CARE', serviceEndAt: null };
  const silentFeedback = { replyDueAt: DUE, repliedAt: null };
  const repliedFeedback = { replyDueAt: DUE, repliedAt: at(SENT, HOUR) };
  const now = at(DUE, 2 * HOUR);

  it('dòng kháng: lỗi → FAULT mốc = lúc phán; không lỗi → NOT_FAULT; phán sau hạn 72 giờ vẫn được', () => {
    const row = {
      outcome: 'PENDING_ADMIN' as const,
      faultAt: null,
      resolvedAt: null,
    };
    const late = at(SENT, 200 * HOUR);
    expect(
      resolveAction({
        row,
        feedback: repliedFeedback,
        order: inCare,
        fault: true,
        now: late,
      }),
    ).toEqual({
      error: null,
      kind: 'APPEAL',
      outcome: 'FAULT',
      setFaultAt: late,
    });
    expect(
      resolveAction({
        row,
        feedback: repliedFeedback,
        order: inCare,
        fault: false,
        now,
      }),
    ).toEqual({
      error: null,
      kind: 'APPEAL',
      outcome: 'NOT_FAULT',
      setFaultAt: null,
    });
  });

  it('dòng im lặng (bộ quét chưa ghi): lật được khi đơn còn chăm (mốc lỗi do bước ghi im lặng ghi)', () => {
    const row = {
      outcome: 'PENDING_REPLY' as const,
      faultAt: null,
      resolvedAt: null,
    };
    expect(
      resolveAction({
        row,
        feedback: silentFeedback,
        order: inCare,
        fault: false,
        now,
      }),
    ).toEqual({
      error: null,
      kind: 'SILENCE',
      outcome: 'NOT_FAULT',
      setFaultAt: null,
    });
  });

  it('dòng im lặng: khách đã bấm lấy về / đơn đã rời đang chăm → SILENCE_LOCKED; phán lỗi thì giữ nguyên, mốc không đổi', () => {
    const row = { outcome: 'FAULT' as const, faultAt: DUE, resolvedAt: null };
    for (const order of [
      { status: 'IN_CARE', serviceEndAt: now },
      { status: 'RETURN_IN_PROGRESS', serviceEndAt: null },
    ]) {
      expect(
        resolveAction({
          row,
          feedback: silentFeedback,
          order,
          fault: false,
          now,
        }),
      ).toEqual({ error: 'CARE_FEEDBACK_SILENCE_LOCKED' });
    }
    expect(
      resolveAction({
        row,
        feedback: silentFeedback,
        order: { status: 'RETURN_IN_PROGRESS', serviceEndAt: now },
        fault: true,
        now,
      }),
    ).toEqual({
      error: null,
      kind: 'SILENCE',
      outcome: 'FAULT',
      setFaultAt: null,
    });
  });

  it('dòng FAULT do vườn trả lời không kháng / NO_DEDUCTION / đã phán → LINE_FINAL; còn chờ vườn → AWAITING_REPLY', () => {
    const base = { faultAt: null, resolvedAt: null };
    for (const outcome of ['FAULT', 'NO_DEDUCTION', 'NOT_FAULT'] as const) {
      expect(
        resolveAction({
          row: { ...base, outcome },
          feedback: repliedFeedback,
          order: inCare,
          fault: false,
          now,
        }),
      ).toEqual({ error: 'CARE_FEEDBACK_LINE_FINAL' });
    }
    expect(
      resolveAction({
        row: { outcome: 'NOT_FAULT', faultAt: DUE, resolvedAt: now },
        feedback: silentFeedback,
        order: inCare,
        fault: true,
        now,
      }),
    ).toEqual({ error: 'CARE_FEEDBACK_LINE_FINAL' });
    expect(
      resolveAction({
        row: { ...base, outcome: 'PENDING_REPLY' },
        feedback: silentFeedback,
        order: inCare,
        fault: true,
        now: at(SENT, HOUR),
      }),
    ).toEqual({ error: 'CARE_FEEDBACK_AWAITING_REPLY' });
  });
});
