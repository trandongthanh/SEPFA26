import type { ReportPeriodView } from '../care-reports/report-windows';
import { vnDayStart } from '../care-reports/report-windows';
import { overdueReason, type AddonStatus } from './addon-rules';
import { freeCancelUntil, noShowAutoCancelAt } from './cancel-rules';
import type { HandoverStatus } from './entities/handover.entity';
import type { ServiceOrder } from './entities/service-order.entity';
import { formatVnHourDay, rescheduleChooseBy } from './return-deadlines';

/**
 * Khối `nextAction` của GET /orders/:orderId — "Việc của bạn" (anh chốt 21/12): mỗi màn đơn chỉ hiện 1 dòng
 * ai đang phải làm gì, trước mấy giờ, quá hạn thì sao. Toán thuần (không DB, không ghi gì) — chỉ ĐỌC lại các hạn
 * đã có, không thêm luật mới. Chọn 1 việc ưu tiên nhất theo trạng thái đơn và vai người xem.
 * Ví dụ: đơn AWAITING_PAYMENT, hạn 15:00 21/12 → khách thấy
 *   { actor: 'YOU', code: 'PAY_ORDER', message: 'Thanh toán đơn trước 15:00 21/12.', dueAt, onTimeout: 'Quá hạn đơn tự huỷ.' }
 * vườn thấy { actor: 'OTHER_PARTY', code: 'WAIT_PAYMENT', message: 'Chờ khách thanh toán trước 15:00 21/12.', ... }.
 */
export type NextActionActor = 'YOU' | 'OTHER_PARTY' | 'ADMIN' | 'SYSTEM';

// Mọi mã FE có thể nhận (rẽ nhánh nút bấm nếu cần; câu hiển thị đã có sẵn ở `message`).
export const NEXT_ACTION_CODES = [
  'SUBMIT_ORDER',
  'RESPOND_ORDER',
  'WAIT_PROVIDER_RESPONSE',
  'SIGN_AGREEMENT',
  'WAIT_OTHER_SIGNATURE',
  'PAY_ORDER',
  'WAIT_PAYMENT',
  'PICKUP_PLANTS',
  'WAIT_PICKUP',
  'FINISH_HANDOVER',
  'WAIT_HANDOVER',
  'CONFIRM_HANDOVER',
  'WAIT_HANDOVER_CONFIRM',
  'PAY_SECURITY_DEPOSIT',
  'WAIT_SECURITY_DEPOSIT',
  'ADMIN_ABANDON_REVIEW',
  'CHOOSE_REDELIVERY',
  'WAIT_REDELIVERY_TIME',
  'WAIT_REDELIVERY',
  'RETURN_PLANTS',
  'WAIT_RETURN',
  'RESPOND_ADDON',
  'PAY_ADDON',
  'COMPLETE_ADDON',
  'WAIT_ADDON_PAYMENT',
  'SUBMIT_CARE_REPORT',
  'SUBMIT_FINAL_REPORT',
  'NEXT_CARE_REPORT',
  'IN_CARE',
  'FINISH_RETURN',
  'CONFIRM_RETURN',
  'WAIT_RETURN_CONFIRM',
  'NEGOTIATE_DISPUTE',
  'ADMIN_REVIEWING_DISPUTE',
  'COLLECT_PLANTS',
  'HOLD_PLANTS',
  'PROCESSING',
] as const;
export type NextActionCode = (typeof NEXT_ACTION_CODES)[number];

export interface NextAction {
  actor: NextActionActor;
  code: NextActionCode;
  message: string;
  dueAt: Date | null;
  onTimeout: string | null;
}

export type NextActionRole = 'CUSTOMER' | 'PROVIDER';

export interface NextActionFacts {
  order: Pick<
    ServiceOrder,
    | 'status'
    | 'providerRespondDueAt'
    | 'agreementDueAt'
    | 'paymentDueAt'
    | 'scheduledPickupAt'
    | 'careStartedAt'
    | 'careDueAt'
    | 'serviceEndAt'
    | 'returnDueAt'
    | 'customerAbsentCount'
    | 'absentReportedAt'
    | 'redeliveryAt'
    | 'abandonReviewAt'
    | 'abandonedAt'
    | 'plantHoldUntil'
    | 'plantsCollectedAt'
  >;
  // Vai đã ký hợp đồng (chữ ký ONLINE).
  signedRoles: readonly NextActionRole[];
  // Phiên NHẬN cây mới nhất; chưa có → null.
  inHandover: {
    status: HandoverStatus;
    customerConfirmDueAt: Date | null;
    // Khách không giao cây thì vườn có giữ phí lấy cây không (có ảnh khám gần nhà khách).
    keepsPickupFee: boolean;
  } | null;
  // Hạn nộp tiền bảo đảm của khoản mới nhất (khách không thấy số tiền, chỉ thấy hạn).
  securityDepositDueAt: Date | null;
  // Mốc vườn bấm được "Bắt đầu bàn giao cây" (giờ hẹn − 3 giờ, pickup-presence.ts).
  handoverOpenFrom: Date;
  // Phiên TRẢ cây mới nhất chưa huỷ; chưa có → null.
  outHandover: {
    status: HandoverStatus;
    customerConfirmDueAt: Date | null;
  } | null;
  dispute: {
    status: string;
    negotiationDueAt: Date | null;
    adminDueAt: Date | null;
  } | null;
  // Đề xuất add-on còn mở (PENDING / ACCEPTED / PAID).
  addons: ReadonlyArray<{
    title: string;
    status: AddonStatus;
    respondDueAt: Date;
    paymentDueAt: Date | null;
  }>;
  // Kỳ báo cáo (reportPeriodStates) — chỉ đơn có bản chụp gói; đơn cũ → null (không gợi ý nộp báo cáo).
  reportPeriods: readonly ReportPeriodView[] | null;
}

const at = (d: Date) => formatVnHourDay(d); // "HH:mm dd/MM"
const dayOf = (d: Date) => formatVnHourDay(d).slice(6); // "dd/MM"
const before = (d: Date | null) => (d ? ` trước ${at(d)}` : '');

function act(
  actor: NextActionActor,
  code: NextActionCode,
  message: string,
  dueAt: Date | null = null,
  onTimeout: string | null = null,
): NextAction {
  // Không có hạn (đơn cũ) thì bộ quét không làm gì → không nói "quá hạn thì…".
  return { actor, code, message, dueAt, onTimeout: dueAt ? onTimeout : null };
}

const isPast = (due: Date | null, now: Date) =>
  !!due && now.getTime() >= due.getTime();

// Hạn trả cây: chưa tới → "trước …"; đã qua (cùng mốc bộ quét ghi trễ, isReturnLate) → câu "đã quá hạn".
function returnAction(
  isCustomer: boolean,
  due: Date | null,
  now: Date,
  provider: { code: NextActionCode; message: string },
  customer: { code: NextActionCode; message: string },
): NextAction {
  if (due && isPast(due, now)) {
    return isCustomer
      ? act(
          'OTHER_PARTY',
          customer.code,
          `Nhà vườn đã quá hạn trả cây từ ${at(due)}, admin đã được báo.`,
          due,
        )
      : act(
          'YOU',
          provider.code,
          `Đã quá hạn trả cây từ ${at(due)} (đã ghi trả trễ) — giao cây cho khách ngay.`,
          due,
        );
  }
  return isCustomer
    ? act('OTHER_PARTY', customer.code, customer.message, due)
    : act(
        'YOU',
        provider.code,
        provider.message,
        due,
        'Quá hạn bị ghi trả trễ.',
      );
}

export function buildNextAction(
  facts: NextActionFacts,
  role: NextActionRole,
  now: Date,
): NextAction | null {
  const { order } = facts;
  const isCustomer = role === 'CUSTOMER';
  const other = isCustomer ? 'nhà vườn' : 'khách';

  switch (order.status) {
    case 'DRAFT':
      return isCustomer
        ? act('YOU', 'SUBMIT_ORDER', 'Hoàn tất và gửi đơn cho nhà vườn.')
        : null;

    case 'PENDING_PROVIDER': {
      const due = order.providerRespondDueAt;
      return isCustomer
        ? act(
            'OTHER_PARTY',
            'WAIT_PROVIDER_RESPONSE',
            `Chờ nhà vườn trả lời đơn${before(due)}.`,
            due,
            'Quá hạn đơn tự hết hạn, bạn có thể đặt vườn khác.',
          )
        : act(
            'YOU',
            'RESPOND_ORDER',
            `Nhận hoặc từ chối đơn${before(due)}.`,
            due,
            'Quá hạn đơn tự hết hạn.',
          );
    }

    case 'AGREEMENT_PENDING': {
      const due = order.agreementDueAt;
      const timeout = 'Quá hạn đơn tự huỷ.';
      return facts.signedRoles.includes(role)
        ? act(
            'OTHER_PARTY',
            'WAIT_OTHER_SIGNATURE',
            `Chờ ${other} ký hợp đồng${before(due)}.`,
            due,
            timeout,
          )
        : act(
            'YOU',
            'SIGN_AGREEMENT',
            `Ký hợp đồng${before(due)}.`,
            due,
            timeout,
          );
    }

    case 'AWAITING_PAYMENT': {
      const due = order.paymentDueAt;
      return isCustomer
        ? act(
            'YOU',
            'PAY_ORDER',
            `Thanh toán đơn${before(due)}.`,
            due,
            'Quá hạn đơn tự huỷ.',
          )
        : act(
            'OTHER_PARTY',
            'WAIT_PAYMENT',
            `Chờ khách thanh toán${before(due)}.`,
            due,
            'Quá hạn đơn tự huỷ.',
          );
    }

    case 'PAID': {
      const pickup = order.scheduledPickupAt;
      const cutoff = noShowAutoCancelAt(pickup);
      if (isCustomer) {
        const free = freeCancelUntil(pickup);
        const freeNote =
          now.getTime() < free.getTime()
            ? ` Bạn huỷ miễn phí được tới ${at(free)}.`
            : '';
        return act(
          'OTHER_PARTY',
          'WAIT_PICKUP',
          `Nhà vườn tới lấy cây lúc ${at(pickup)}.${freeNote}`,
          pickup,
          `Quá ${at(cutoff)} mà vườn chưa nhận cây, đơn tự huỷ và bạn được hoàn 100%.`,
        );
      }
      return act(
        'YOU',
        'PICKUP_PLANTS',
        `Tới nhà khách lấy cây lúc ${at(pickup)}.${
          now.getTime() < facts.handoverOpenFrom.getTime()
            ? ` Bắt đầu bàn giao được từ ${at(facts.handoverOpenFrom)}.`
            : ''
        }`,
        pickup,
        `Quá ${at(cutoff)} chưa chốt biên bản nhận cây, đơn tự huỷ.`,
      );
    }

    case 'HANDOVER_IN_PROGRESS': {
      const cutoff = noShowAutoCancelAt(order.scheduledPickupAt);
      return isCustomer
        ? act(
            'OTHER_PARTY',
            'WAIT_HANDOVER',
            'Nhà vườn đang khám cây, chờ biên bản nhận cây.',
            cutoff,
            'Quá hạn đơn tự huỷ và bạn được hoàn 100%.',
          )
        : act(
            'YOU',
            'FINISH_HANDOVER',
            `Khám cây và chốt biên bản nhận cây trước ${at(cutoff)}.`,
            cutoff,
            'Quá hạn đơn tự huỷ.',
          );
    }

    case 'HANDOVER_AWAITING_CONFIRM':
      return handoverConfirmAction(facts, isCustomer);

    case 'IN_CARE':
      return inCareAction(facts, isCustomer, now);

    case 'RETURN_IN_PROGRESS': {
      const due = order.returnDueAt;
      return returnAction(
        isCustomer,
        due,
        now,
        {
          code: 'FINISH_RETURN',
          message: `Giao cây và chốt biên bản trả cây${before(due)}.`,
        },
        {
          code: 'WAIT_RETURN',
          message: `Nhà vườn đang mang cây tới${before(due)}.`,
        },
      );
    }

    case 'RETURN_AWAITING_CONFIRM': {
      const due = facts.outHandover?.customerConfirmDueAt ?? null;
      return isCustomer
        ? act(
            'YOU',
            'CONFIRM_RETURN',
            `Kiểm tra cây rồi xác nhận đã nhận lại, hoặc mở tranh chấp${before(due)}.`,
            due,
            'Quá hạn hệ thống tự xác nhận, bạn không mở tranh chấp được nữa.',
          )
        : act(
            'OTHER_PARTY',
            'WAIT_RETURN_CONFIRM',
            `Chờ khách xác nhận nhận lại cây${before(due)}.`,
            due,
            'Quá hạn hệ thống tự xác nhận.',
          );
    }

    case 'DISPUTED': {
      const dispute = facts.dispute;
      if (dispute?.status === 'NEGOTIATING') {
        return act(
          'YOU',
          'NEGOTIATE_DISPUTE',
          `Thương lượng tranh chấp với ${other}${before(dispute.negotiationDueAt)}.`,
          dispute.negotiationDueAt,
          'Quá hạn tranh chấp chuyển cho admin phân xử.',
        );
      }
      if (dispute?.status === 'ADMIN_REVIEW') {
        const due = dispute.adminDueAt;
        return act(
          'ADMIN',
          'ADMIN_REVIEWING_DISPUTE',
          `Admin đang phân xử tranh chấp${due ? `, dự kiến có kết quả trước ${at(due)}` : ''}.`,
          due,
        );
      }
      return act('SYSTEM', 'PROCESSING', 'Hệ thống đang cập nhật đơn.');
    }

    case 'COMPLETED': {
      if (!order.abandonedAt || order.plantsCollectedAt) {
        return null;
      }
      const hold = order.plantHoldUntil;
      if (hold && isPast(hold, now)) {
        return isCustomer
          ? act(
              'YOU',
              'COLLECT_PLANTS',
              `Đã hết 14 ngày giữ cây (${at(hold)}) — liên hệ nhà vườn nếu còn muốn lấy cây.`,
              hold,
            )
          : act(
              'YOU',
              'HOLD_PLANTS',
              `Đã hết 14 ngày giữ cây (${at(hold)}); khách tới lấy thì vẫn bấm "Khách đã tới lấy cây".`,
              hold,
            );
      }
      return isCustomer
        ? act(
            'YOU',
            'COLLECT_PLANTS',
            `Tới nhà vườn lấy cây${before(hold)}.`,
            hold,
          )
        : act(
            'YOU',
            'HOLD_PLANTS',
            `Giữ cây chờ khách tới lấy${hold ? ` tới ${at(hold)}` : ''}; khách tới thì bấm "Khách đã tới lấy cây".`,
            hold,
          );
    }

    default:
      // REJECTED / EXPIRED / CANCELLED: đơn đã đóng.
      return null;
  }
}

function handoverConfirmAction(
  facts: NextActionFacts,
  isCustomer: boolean,
): NextAction {
  const handover = facts.inHandover;
  if (handover?.status === 'AWAITING_CUSTOMER') {
    const due = handover.customerConfirmDueAt;
    // Quá hạn = khách không giao cây: CONFIRM_TIMEOUT, chia theo OrderCancelService.declineRefund.
    return isCustomer
      ? act(
          'YOU',
          'CONFIRM_HANDOVER',
          `Xem biên bản nhận cây và trả lời${before(due)}.`,
          due,
          handover.keepsPickupFee
            ? 'Quá hạn coi như bạn không giao cây: đơn tự huỷ, bạn được hoàn tiền trừ phí lấy cây.'
            : 'Quá hạn coi như bạn không giao cây: đơn tự huỷ, bạn được hoàn 100%.',
        )
      : act(
          'OTHER_PARTY',
          'WAIT_HANDOVER_CONFIRM',
          `Chờ khách trả lời biên bản nhận cây${before(due)}.`,
          due,
          handover.keepsPickupFee
            ? 'Quá hạn đơn tự huỷ, bạn giữ phí lấy cây.'
            : 'Quá hạn đơn tự huỷ, khách được hoàn 100% vì không ảnh khám nào chụp gần nhà khách.',
        );
  }
  if (handover?.status === 'AWAITING_DEPOSIT') {
    const due = facts.securityDepositDueAt;
    return isCustomer
      ? act(
          'OTHER_PARTY',
          'WAIT_SECURITY_DEPOSIT',
          `Chờ nhà vườn nộp tiền bảo đảm${before(due)}.`,
          due,
          'Quá hạn đơn tự huỷ và bạn được hoàn 100%.',
        )
      : act(
          'YOU',
          'PAY_SECURITY_DEPOSIT',
          `Nộp tiền bảo đảm${before(due)}.`,
          due,
          'Quá hạn đơn tự huỷ, khách được hoàn 100%.',
        );
  }
  return act('SYSTEM', 'PROCESSING', 'Hệ thống đang cập nhật đơn.');
}

function inCareAction(
  facts: NextActionFacts,
  isCustomer: boolean,
  now: Date,
): NextAction {
  const { order } = facts;

  // 1. Chờ Admin xét "khách bỏ cây".
  if (order.abandonReviewAt && !order.abandonedAt) {
    return act(
      'ADMIN',
      'ADMIN_ABANDON_REVIEW',
      'Admin đang xem xét đơn vì chưa giao lại được cây cho khách.',
    );
  }

  // 2. Khách vắng 1 lần, chưa chọn giờ giao lại — hạn bấm chọn là báo vắng + 45 giờ (48 giờ − 3 giờ báo trước).
  if (
    order.customerAbsentCount === 1 &&
    !order.redeliveryAt &&
    order.absentReportedAt
  ) {
    const chooseBy = rescheduleChooseBy(order.absentReportedAt);
    if (now.getTime() > chooseBy.getTime()) {
      return act(
        'ADMIN',
        'ADMIN_ABANDON_REVIEW',
        'Đã hết giờ chọn giao lại cây, admin sẽ xem xét đơn.',
      );
    }
    return isCustomer
      ? act(
          'YOU',
          'CHOOSE_REDELIVERY',
          `Chọn giờ nhà vườn giao lại cây trước ${at(chooseBy)}.`,
          chooseBy,
          'Quá hạn đơn chuyển admin xét theo diện khách bỏ cây.',
        )
      : act(
          'OTHER_PARTY',
          'WAIT_REDELIVERY_TIME',
          `Chờ khách chọn giờ giao lại trước ${at(chooseBy)}.`,
          chooseBy,
        );
  }

  // 3. Đã chọn giờ giao lại.
  if (order.redeliveryAt) {
    const due = order.returnDueAt;
    if (!isCustomer) {
      const blocked = providerAddonBlock(facts.addons, now);
      if (blocked) {
        return blocked;
      }
    }
    return returnAction(
      isCustomer,
      due,
      now,
      {
        code: 'RETURN_PLANTS',
        message: `Giao lại cây cho khách lúc ${at(order.redeliveryAt)}${due ? `, chậm nhất ${at(due)}` : ''}.`,
      },
      {
        code: 'WAIT_REDELIVERY',
        message: `Nhà vườn giao lại cây lúc ${at(order.redeliveryAt)}.`,
      },
    );
  }

  // 4. Khách đã lấy sớm / chấm dứt do vườn vi phạm.
  if (order.serviceEndAt) {
    const due = order.returnDueAt;
    return returnAction(
      isCustomer,
      due,
      now,
      { code: 'RETURN_PLANTS', message: `Trả cây cho khách${before(due)}.` },
      {
        code: 'WAIT_RETURN',
        message: `Nhà vườn trả cây cho bạn${before(due)}.`,
      },
    );
  }

  // 5. Khách: add-on chờ trả lời / chờ trả tiền (còn hạn) — lấy hạn sớm nhất.
  if (isCustomer) {
    const addon = earliestAddonTask(facts.addons, now);
    if (addon) {
      return addon;
    }
  }

  const careDue = order.careDueAt;
  const periods = facts.reportPeriods ?? [];
  const open = periods.find((p) => p.state === 'OPEN');
  const reportDue =
    open && order.careStartedAt
      ? vnDayStart(order.careStartedAt, open.closeDay + 1)
      : null;
  const closeDayText =
    open && order.careStartedAt
      ? dayOf(vnDayStart(order.careStartedAt, open.closeDay))
      : '';

  // 6. Đã quá hạn chăm (đơn đi đúng lịch).
  if (careDue && now.getTime() >= careDue.getTime()) {
    if (isCustomer) {
      return act(
        'OTHER_PARTY',
        'WAIT_RETURN',
        `Đã hết hạn chăm từ ${at(careDue)}, chờ nhà vườn trả cây.`,
      );
    }
    if (open && reportDue) {
      return act(
        'YOU',
        'SUBMIT_FINAL_REPORT',
        `Đã hết hạn chăm: nộp báo cáo kỳ ${open.periodIndex} (hết ngày ${closeDayText}) rồi bắt đầu trả cây.`,
        reportDue,
        'Quá hạn kỳ này bị ghi bỏ lỡ.',
      );
    }
    const blocked = providerAddonBlock(facts.addons, now);
    if (blocked) {
      return blocked;
    }
    return act(
      'YOU',
      'RETURN_PLANTS',
      `Đã hết hạn chăm từ ${at(careDue)}, mang cây trả khách.`,
    );
  }

  // 7. Vườn: kỳ báo cáo đang mở chưa nộp.
  if (!isCustomer && open && reportDue) {
    return act(
      'YOU',
      'SUBMIT_CARE_REPORT',
      `Nộp báo cáo kỳ ${open.periodIndex}, hạn chót hết ngày ${closeDayText}.`,
      reportDue,
      'Quá hạn kỳ này bị ghi bỏ lỡ.',
    );
  }

  // 8. Còn lại: đang chăm bình thường.
  if (isCustomer) {
    return act(
      'OTHER_PARTY',
      'IN_CARE',
      careDue
        ? `Nhà vườn đang chăm cây tới ${at(careDue)}.`
        : 'Nhà vườn đang chăm cây.',
      careDue,
    );
  }
  const upcoming = periods.find((p) => p.state === 'UPCOMING');
  if (upcoming && order.careStartedAt) {
    return act(
      'SYSTEM',
      'NEXT_CARE_REPORT',
      `Kỳ báo cáo ${upcoming.periodIndex} mở từ ngày ${dayOf(vnDayStart(order.careStartedAt, upcoming.openDay))}.`,
    );
  }
  return act(
    'SYSTEM',
    'IN_CARE',
    careDue ? `Chăm cây tới ${at(careDue)}.` : 'Đang chăm cây.',
    careDue,
  );
}

/**
 * Vườn bắt đầu trả cây bị chặn bởi add-on (closeAddonsForReturn, addon-expiry.ts):
 * còn add-on PAID chưa báo xong → 409 ADDON_OPEN; còn add-on ACCEPTED trong hạn trả tiền → 409 ADDON_AWAITING_PAYMENT.
 */
function providerAddonBlock(
  addons: NextActionFacts['addons'],
  now: Date,
): NextAction | null {
  const paid = addons.find((addon) => addon.status === 'PAID');
  if (paid) {
    return act(
      'YOU',
      'COMPLETE_ADDON',
      `Báo xong (hoặc hoàn tiền) dịch vụ "${paid.title}" rồi mới trả cây được.`,
    );
  }
  const waiting = addons
    .filter(
      (addon) =>
        addon.status === 'ACCEPTED' &&
        addon.paymentDueAt &&
        !overdueReason(addon, now),
    )
    .sort((a, b) => a.paymentDueAt!.getTime() - b.paymentDueAt!.getTime())[0];
  if (waiting?.paymentDueAt) {
    return act(
      'OTHER_PARTY',
      'WAIT_ADDON_PAYMENT',
      `Chờ khách thanh toán dịch vụ "${waiting.title}" trước ${at(waiting.paymentDueAt)} rồi mới trả cây được.`,
      waiting.paymentDueAt,
      'Quá hạn dịch vụ tự huỷ, bạn trả cây được ngay.',
    );
  }
  return null;
}

function earliestAddonTask(
  addons: NextActionFacts['addons'],
  now: Date,
): NextAction | null {
  let best: NextAction | null = null;
  for (const addon of addons) {
    if (overdueReason(addon, now, 'IN_CARE') !== null) {
      continue;
    }
    let task: NextAction | null = null;
    if (addon.status === 'PENDING') {
      task = act(
        'YOU',
        'RESPOND_ADDON',
        `Trả lời đề xuất "${addon.title}" của nhà vườn trước ${at(addon.respondDueAt)}.`,
        addon.respondDueAt,
        'Quá hạn đề xuất tự hết hạn.',
      );
    } else if (addon.status === 'ACCEPTED' && addon.paymentDueAt) {
      task = act(
        'YOU',
        'PAY_ADDON',
        `Thanh toán dịch vụ "${addon.title}" trước ${at(addon.paymentDueAt)}.`,
        addon.paymentDueAt,
        'Quá hạn dịch vụ tự huỷ.',
      );
    }
    if (
      task?.dueAt &&
      (!best?.dueAt || task.dueAt.getTime() < best.dueAt.getTime())
    ) {
      best = task;
    }
  }
  return best;
}
