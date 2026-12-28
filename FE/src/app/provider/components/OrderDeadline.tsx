'use client';

import React, { useEffect, useState } from 'react';
import { ClockCircleOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';

/**
 * Hạn chót của đơn ở các bước chờ — luật lấy theo BE (orders/order-deadlines.service.ts):
 *   PENDING_PROVIDER  providerRespondDueAt → quá hạn: đơn Hết hạn (không tính vườn bỏ đơn);
 *   AGREEMENT_PENDING agreementDueAt       → quá hạn: hệ thống tự huỷ (SIGN_TIMEOUT);
 *   AWAITING_PAYMENT  paymentDueAt         → quá hạn: hệ thống tự huỷ (PAYMENT_TIMEOUT);
 *   PAID / HANDOVER_IN_PROGRESS  giờ hẹn + 24 giờ → quá hạn: tự huỷ PROVIDER_NO_SHOW, khách hoàn 100%, vườn +1 lần bỏ đơn.
 * Các mốc lấy thẳng từ đơn (danh sách và chi tiết đều có cột *_due_at). Riêng mốc "vườn không tới" BE
 * không trả sẵn → tính giờ hẹn + 24 giờ, khớp noShowAutoCancelAt (orders/cancel-rules.ts).
 */
const NO_SHOW_AUTO_CANCEL_MS = 24 * 60 * 60 * 1000;
const PICKUP_GRACE_MS = 30 * 60 * 1000; // ân hạn sau giờ hẹn (BE noShowFrom)
const URGENT_MS = 2 * 60 * 60 * 1000; // còn dưới 2 giờ → tô đỏ

export interface OrderDeadlineSource {
  status?: string;
  scheduledPickupAt?: string | null;
  providerRespondDueAt?: string | null;
  agreementDueAt?: string | null;
  paymentDueAt?: string | null;
  deadlines?: {
    providerRespondDueAt?: string | null;
    agreementDueAt?: string | null;
    paymentDueAt?: string | null;
    noShowFrom?: string | null;
    handoverOpenFrom?: string | null;
  } | null;
}

function remaining(ms: number) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return h ? `${d} ngày ${h} giờ` : `${d} ngày`;
  if (h > 0) return m ? `${h} giờ ${m} phút` : `${h} giờ`;
  return `${m} phút`;
}

const fmt = (iso: string | number) => dayjs(iso).format('HH:mm DD/MM');

interface Notice {
  urgent: boolean;
  title: React.ReactNode;
  points: React.ReactNode[];
}

/**
 * Lịch lấy cây (đơn PAID / HANDOVER_IN_PROGRESS) — tiêu đề + 1–2 ý ngắn, cùng mốc với màn khách
 * (MOBILE PickupScheduleNotice), luật theo BE orders/cancel-rules.ts:
 *   trước giờ hẹn            → giờ hẹn, được trễ 30 phút, hạn chót;
 *   giờ hẹn → +30 phút       → đang trong ân hạn; từ +30 phút khách huỷ được (hoàn 100%, vườn +1 lần bỏ đơn);
 *   +30 phút → +24 giờ       → hết ân hạn, khách huỷ được bất cứ lúc nào; hạn chót tự huỷ;
 *   sau +24 giờ              → bộ quét (1 phút/lần) đang huỷ.
 * Đơn đang bàn giao thì khách không huỷ được nữa → nhắc hạn chót hoàn tất. Từ giờ hẹn có thêm ý "khách vắng nhà".
 */
function pickupNotice(order: OrderDeadlineSource, now: number): Notice | null {
  if (!order.scheduledPickupAt) return null;
  const pickupAt = new Date(order.scheduledPickupAt).getTime();
  const graceUntil = order.deadlines?.noShowFrom
    ? new Date(order.deadlines.noShowFrom).getTime()
    : pickupAt + PICKUP_GRACE_MS;
  const autoCancelAt = pickupAt + NO_SHOW_AUTO_CANCEL_MS;
  const pickup = fmt(pickupAt);
  const grace = dayjs(graceUntil).format('HH:mm');
  const due = fmt(autoCancelAt);
  const left = (ms: number) => <b className="tabular-nums">(còn {remaining(ms - now)})</b>;

  if (now >= autoCancelAt) {
    return {
      urgent: true,
      title: <>Đã quá hạn nhận cây ({due}).</>,
      points: ['Hệ thống đang tự huỷ đơn.'],
    };
  }
  if (now < pickupAt) {
    return {
      urgent: pickupAt - now < URGENT_MS,
      title: (
        <>
          Lịch hẹn lấy cây: {pickup} {left(pickupAt)}
        </>
      ),
      points: [
        ...(order.deadlines?.handoverOpenFrom && now < new Date(order.deadlines.handoverOpenFrom).getTime()
          ? [<>Bắt đầu nhận cây được từ <b>{fmt(order.deadlines.handoverOpenFrom)}</b> (3 giờ trước giờ hẹn).</>]
          : []),
        <>Được trễ tối đa 30 phút (tới {grace}).</>,
        <>
          Hạn chót nhận cây <b>{due}</b>, quá hạn hệ thống tự huỷ (hoàn khách 100%, tính 1 lần bỏ đơn).
        </>,
      ],
    };
  }
  // Khách vắng nhà (BE handover/cancel CUSTOMER_ABSENT): cần phiên nhận cây IN_PROGRESS + đã qua giờ hẹn 30 phút
  // + 1–5 ảnh tại chỗ → vườn giữ phí lấy cây. Trong ân hạn chỉ báo trước mốc mở.
  const absentLater = (
    <>
      Tới nơi mà khách vắng nhà: từ <b>{grace}</b> được báo &quot;Khách vắng nhà&quot; (kèm ảnh tại chỗ), vườn giữ
      phí lấy cây.
    </>
  );

  if (order.status === 'HANDOVER_IN_PROGRESS') {
    return {
      urgent: true,
      title: <>Đã quá giờ hẹn ({pickup})</>,
      points: [
        <>
          Cần hoàn tất nhận cây trước <b>{due}</b> {left(autoCancelAt)}, quá hạn hệ thống tự huỷ, tính 1 lần bỏ đơn.
        </>,
        now < graceUntil ? (
          absentLater
        ) : (
          <>
            Khách vắng nhà: bấm <b>&quot;Không nhận được cây&quot;</b> → <b>&quot;Khách vắng nhà&quot;</b> (kèm ảnh
            tại chỗ), vườn giữ phí lấy cây.
          </>
        ),
      ],
    };
  }
  if (now < graceUntil) {
    return {
      urgent: true,
      title: (
        <>
          Đã quá giờ hẹn, còn {remaining(graceUntil - now)} ân hạn (tới {grace})
        </>
      ),
      points: [
        <>Từ {grace} khách huỷ được đơn: hoàn khách 100%, tính 1 lần bỏ đơn.</>,
        <>
          Hạn chót nhận cây <b>{due}</b> {left(autoCancelAt)}.
        </>,
        absentLater,
      ],
    };
  }
  return {
    urgent: true,
    title: <>Đã hết 30 phút ân hạn ({fmt(graceUntil)})</>,
    points: [
      'Khách có thể huỷ đơn bất cứ lúc nào: hoàn khách 100%, tính 1 lần bỏ đơn.',
      <>
        Hạn chót nhận cây <b>{due}</b> {left(autoCancelAt)}, quá hạn hệ thống tự huỷ.
      </>,
      <>
        Tới nơi mà khách vắng nhà: bấm <b>&quot;Bắt đầu bàn giao cây&quot;</b> → <b>&quot;Không nhận được cây&quot;</b>{' '}
        → <b>&quot;Khách vắng nhà&quot;</b> (kèm ảnh tại chỗ), vườn giữ phí lấy cây.
      </>,
    ],
  };
}

function describe(order: OrderDeadlineSource): { dueAt: string; text: (when: string) => string } | null {
  const pick = (key: 'providerRespondDueAt' | 'agreementDueAt' | 'paymentDueAt') =>
    order.deadlines?.[key] ?? order[key] ?? null;
  switch (order.status) {
    case 'PENDING_PROVIDER': {
      const dueAt = pick('providerRespondDueAt');
      return dueAt ? { dueAt, text: (w) => `Trả lời đơn trước ${w}. Quá hạn đơn tự hết hạn.` } : null;
    }
    case 'AGREEMENT_PENDING': {
      const dueAt = pick('agreementDueAt');
      return dueAt
        ? { dueAt, text: (w) => `Hai bên cần ký hợp đồng trước ${w}. Quá hạn hệ thống tự huỷ đơn.` }
        : null;
    }
    case 'AWAITING_PAYMENT': {
      const dueAt = pick('paymentDueAt');
      return dueAt
        ? { dueAt, text: (w) => `Khách cần thanh toán trước ${w}. Quá hạn hệ thống tự huỷ đơn.` }
        : null;
    }
    default:
      return null;
  }
}

/** Dòng nhắc hạn chót; không có hạn ở trạng thái hiện tại thì không hiện gì. */
export default function OrderDeadline({ order, className = '' }: { order: OrderDeadlineSource; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  let urgent: boolean;
  let body: React.ReactNode;
  if (order.status === 'PAID' || order.status === 'HANDOVER_IN_PROGRESS') {
    const notice = pickupNotice(order, now);
    if (!notice) return null;
    urgent = notice.urgent;
    body = (
      <>
        <b className="block text-[13px]">{notice.title}</b>
        <ul className="mt-1 list-disc pl-4 space-y-0.5">
          {notice.points.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      </>
    );
  } else {
    const info = describe(order);
    if (!info) return null;
    const left = new Date(info.dueAt).getTime() - now;
    urgent = left < URGENT_MS;
    body = (
      <>
        {info.text(fmt(info.dueAt))}{' '}
        <b className="tabular-nums">{left > 0 ? `Còn ${remaining(left)}.` : 'Đã quá hạn, đang chờ hệ thống xử lý.'}</b>
      </>
    );
  }

  return (
    <div
      className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed ${
        urgent ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]' : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
      } ${className}`}
    >
      <ClockCircleOutlined className="mt-0.5 shrink-0" />
      <div className="min-w-0">{body}</div>
    </div>
  );
}
