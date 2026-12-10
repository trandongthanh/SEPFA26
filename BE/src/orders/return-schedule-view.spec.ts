import {
  buildAbandonment,
  buildReturnSchedule,
  type ReturnScheduleFacts,
} from './return-schedule-view';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
// Báo vắng 18:00 01/12 (giờ VN) = 11:00Z.
const ABSENT = new Date('2026-12-01T11:00:00Z');
const after = (ms: number) => new Date(ABSENT.getTime() + ms);

function facts(over: Partial<ReturnScheduleFacts> = {}): ReturnScheduleFacts {
  return {
    status: 'IN_CARE',
    returnDueAt: null,
    returnLateAt: null,
    customerAbsentCount: 0,
    absentReportedAt: null,
    redeliveryAt: null,
    abandonReviewAt: null,
    abandonedAt: null,
    ...over,
  };
}

describe('buildReturnSchedule', () => {
  it('chưa có hạn trả, chưa vắng, chưa trễ → null', () => {
    expect(buildReturnSchedule(facts(), 'CUSTOMER', ABSENT)).toBeNull();
  });

  it('đơn lấy sớm đang có hạn trả → hiện hạn, chưa trễ, không có gì về vắng', () => {
    const due = after(24 * HOUR_MS);
    expect(
      buildReturnSchedule(facts({ returnDueAt: due }), 'PROVIDER', ABSENT),
    ).toEqual({
      returnDueAt: due,
      isLate: false,
      lateAt: null,
      absentCount: 0,
      absentReportedAt: null,
      rescheduleDeadline: null,
      canReschedule: false,
      redeliveryEarliest: null,
      redeliveryLatest: null,
      redeliveryAt: null,
      secondAbsenceWindow: null,
      awaitingAdmin: false,
    });
  });

  it('đã trễ → isLate + lateAt', () => {
    const late = after(HOUR_MS);
    const view = buildReturnSchedule(
      facts({ returnDueAt: ABSENT, returnLateAt: late }),
      'CUSTOMER',
      after(2 * HOUR_MS),
    );
    expect(view).toMatchObject({ isLate: true, lateAt: late });
  });

  it('returnDueAt chỉ trả khi IN_CARE / RETURN_IN_PROGRESS; trạng thái khác → null (còn isLate/lateAt)', () => {
    const due = after(24 * HOUR_MS);
    for (const status of ['IN_CARE', 'RETURN_IN_PROGRESS'] as const) {
      expect(
        buildReturnSchedule(
          facts({ status, returnDueAt: due }),
          'CUSTOMER',
          ABSENT,
        )?.returnDueAt,
      ).toEqual(due);
    }
    for (const status of [
      'RETURN_AWAITING_CONFIRM',
      'COMPLETED',
      'DISPUTED',
    ] as const) {
      expect(
        buildReturnSchedule(
          facts({ status, returnDueAt: due, returnLateAt: after(HOUR_MS) }),
          'PROVIDER',
          ABSENT,
        ),
      ).toMatchObject({ returnDueAt: null, isLate: true });
    }
  });

  it('vắng 1 lần, khách mở màn sau 1 giờ → chọn giờ được trong [bây giờ + 3 giờ, báo vắng + 48 giờ]', () => {
    const now = after(HOUR_MS);
    const view = buildReturnSchedule(
      facts({ customerAbsentCount: 1, absentReportedAt: ABSENT }),
      'CUSTOMER',
      now,
    );
    expect(view).toMatchObject({
      returnDueAt: null,
      absentCount: 1,
      rescheduleDeadline: after(48 * HOUR_MS),
      canReschedule: true,
      redeliveryEarliest: after(4 * HOUR_MS),
      redeliveryLatest: after(48 * HOUR_MS),
      secondAbsenceWindow: null,
    });
  });

  it.each([
    // Giờ chọn phải ≥ lúc chọn + 3 giờ và ≤ báo vắng + 48 giờ → mốc cuối còn chọn được là báo vắng + 45 giờ.
    [
      'đúng 45 giờ → vẫn chọn được (chỉ còn đúng mốc 48 giờ)',
      45 * HOUR_MS,
      true,
    ],
    [
      '45 giờ + 1 phút → không còn giờ hợp lệ, ẩn nút',
      45 * HOUR_MS + MINUTE_MS,
      false,
    ],
    ['48 giờ + 1 phút → hết hạn chọn', 48 * HOUR_MS + MINUTE_MS, false],
  ])('%s', (_label, offset, expected) => {
    const view = buildReturnSchedule(
      facts({ customerAbsentCount: 1, absentReportedAt: ABSENT }),
      'CUSTOMER',
      after(offset),
    );
    expect(view?.canReschedule).toBe(expected);
    expect(view?.redeliveryEarliest !== null).toBe(expected);
  });

  it('vai vườn luôn canReschedule = false, không có khoảng chọn giờ', () => {
    const view = buildReturnSchedule(
      facts({ customerAbsentCount: 1, absentReportedAt: ABSENT }),
      'PROVIDER',
      after(HOUR_MS),
    );
    expect(view).toMatchObject({
      canReschedule: false,
      redeliveryEarliest: null,
      redeliveryLatest: null,
    });
  });

  it('khách đã chọn giờ 19:00 02/12 → không chọn lại được; vườn báo vắng lần 2 từ 19:00 trở đi (to = null)', () => {
    const redeliveryAt = after(25 * HOUR_MS);
    const view = buildReturnSchedule(
      facts({
        customerAbsentCount: 1,
        absentReportedAt: ABSENT,
        redeliveryAt,
        returnDueAt: new Date(redeliveryAt.getTime() + 30 * MINUTE_MS),
      }),
      'CUSTOMER',
      after(2 * HOUR_MS),
    );
    expect(view).toMatchObject({
      canReschedule: false,
      redeliveryAt,
      // Báo vắng lần 2 từ 19:00 trở đi, không còn mốc trên.
      secondAbsenceWindow: { from: redeliveryAt, to: null },
      returnDueAt: new Date(redeliveryAt.getTime() + 30 * MINUTE_MS),
    });
  });

  it('vắng 2 lần, chờ Admin → awaitingAdmin, không còn khung báo vắng lần 2; Admin chốt rồi → hết chờ', () => {
    const base = facts({
      customerAbsentCount: 2,
      absentReportedAt: after(26 * HOUR_MS),
      redeliveryAt: after(25 * HOUR_MS),
      abandonReviewAt: after(26 * HOUR_MS),
    });
    const now = after(27 * HOUR_MS);
    expect(buildReturnSchedule(base, 'CUSTOMER', now)).toMatchObject({
      awaitingAdmin: true,
      canReschedule: false,
      secondAbsenceWindow: null,
    });
    expect(
      buildReturnSchedule(
        { ...base, status: 'COMPLETED', abandonedAt: now },
        'PROVIDER',
        now,
      )?.awaitingAdmin,
    ).toBe(false);
  });
});

describe('buildAbandonment', () => {
  it('chưa bỏ cây → null; đã bỏ cây → bốn mốc', () => {
    const empty = {
      abandonedAt: null,
      abandonNote: null,
      plantHoldUntil: null,
      plantsCollectedAt: null,
    };
    expect(buildAbandonment(empty)).toBeNull();
    const at = new Date('2026-12-14T02:00:00Z');
    const hold = new Date('2026-12-28T02:00:00Z');
    expect(
      buildAbandonment({
        ...empty,
        abandonedAt: at,
        abandonNote: 'Đã gọi 3 lần',
        plantHoldUntil: hold,
      }),
    ).toEqual({
      abandonedAt: at,
      note: 'Đã gọi 3 lần',
      plantHoldUntil: hold,
      plantsCollectedAt: null,
    });
  });
});
