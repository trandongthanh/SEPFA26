import { reportPeriodStates } from '../care-reports/report-windows';
import {
  buildNextAction,
  type NextActionFacts,
  type NextActionRole,
} from './order-next-action';

// Giờ VN = UTC + 7. vn('2026-12-21T15:00') = 15:00 21/12 giờ VN.
const vn = (local: string) => new Date(`${local}:00+07:00`);

function facts(over: {
  order?: Partial<NextActionFacts['order']>;
  [k: string]: unknown;
}): NextActionFacts {
  const { order, ...rest } = over;
  return {
    order: {
      status: 'DRAFT',
      providerRespondDueAt: null,
      agreementDueAt: null,
      paymentDueAt: null,
      scheduledPickupAt: vn('2026-12-22T18:00'),
      careStartedAt: null,
      careDueAt: null,
      serviceEndAt: null,
      returnDueAt: null,
      customerAbsentCount: 0,
      absentReportedAt: null,
      redeliveryAt: null,
      abandonReviewAt: null,
      abandonedAt: null,
      plantHoldUntil: null,
      plantsCollectedAt: null,
      ...order,
    },
    signedRoles: [],
    inHandover: null,
    securityDepositDueAt: null,
    outHandover: null,
    handoverOpenFrom: vn('2026-12-22T15:00'),
    dispute: null,
    addons: [],
    reportPeriods: null,
    ...(rest as Partial<NextActionFacts>),
  };
}

const now = vn('2026-12-21T10:00');
const both = (f: NextActionFacts, at = now) => ({
  c: buildNextAction(f, 'CUSTOMER', at),
  p: buildNextAction(f, 'PROVIDER', at),
});

describe('buildNextAction — trước khi nhận cây', () => {
  it('DRAFT: khách gửi đơn, vườn không có việc', () => {
    const { c, p } = both(facts({}));
    expect(c).toMatchObject({
      actor: 'YOU',
      code: 'SUBMIT_ORDER',
      dueAt: null,
    });
    expect(p).toBeNull();
  });

  it('PENDING_PROVIDER: vườn trả lời trước hạn, khách chờ', () => {
    const due = vn('2026-12-21T15:00');
    const { c, p } = both(
      facts({
        order: { status: 'PENDING_PROVIDER', providerRespondDueAt: due },
      }),
    );
    expect(p).toEqual({
      actor: 'YOU',
      code: 'RESPOND_ORDER',
      message: 'Nhận hoặc từ chối đơn trước 15:00 21/12.',
      dueAt: due,
      onTimeout: 'Quá hạn đơn tự hết hạn.',
    });
    expect(c).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_PROVIDER_RESPONSE',
      message: 'Chờ nhà vườn trả lời đơn trước 15:00 21/12.',
      dueAt: due,
    });
  });

  it('PENDING_PROVIDER đơn cũ không có hạn: câu không kèm giờ', () => {
    const { p } = both(facts({ order: { status: 'PENDING_PROVIDER' } }));
    expect(p).toMatchObject({ message: 'Nhận hoặc từ chối đơn.', dueAt: null });
  });

  it.each<[NextActionRole[], string, string]>([
    [[], 'SIGN_AGREEMENT', 'SIGN_AGREEMENT'],
    [['CUSTOMER'], 'WAIT_OTHER_SIGNATURE', 'SIGN_AGREEMENT'],
    [['PROVIDER'], 'SIGN_AGREEMENT', 'WAIT_OTHER_SIGNATURE'],
  ])(
    'AGREEMENT_PENDING đã ký %j → khách %s, vườn %s',
    (signed, cCode, pCode) => {
      const due = vn('2026-12-21T15:00');
      const { c, p } = both(
        facts({
          order: { status: 'AGREEMENT_PENDING', agreementDueAt: due },
          signedRoles: signed,
        }),
      );
      expect(c).toMatchObject({
        code: cCode,
        dueAt: due,
        onTimeout: 'Quá hạn đơn tự huỷ.',
      });
      expect(p).toMatchObject({ code: pCode, dueAt: due });
      if (cCode === 'WAIT_OTHER_SIGNATURE') {
        expect(c?.message).toBe('Chờ nhà vườn ký hợp đồng trước 15:00 21/12.');
      }
      if (pCode === 'WAIT_OTHER_SIGNATURE') {
        expect(p?.message).toBe('Chờ khách ký hợp đồng trước 15:00 21/12.');
      }
    },
  );

  it('AWAITING_PAYMENT: khách trả tiền, vườn chờ', () => {
    const due = vn('2026-12-21T15:00');
    const { c, p } = both(
      facts({ order: { status: 'AWAITING_PAYMENT', paymentDueAt: due } }),
    );
    expect(c).toMatchObject({
      actor: 'YOU',
      code: 'PAY_ORDER',
      message: 'Thanh toán đơn trước 15:00 21/12.',
    });
    expect(p).toMatchObject({ actor: 'OTHER_PARTY', code: 'WAIT_PAYMENT' });
  });

  it('PAID: khách thấy giờ hẹn + còn huỷ miễn phí; vườn đi lấy cây', () => {
    const f = facts({ order: { status: 'PAID' } }); // hẹn 18:00 22/12
    const { c, p } = both(f);
    expect(c).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_PICKUP',
      message:
        'Nhà vườn tới lấy cây lúc 18:00 22/12. Bạn huỷ miễn phí được tới 15:00 22/12.',
      onTimeout:
        'Quá 18:00 23/12 mà vườn chưa nhận cây, đơn tự huỷ và bạn được hoàn 100%.',
    });
    expect(p).toMatchObject({
      actor: 'YOU',
      code: 'PICKUP_PLANTS',
      message:
        'Tới nhà khách lấy cây lúc 18:00 22/12. Bắt đầu bàn giao được từ 15:00 22/12.',
    });
    // Tới mốc mở nút thì bỏ câu nhắc.
    expect(
      buildNextAction(f, 'PROVIDER', vn('2026-12-22T15:00'))?.message,
    ).toBe('Tới nhà khách lấy cây lúc 18:00 22/12.');
  });

  it('PAID: đúng mốc giờ hẹn − 3 giờ thì không còn câu huỷ miễn phí', () => {
    const f = facts({ order: { status: 'PAID' } });
    const c = buildNextAction(f, 'CUSTOMER', vn('2026-12-22T15:00'));
    expect(c?.message).toBe('Nhà vườn tới lấy cây lúc 18:00 22/12.');
  });

  it('HANDOVER_IN_PROGRESS: hạn = giờ hẹn + 24 giờ', () => {
    const { c, p } = both(facts({ order: { status: 'HANDOVER_IN_PROGRESS' } }));
    expect(p).toMatchObject({
      code: 'FINISH_HANDOVER',
      message: 'Khám cây và chốt biên bản nhận cây trước 18:00 23/12.',
      dueAt: vn('2026-12-23T18:00'),
    });
    expect(c).toMatchObject({ actor: 'OTHER_PARTY', code: 'WAIT_HANDOVER' });
  });

  it('HANDOVER_AWAITING_CONFIRM chờ khách: khách trả lời biên bản', () => {
    const due = vn('2026-12-22T20:10');
    const { c, p } = both(
      facts({
        order: { status: 'HANDOVER_AWAITING_CONFIRM' },
        inHandover: {
          status: 'AWAITING_CUSTOMER',
          customerConfirmDueAt: due,
          keepsPickupFee: true,
        },
      }),
    );
    expect(c).toMatchObject({
      actor: 'YOU',
      code: 'CONFIRM_HANDOVER',
      message: 'Xem biên bản nhận cây và trả lời trước 20:10 22/12.',
      dueAt: due,
    });
    expect(c?.onTimeout).toBe(
      'Quá hạn coi như bạn không giao cây: đơn tự huỷ, bạn được hoàn tiền trừ phí lấy cây.',
    );
    expect(p).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_HANDOVER_CONFIRM',
      onTimeout: 'Quá hạn đơn tự huỷ, bạn giữ phí lấy cây.',
    });
    // Không ảnh khám nào gần nhà khách → khách nhận đủ.
    const far = both(
      facts({
        order: { status: 'HANDOVER_AWAITING_CONFIRM' },
        inHandover: {
          status: 'AWAITING_CUSTOMER',
          customerConfirmDueAt: due,
          keepsPickupFee: false,
        },
      }),
    );
    expect(far.c?.onTimeout).toContain('bạn được hoàn 100%');
    expect(far.p?.onTimeout).toContain('khách được hoàn 100%');
  });

  it('HANDOVER_AWAITING_CONFIRM mà phiên đã xác nhận (đang chuyển trạng thái): SYSTEM PROCESSING', () => {
    const { c, p } = both(
      facts({
        order: { status: 'HANDOVER_AWAITING_CONFIRM' },
        inHandover: {
          status: 'CONFIRMED',
          customerConfirmDueAt: null,
          keepsPickupFee: true,
        },
      }),
    );
    expect(c).toMatchObject({ actor: 'SYSTEM', code: 'PROCESSING' });
    expect(p).toMatchObject({ actor: 'SYSTEM', code: 'PROCESSING' });
  });

  it('HANDOVER_AWAITING_CONFIRM chờ tiền bảo đảm: khách thấy hạn (không thấy số tiền)', () => {
    const due = vn('2026-12-22T22:10');
    const { c, p } = both(
      facts({
        order: { status: 'HANDOVER_AWAITING_CONFIRM' },
        inHandover: {
          status: 'AWAITING_DEPOSIT',
          customerConfirmDueAt: null,
          keepsPickupFee: true,
        },
        securityDepositDueAt: due,
      }),
    );
    expect(c).toEqual({
      actor: 'OTHER_PARTY',
      code: 'WAIT_SECURITY_DEPOSIT',
      message: 'Chờ nhà vườn nộp tiền bảo đảm trước 22:10 22/12.',
      dueAt: due,
      onTimeout: 'Quá hạn đơn tự huỷ và bạn được hoàn 100%.',
    });
    expect(p).toMatchObject({
      actor: 'YOU',
      code: 'PAY_SECURITY_DEPOSIT',
      dueAt: due,
    });
  });
});

describe('buildNextAction — đang chăm', () => {
  // Bắt đầu chăm 09:00 01/12 (trước 12:00 → ngày 1 = 01/12), gói 30 ngày, 7 ngày/lần.
  const careStartedAt = vn('2026-12-01T09:00');
  const careDueAt = vn('2026-12-31T09:00');
  const care = { status: 'IN_CARE' as const, careStartedAt, careDueAt };
  const periods = (at: Date, submitted: number[] = []) =>
    reportPeriodStates({
      durationDays: 30,
      reportFrequencyDays: 7,
      careStartedAt,
      serviceEndAt: null,
      orderStatus: 'IN_CARE',
      submittedPeriods: submitted,
      now: at,
    });

  it('kỳ báo cáo đang mở: vườn nộp trước hết ngày đóng; khách thấy đang chăm', () => {
    const at = vn('2026-12-07T10:00'); // kỳ 1: ngày 6–8 = 06/12–08/12
    const f = facts({ order: care, reportPeriods: periods(at) });
    const { c, p } = both(f, at);
    expect(p).toEqual({
      actor: 'YOU',
      code: 'SUBMIT_CARE_REPORT',
      message: 'Nộp báo cáo kỳ 1, hạn chót hết ngày 08/12.',
      dueAt: vn('2026-12-09T00:00'),
      onTimeout: 'Quá hạn kỳ này bị ghi bỏ lỡ.',
    });
    expect(c).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'IN_CARE',
      message: 'Nhà vườn đang chăm cây tới 09:00 31/12.',
    });
  });

  it('kỳ đã nộp, kỳ sau chưa mở: vườn thấy ngày mở kỳ sau', () => {
    const at = vn('2026-12-09T10:00');
    const f = facts({ order: care, reportPeriods: periods(at, [1]) });
    expect(buildNextAction(f, 'PROVIDER', at)).toMatchObject({
      actor: 'SYSTEM',
      code: 'NEXT_CARE_REPORT',
      message: 'Kỳ báo cáo 2 mở từ ngày 13/12.',
    });
  });

  it('add-on: khách thấy việc có hạn sớm nhất; add-on quá hạn bị bỏ', () => {
    const at = vn('2026-12-09T10:00');
    const f = facts({
      order: care,
      addons: [
        {
          title: 'Thay giá thể',
          status: 'PENDING',
          respondDueAt: vn('2026-12-10T12:00'),
          paymentDueAt: null,
        },
        {
          title: 'Phun thuốc',
          status: 'ACCEPTED',
          respondDueAt: vn('2026-12-08T12:00'),
          paymentDueAt: vn('2026-12-10T09:00'),
        },
        {
          title: 'Đã quá hạn',
          status: 'PENDING',
          respondDueAt: vn('2026-12-09T09:00'),
          paymentDueAt: null,
        },
      ],
    });
    expect(buildNextAction(f, 'CUSTOMER', at)).toMatchObject({
      actor: 'YOU',
      code: 'PAY_ADDON',
      message: 'Thanh toán dịch vụ "Phun thuốc" trước 09:00 10/12.',
    });
  });

  it('hết hạn chăm, kỳ cuối còn mở: vườn nộp báo cáo cuối rồi trả', () => {
    // Bắt đầu 14:00 01/12 (từ 12:00 → ngày 1 = 02/12), hạn chăm 14:00 31/12; kỳ 5 chỉ ngày 30 = 31/12.
    const started = vn('2026-12-01T14:00');
    const at = vn('2026-12-31T15:00');
    const f = facts({
      order: {
        status: 'IN_CARE',
        careStartedAt: started,
        careDueAt: vn('2026-12-31T14:00'),
      },
      reportPeriods: reportPeriodStates({
        durationDays: 30,
        reportFrequencyDays: 7,
        careStartedAt: started,
        serviceEndAt: null,
        orderStatus: 'IN_CARE',
        submittedPeriods: [1, 2, 3, 4],
        now: at,
      }),
    });
    expect(buildNextAction(f, 'PROVIDER', at)).toEqual({
      actor: 'YOU',
      code: 'SUBMIT_FINAL_REPORT',
      message:
        'Đã hết hạn chăm: nộp báo cáo kỳ 5 (hết ngày 31/12) rồi bắt đầu trả cây.',
      dueAt: vn('2027-01-01T00:00'),
      onTimeout: 'Quá hạn kỳ này bị ghi bỏ lỡ.',
    });
  });

  it('hết hạn chăm, không còn kỳ mở: vườn trả cây (chưa có hạn), khách chờ', () => {
    const at = vn('2026-12-31T10:00');
    const f = facts({ order: care, reportPeriods: [] });
    const { c, p } = both(f, at);
    expect(p).toMatchObject({
      actor: 'YOU',
      code: 'RETURN_PLANTS',
      message: 'Đã hết hạn chăm từ 09:00 31/12, mang cây trả khách.',
      dueAt: null,
    });
    expect(c).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_RETURN',
      dueAt: null,
    });
  });

  it('hết hạn chăm, add-on khách đã trả tiền chưa làm xong: vườn báo xong add-on trước', () => {
    const at = vn('2026-12-31T10:00');
    const f = facts({
      order: care,
      reportPeriods: [],
      addons: [
        {
          title: 'Thay chậu',
          status: 'PAID',
          respondDueAt: vn('2026-12-20T00:00'),
          paymentDueAt: vn('2026-12-21T00:00'),
        },
      ],
    });
    expect(buildNextAction(f, 'PROVIDER', at)).toEqual({
      actor: 'YOU',
      code: 'COMPLETE_ADDON',
      message:
        'Báo xong (hoặc hoàn tiền) dịch vụ "Thay chậu" rồi mới trả cây được.',
      dueAt: null,
      onTimeout: null,
    });
  });

  it('hết hạn chăm, add-on chờ khách trả tiền: vườn chờ, khách thấy PAY_ADDON', () => {
    const at = vn('2026-12-31T10:00');
    const payBy = vn('2026-12-31T20:00');
    const f = facts({
      order: care,
      reportPeriods: [],
      addons: [
        {
          title: 'Phun thuốc',
          status: 'ACCEPTED',
          respondDueAt: vn('2026-12-30T00:00'),
          paymentDueAt: payBy,
        },
      ],
    });
    const { c, p } = both(f, at);
    expect(p).toEqual({
      actor: 'OTHER_PARTY',
      code: 'WAIT_ADDON_PAYMENT',
      message:
        'Chờ khách thanh toán dịch vụ "Phun thuốc" trước 20:00 31/12 rồi mới trả cây được.',
      dueAt: payBy,
      onTimeout: 'Quá hạn dịch vụ tự huỷ, bạn trả cây được ngay.',
    });
    expect(c).toMatchObject({ actor: 'YOU', code: 'PAY_ADDON', dueAt: payBy });
    // Quá hạn trả tiền → không còn chặn, vườn trả cây.
    expect(
      buildNextAction(f, 'PROVIDER', vn('2026-12-31T20:01')),
    ).toMatchObject({ code: 'RETURN_PLANTS' });
  });

  it('lấy sớm, đã qua hạn trả: câu "đã quá hạn", không còn "trước …"', () => {
    const due = vn('2026-12-11T14:00');
    const f = facts({
      order: {
        ...care,
        serviceEndAt: vn('2026-12-10T14:00'),
        returnDueAt: due,
      },
    });
    const { c, p } = both(f, due);
    expect(p).toEqual({
      actor: 'YOU',
      code: 'RETURN_PLANTS',
      message:
        'Đã quá hạn trả cây từ 14:00 11/12 (đã ghi trả trễ) — giao cây cho khách ngay.',
      dueAt: due,
      onTimeout: null,
    });
    expect(c).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_RETURN',
      message: 'Nhà vườn đã quá hạn trả cây từ 14:00 11/12, admin đã được báo.',
    });
  });

  it('lấy sớm: vườn trả trước hạn, ưu tiên hơn add-on và báo cáo', () => {
    const due = vn('2026-12-11T14:00');
    const f = facts({
      order: {
        ...care,
        serviceEndAt: vn('2026-12-10T14:00'),
        returnDueAt: due,
      },
      addons: [
        {
          title: 'X',
          status: 'PENDING',
          respondDueAt: vn('2026-12-12T00:00'),
          paymentDueAt: null,
        },
      ],
    });
    const { c, p } = both(f, vn('2026-12-10T15:00'));
    expect(p).toMatchObject({
      code: 'RETURN_PLANTS',
      message: 'Trả cây cho khách trước 14:00 11/12.',
      onTimeout: 'Quá hạn bị ghi trả trễ.',
    });
    expect(c).toMatchObject({ code: 'WAIT_RETURN', dueAt: due });
  });

  it('khách vắng 1 lần: hạn chọn giờ = báo vắng + 45 giờ', () => {
    const f = facts({
      order: {
        ...care,
        customerAbsentCount: 1,
        absentReportedAt: vn('2026-12-01T18:00'),
      },
    });
    const { c, p } = both(f, vn('2026-12-02T10:00'));
    expect(c).toMatchObject({
      actor: 'YOU',
      code: 'CHOOSE_REDELIVERY',
      message: 'Chọn giờ nhà vườn giao lại cây trước 15:00 03/12.',
      dueAt: vn('2026-12-03T15:00'),
    });
    expect(p).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_REDELIVERY_TIME',
    });
  });

  it('khách vắng, đã qua giờ 45: chờ admin', () => {
    const f = facts({
      order: {
        ...care,
        customerAbsentCount: 1,
        absentReportedAt: vn('2026-12-01T18:00'),
      },
    });
    expect(
      buildNextAction(f, 'CUSTOMER', vn('2026-12-03T15:01')),
    ).toMatchObject({
      actor: 'ADMIN',
      code: 'ADMIN_ABANDON_REVIEW',
    });
  });

  it('đã chọn giờ giao lại: vườn giao đúng giờ, chậm nhất + 30 phút', () => {
    const f = facts({
      order: {
        ...care,
        customerAbsentCount: 1,
        absentReportedAt: vn('2026-12-01T18:00'),
        redeliveryAt: vn('2026-12-02T19:00'),
        returnDueAt: vn('2026-12-02T19:30'),
      },
    });
    expect(
      buildNextAction(f, 'PROVIDER', vn('2026-12-02T10:00')),
    ).toMatchObject({
      code: 'RETURN_PLANTS',
      message: 'Giao lại cây cho khách lúc 19:00 02/12, chậm nhất 19:30 02/12.',
    });
  });

  it('chờ admin xét bỏ cây: cả hai vai thấy ADMIN', () => {
    const f = facts({
      order: {
        ...care,
        customerAbsentCount: 2,
        abandonReviewAt: vn('2026-12-03T19:00'),
      },
    });
    const { c, p } = both(f);
    expect(c).toMatchObject({ actor: 'ADMIN', code: 'ADMIN_ABANDON_REVIEW' });
    expect(p).toMatchObject({ actor: 'ADMIN', code: 'ADMIN_ABANDON_REVIEW' });
  });
});

describe('buildNextAction — trả cây, tranh chấp, kết thúc', () => {
  it('RETURN_IN_PROGRESS đơn đúng lịch (chưa có hạn): không kèm giờ, không câu trễ', () => {
    const { c, p } = both(facts({ order: { status: 'RETURN_IN_PROGRESS' } }));
    expect(p).toMatchObject({
      code: 'FINISH_RETURN',
      message: 'Giao cây và chốt biên bản trả cây.',
      onTimeout: null,
    });
    expect(c).toMatchObject({
      code: 'WAIT_RETURN',
      message: 'Nhà vườn đang mang cây tới.',
    });
  });

  it('RETURN_AWAITING_CONFIRM: khách xác nhận / tranh chấp trong 48 giờ', () => {
    const due = vn('2027-01-04T10:00');
    const { c, p } = both(
      facts({
        order: { status: 'RETURN_AWAITING_CONFIRM' },
        outHandover: { status: 'AWAITING_CUSTOMER', customerConfirmDueAt: due },
      }),
    );
    expect(c).toMatchObject({
      actor: 'YOU',
      code: 'CONFIRM_RETURN',
      message:
        'Kiểm tra cây rồi xác nhận đã nhận lại, hoặc mở tranh chấp trước 10:00 04/01.',
      onTimeout:
        'Quá hạn hệ thống tự xác nhận, bạn không mở tranh chấp được nữa.',
    });
    expect(p).toMatchObject({
      actor: 'OTHER_PARTY',
      code: 'WAIT_RETURN_CONFIRM',
      dueAt: due,
    });
  });

  it('DISPUTED thương lượng → cả hai vai YOU; admin → ADMIN kèm hạn dự kiến', () => {
    const nego = facts({
      order: { status: 'DISPUTED' },
      dispute: {
        status: 'NEGOTIATING',
        negotiationDueAt: vn('2027-01-06T10:00'),
        adminDueAt: null,
      },
    });
    expect(buildNextAction(nego, 'CUSTOMER', now)?.message).toBe(
      'Thương lượng tranh chấp với nhà vườn trước 10:00 06/01.',
    );
    expect(buildNextAction(nego, 'PROVIDER', now)?.message).toBe(
      'Thương lượng tranh chấp với khách trước 10:00 06/01.',
    );
    const admin = facts({
      order: { status: 'DISPUTED' },
      dispute: {
        status: 'ADMIN_REVIEW',
        negotiationDueAt: null,
        adminDueAt: vn('2027-01-11T10:00'),
      },
    });
    expect(buildNextAction(admin, 'CUSTOMER', now)).toMatchObject({
      actor: 'ADMIN',
      message:
        'Admin đang phân xử tranh chấp, dự kiến có kết quả trước 10:00 11/01.',
    });
  });

  it('COMPLETED bỏ cây chưa lấy: khách tới lấy, vườn giữ; đã lấy → null', () => {
    const hold = vn('2026-12-17T19:00');
    const f = facts({
      order: {
        status: 'COMPLETED',
        abandonedAt: vn('2026-12-03T19:00'),
        plantHoldUntil: hold,
      },
    });
    const { c, p } = both(f, vn('2026-12-10T10:00'));
    expect(c).toMatchObject({
      code: 'COLLECT_PLANTS',
      message: 'Tới nhà vườn lấy cây trước 19:00 17/12.',
    });
    expect(p).toMatchObject({ code: 'HOLD_PLANTS', dueAt: hold });
    // Hết 14 ngày giữ cây: không còn "trước …".
    const late = both(f, hold);
    expect(late.c?.message).toBe(
      'Đã hết 14 ngày giữ cây (19:00 17/12) — liên hệ nhà vườn nếu còn muốn lấy cây.',
    );
    expect(late.p?.message).toBe(
      'Đã hết 14 ngày giữ cây (19:00 17/12); khách tới lấy thì vẫn bấm "Khách đã tới lấy cây".',
    );
    const collected = facts({
      order: {
        status: 'COMPLETED',
        abandonedAt: hold,
        plantHoldUntil: hold,
        plantsCollectedAt: hold,
      },
    });
    expect(buildNextAction(collected, 'CUSTOMER', now)).toBeNull();
  });

  it.each(['COMPLETED', 'CANCELLED', 'EXPIRED', 'REJECTED'] as const)(
    '%s: đơn đóng → null',
    (status) => {
      const { c, p } = both(facts({ order: { status } }));
      expect(c).toBeNull();
      expect(p).toBeNull();
    },
  );
});
