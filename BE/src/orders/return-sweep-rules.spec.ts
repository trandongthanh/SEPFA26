import {
  type AbandonReviewFacts,
  isAbandonReviewDue,
  isReturnLate,
  isReturnReminderDue,
  type ReturnSweepFacts,
} from './return-sweep-rules';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
// Hạn trả 19:00 02/12 (giờ VN) = 12:00Z.
const DUE = new Date('2026-12-02T12:00:00Z');
const at = (offsetMs: number) => new Date(DUE.getTime() + offsetMs);

function returning(over: Partial<ReturnSweepFacts> = {}): ReturnSweepFacts {
  return {
    status: 'IN_CARE',
    returnDueAt: DUE,
    returnRemindedAt: null,
    returnLateAt: null,
    ...over,
  };
}

// Báo vắng 18:00 01/12 (giờ VN) = 11:00Z.
const ABSENT = new Date('2026-12-01T11:00:00Z');
function absent(over: Partial<AbandonReviewFacts> = {}): AbandonReviewFacts {
  return {
    status: 'IN_CARE',
    customerAbsentCount: 1,
    absentReportedAt: ABSENT,
    redeliveryAt: null,
    abandonReviewAt: null,
    abandonedAt: null,
    ...over,
  };
}

describe('isReturnReminderDue — nhắc vườn khi còn 6 giờ', () => {
  it.each([
    ['còn 6 giờ 1 phút → chưa nhắc', -6 * HOUR_MS - MINUTE_MS, false],
    ['còn đúng 6 giờ → nhắc', -6 * HOUR_MS, true],
    ['còn 5 giờ 59 phút → nhắc', -6 * HOUR_MS + MINUTE_MS, true],
    ['còn 1 ms → nhắc', -1, true],
    ['đúng hạn → không nhắc (đã là trễ)', 0, false],
    ['quá hạn 1 phút → không nhắc', MINUTE_MS, false],
  ])('%s', (_label, offset, expected) => {
    expect(isReturnReminderDue(returning(), at(offset))).toBe(expected);
  });

  it('đang mở phiên trả (RETURN_IN_PROGRESS) vẫn nhắc', () => {
    expect(
      isReturnReminderDue(
        returning({ status: 'RETURN_IN_PROGRESS' }),
        at(-HOUR_MS),
      ),
    ).toBe(true);
  });

  it('đã nhắc rồi / chưa có hạn (đồng hồ dừng) / đơn đã sang chờ khách xác nhận → không nhắc', () => {
    const now = at(-HOUR_MS);
    expect(isReturnReminderDue(returning({ returnRemindedAt: now }), now)).toBe(
      false,
    );
    expect(isReturnReminderDue(returning({ returnDueAt: null }), now)).toBe(
      false,
    );
    expect(
      isReturnReminderDue(
        returning({ status: 'RETURN_AWAITING_CONFIRM' }),
        now,
      ),
    ).toBe(false);
  });
});

describe('isReturnLate — vườn trễ hạn trả', () => {
  it.each([
    ['còn 1 phút → chưa trễ', -MINUTE_MS, false],
    ['còn 1 ms → chưa trễ', -1, false],
    ['đúng hạn → trễ', 0, true],
    ['quá hạn 1 phút → trễ', MINUTE_MS, true],
  ])('%s', (_label, offset, expected) => {
    expect(isReturnLate(returning(), at(offset))).toBe(expected);
  });

  it('đã đánh dấu trễ → không đánh dấu lần 2 (chỉ cộng lần trễ cho vườn một lần)', () => {
    expect(isReturnLate(returning({ returnLateAt: DUE }), at(HOUR_MS))).toBe(
      false,
    );
  });

  it('đồng hồ dừng (vừa báo vắng, hạn rỗng) / đơn đã COMPLETED → không trễ', () => {
    expect(isReturnLate(returning({ returnDueAt: null }), at(HOUR_MS))).toBe(
      false,
    );
    expect(isReturnLate(returning({ status: 'COMPLETED' }), at(HOUR_MS))).toBe(
      false,
    );
  });
});

describe('isAbandonReviewDue — vắng 1 lần quá 48 giờ chưa chọn giờ', () => {
  const after = (ms: number) => new Date(ABSENT.getTime() + ms);

  it.each([
    ['47 giờ 59 phút → chưa', 48 * HOUR_MS - MINUTE_MS, false],
    ['đúng 48 giờ → chưa (khách vẫn còn chọn được)', 48 * HOUR_MS, false],
    ['48 giờ + 1 ms → vào hàng chờ', 48 * HOUR_MS + 1, true],
    ['48 giờ 1 phút → vào hàng chờ', 48 * HOUR_MS + MINUTE_MS, true],
  ])('%s', (_label, offset, expected) => {
    expect(isAbandonReviewDue(absent(), after(offset))).toBe(expected);
  });

  it('khách đã chọn giờ / vắng 0 hoặc 2 lần / đã vào hàng chờ / đã bỏ cây / đơn không còn IN_CARE → không', () => {
    const now = after(49 * HOUR_MS);
    for (const over of [
      { redeliveryAt: after(40 * HOUR_MS) },
      { customerAbsentCount: 0 },
      { customerAbsentCount: 2 },
      { abandonReviewAt: after(48 * HOUR_MS + MINUTE_MS) },
      { abandonedAt: now },
      { status: 'COMPLETED' as const },
      { absentReportedAt: null },
    ]) {
      expect(isAbandonReviewDue(absent(over), now)).toBe(false);
    }
  });
});
