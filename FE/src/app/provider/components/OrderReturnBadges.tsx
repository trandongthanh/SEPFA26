'use client';

import React from 'react';
import dayjs from 'dayjs';

/**
 * Nhãn + dòng nhắc chặng trả cây trên thẻ đơn ở DANH SÁCH đơn của vườn. Danh sách không có các khối
 * returnSchedule / earlyReturn / abandonment như chi tiết đơn, nên đọc thẳng cột của đơn (BE trả đủ cột).
 * Luật khớp BE: return-schedule-view.ts (hạn trả, chờ Admin) và return-deadlines.ts (48 giờ chọn giờ giao lại).
 */

export interface OrderReturnFields {
  status: string;
  serviceEndAt?: string | null;
  // Khách chấm dứt do vườn bỏ báo cáo kỳ (BE f7549c2): tổng ngày bị trừ; null = lấy sớm thường / đơn thường.
  faultMissedDays?: number | null;
  returnDueAt?: string | null;
  returnLateAt?: string | null;
  customerAbsentCount?: number;
  absentReportedAt?: string | null;
  redeliveryAt?: string | null;
  abandonReviewAt?: string | null;
  abandonedAt?: string | null;
  plantHoldUntil?: string | null;
  plantsCollectedAt?: string | null;
}

const RESCHEDULE_WINDOW_MS = 48 * 3600_000;
const RETURN_ACTIVE = ['IN_CARE', 'RETURN_IN_PROGRESS'];
const LATE_VISIBLE = ['IN_CARE', 'RETURN_IN_PROGRESS', 'RETURN_AWAITING_CONFIRM'];

const fmt = (iso: string | null | undefined) => (iso ? dayjs(iso).format('DD/MM HH:mm') : '—');
const fmtDate = (iso: string | null | undefined) => (iso ? dayjs(iso).format('DD/MM') : '—');

function left(ms: number) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} giờ ${m} phút` : `${m} phút`;
}

const TAG_TONE = {
  purple: 'bg-[#F1EBFF] text-[#5B21B6]',
  amber: 'bg-[#FEF0C7] text-[#93370D]',
  red: 'bg-[#FEE4E2] text-[#B42318]',
};

function Pill({ tone, children }: { tone: keyof typeof TAG_TONE; children: React.ReactNode }) {
  return <span className={`text-xs font-bold rounded-md px-2 py-0.5 whitespace-nowrap ${TAG_TONE[tone]}`}>{children}</span>;
}

/** Nhãn nhỏ cạnh nhãn trạng thái. */
export function OrderReturnTags({ order }: { order: OrderReturnFields }) {
  const abandoned = !!order.abandonedAt;
  const absent = order.customerAbsentCount ?? 0;
  const late = !!order.returnLateAt && LATE_VISIBLE.includes(order.status);
  return (
    <>
      {order.serviceEndAt && !abandoned && order.faultMissedDays == null && <Pill tone="purple">Khách lấy cây về sớm</Pill>}
      {order.serviceEndAt && !abandoned && order.faultMissedDays != null && <Pill tone="red">Khách chấm dứt do vi phạm</Pill>}
      {absent > 0 && !abandoned && <Pill tone={absent >= 2 ? 'red' : 'amber'}>Khách vắng {absent}/2</Pill>}
      {late && <Pill tone="red">Trả trễ</Pill>}
      {abandoned && <Pill tone="red">Khách bỏ cây</Pill>}
    </>
  );
}

type HintTone = 'info' | 'warn' | 'danger' | 'ok';
const HINT_TONE: Record<HintTone, string> = {
  info: 'bg-[#FAF8FF] text-[#4E1BA8]',
  warn: 'bg-[#FFFBEB] text-[#78350F]',
  danger: 'bg-[#FEF3F2] text-[#7A271A]',
  ok: 'bg-[#ECFDF5] text-[#065F46]',
};

function hintOf(order: OrderReturnFields, now: number): { tone: HintTone; text: string } | null {
  // Đơn Admin đã chốt bỏ cây (COMPLETED): vườn giữ cây 14 ngày.
  if (order.abandonedAt) {
    if (order.plantsCollectedAt) return { tone: 'ok', text: `Khách đã lấy cây lúc ${fmt(order.plantsCollectedAt)}` };
    const expired = !!order.plantHoldUntil && now > new Date(order.plantHoldUntil).getTime();
    return {
      tone: 'danger',
      text: expired
        ? `Đã quá hạn giữ cây (${fmtDate(order.plantHoldUntil)}) · khách chưa đến lấy`
        : `Giữ cây cho khách đến ${fmtDate(order.plantHoldUntil)} · khách chưa đến lấy`,
    };
  }
  if (!RETURN_ACTIVE.includes(order.status)) {
    return order.returnLateAt && LATE_VISIBLE.includes(order.status)
      ? { tone: 'danger', text: `Đã bị ghi trả trễ từ ${fmt(order.returnLateAt)}` }
      : null;
  }
  const absent = order.customerAbsentCount ?? 0;
  if (order.status === 'IN_CARE' && order.abandonReviewAt) {
    return { tone: 'danger', text: 'Đang chờ Admin xét khách bỏ cây · vườn tiếp tục giữ cây' };
  }
  if (order.status === 'IN_CARE' && absent === 1 && !order.redeliveryAt) {
    const until = order.absentReportedAt
      ? fmt(new Date(new Date(order.absentReportedAt).getTime() + RESCHEDULE_WINDOW_MS).toISOString())
      : null;
    return { tone: 'warn', text: `Chờ khách chọn giờ giao lại${until ? ` (đến ${until})` : ''}` };
  }
  // Khách đã chọn giờ giao lại: BE đặt returnDueAt = giờ chọn + 30 phút — quá mốc đó là trễ.
  if (absent === 1 && order.redeliveryAt) {
    if (order.returnDueAt && now > new Date(order.returnDueAt).getTime()) {
      return { tone: 'danger', text: `Quá hạn giao lại từ ${fmt(order.returnDueAt)} – hãy trả cây sớm` };
    }
    return { tone: 'warn', text: `Giao lại lúc ${fmt(order.redeliveryAt)} theo giờ khách chọn` };
  }
  if (order.returnDueAt) {
    const ms = new Date(order.returnDueAt).getTime() - now;
    if (ms <= 0 || order.returnLateAt) {
      return { tone: 'danger', text: `Quá hạn trả từ ${fmt(order.returnDueAt)} – hãy chốt biên bản sớm` };
    }
    return { tone: order.serviceEndAt ? 'info' : 'warn', text: `Trả cây trước ${fmt(order.returnDueAt)} · còn ${left(ms)}` };
  }
  return null;
}

/** Một dòng nhắc ngắn dưới các ô thông tin của thẻ đơn; không có gì cần nhắc → không hiện. */
export function OrderReturnHint({ order }: { order: OrderReturnFields }) {
  const hint = hintOf(order, Date.now());
  if (!hint) return null;
  return <div className={`mt-2.5 text-xs font-semibold rounded-xl px-3 py-2 ${HINT_TONE[hint.tone]}`}>{hint.text}</div>;
}
