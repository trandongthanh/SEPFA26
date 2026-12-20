'use client';

import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';

/**
 * Khung "Hạn trả cây" trên chi tiết đơn của vườn — dựng từ khối `returnSchedule` BE trả
 * (orders/return-schedule-view.ts). null khi đơn chưa có hạn trả, chưa vắng lần nào và chưa từng trễ.
 * Hạn chốt biên bản trả = 24 giờ; BE nhắc vườn lúc còn 6 giờ; quá hạn → ghi trễ 1 lần (late_return_count).
 */

export interface ReturnScheduleView {
  returnDueAt: string | null;
  isLate: boolean;
  lateAt: string | null;
  absentCount: number;
  absentReportedAt: string | null;
  rescheduleDeadline: string | null;
  redeliveryAt: string | null;
  secondAbsenceWindow: { from: string; to: null } | null;
  awaitingAdmin: boolean;
}

interface OrderWithSchedule {
  status: string;
  returnSchedule?: ReturnScheduleView | null;
  // Cột thô của đơn — danh sách đơn có các cột này nhưng không có returnSchedule.
  customerAbsentCount?: number;
  redeliveryAt?: string | null;
  abandonReviewAt?: string | null;
  abandonedAt?: string | null;
  serviceEndAt?: string | null;
  careDueAt?: string | null;
  // Chỉ có ở chi tiết đơn (GET /orders/:id), danh sách đơn không có.
  careReportSchedule?: { finalReportRequired?: boolean } | null;
}

type AddonLockOrder = {
  status?: string;
  serviceEndAt?: string | null;
  // Khác null = khách lấy về vì vườn có lỗi (bỏ báo cáo / phản ánh — BE 0d061a8).
  faultExitAt?: string | null;
  customerAbsentCount?: number;
  careDueAt?: string | null;
  durationDaysSnapshot?: number | null;
  servicePackage?: { name?: string; durationDays?: number | null } | null;
};

/** Khách có 48 giờ để duyệt đề xuất (BE ADDON_RESPOND_HOURS) — còn ít hơn thế thì đề xuất xong cũng hết gói. */
const ADDON_RESPOND_MS = 48 * 3600_000;

/**
 * Lý do vườn không đề xuất add-on mới được, hoặc null.
 * - BE chặn (addon-rules.ts, 409 ADDON_BLOCKED_RETURNING): khách đã bấm lấy cây về sớm, vườn đã báo khách vắng.
 * - FE chặn thêm (BE CHƯA chặn): thời gian chăm còn lại dưới 48 giờ — khách duyệt xong thì gói đã hết, kéo dài đơn.
 *   Lúc khám cây (chưa vào chăm): gói ≤ 2 ngày thì cũng không đủ 48 giờ.
 */
export function addonBlockedReason(order: AddonLockOrder | null | undefined): string | null {
  if (!order) return null;
  if (order.serviceEndAt)
    return order.faultExitAt
      ? 'Khách đã lấy cây về vì vườn có lỗi, không đề xuất thêm dịch vụ được nữa.'
      : 'Khách đã bấm lấy cây về sớm, không đề xuất thêm dịch vụ được nữa.';
  if ((order.customerAbsentCount ?? 0) > 0) return 'Vườn đã báo khách vắng, không đề xuất thêm dịch vụ được nữa.';
  if (order.status === 'IN_CARE' && order.careDueAt && new Date(order.careDueAt).getTime() - Date.now() < ADDON_RESPOND_MS) {
    return 'Gói còn dưới 2 ngày, không đề xuất thêm được.';
  }
  const days = order.durationDaysSnapshot ?? order.servicePackage?.durationDays ?? null;
  if (order.status === 'HANDOVER_IN_PROGRESS' && days != null && days * 24 * 3600_000 <= ADDON_RESPOND_MS) {
    return 'Gói chỉ 2 ngày, không đề xuất thêm được.';
  }
  return null;
}

export function isAddonBlockedByReturn(order: AddonLockOrder | null | undefined) {
  return addonBlockedReason(order) !== null;
}

const RETURN_WINDOW_MS = 24 * 3600_000;
const REMIND_BEFORE_MS = 6 * 3600_000;
const ACTIVE_STATUSES = ['IN_CARE', 'RETURN_IN_PROGRESS'];

const fmt = (iso: string | null | undefined) => (iso ? dayjs(iso).format('DD/MM HH:mm') : '—');

function duration(ms: number) {
  const totalMin = Math.max(0, Math.ceil(Math.abs(ms) / 60000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d} ngày ${h} giờ`;
  if (h > 0) return `${h} giờ ${m} phút`;
  return `${m} phút`;
}

/**
 * Vì sao chưa được bấm "Bắt đầu trả cây" (khớp 409 của BE return/start) — null = bấm được.
 * AWAITING_ADMIN_REVIEW: đang chờ Admin xét bỏ cây. AWAITING_REDELIVERY_TIME: vắng 1 lần, khách chưa chọn giờ.
 * CARE_NOT_DUE: đơn thường (khách không lấy sớm, chưa có giờ giao lại) mà chưa tới hạn chăm careDueAt.
 */
export function returnStartBlockedReason(order: OrderWithSchedule | null | undefined): string | null {
  if (!order || order.status !== 'IN_CARE') return null;
  const returnScheduled = !!order.serviceEndAt || !!order.redeliveryAt;
  if (!returnScheduled && (!order.careDueAt || Date.now() < new Date(order.careDueAt).getTime())) {
    return order.careDueAt
      ? `Chưa tới hạn trả cây (${dayjs(order.careDueAt).format('DD/MM/YYYY HH:mm')}).`
      : 'Chưa tới hạn trả cây.';
  }
  const rs = order.returnSchedule;
  const awaitingAdmin = rs ? rs.awaitingAdmin : !!order.abandonReviewAt && !order.abandonedAt;
  const absentCount = rs ? rs.absentCount : order.customerAbsentCount ?? 0;
  const redeliveryAt = rs ? rs.redeliveryAt : order.redeliveryAt ?? null;
  if (awaitingAdmin) return 'Chờ Admin xét khách bỏ cây.';
  // Gói chi tiết: hết hạn chăm mà kỳ cuối còn mở, chưa nộp → BE 409 FINAL_REPORT_REQUIRED.
  if (order.careReportSchedule?.finalReportRequired) return 'Cần nộp báo cáo kỳ cuối trước khi trả cây.';
  if (absentCount === 1 && !redeliveryAt) return 'Mở lại khi khách chọn giờ giao lại.';
  return null;
}

type Tone = 'normal' | 'warn' | 'danger';

const TONE: Record<Tone, { border: string; tag: string; head: string; bar: string }> = {
  normal: { border: 'border-[#ECE7FA]', tag: 'bg-[#EEE8FD] text-[#4E1BA8]', head: 'text-[#1E1B2E]', bar: 'bg-[#6027D2]' },
  warn: { border: 'border-[#FDE68A]', tag: 'bg-[#FEF0C7] text-[#93370D]', head: 'text-[#B45309]', bar: 'bg-[#D97706]' },
  danger: { border: 'border-[#FECDCA]', tag: 'bg-[#FEE4E2] text-[#B42318]', head: 'text-[#B42318]', bar: 'bg-[#B42318]' },
};

export default function ReturnSchedulePanel({ order }: { order: OrderWithSchedule | null | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const rs = order?.returnSchedule;
  if (!rs || !order || !ACTIVE_STATUSES.includes(order.status)) return null;

  let tone: Tone = 'normal';
  let tag = '';
  let head = '';
  let sub = '';
  let barPct: number | null = null;

  if (rs.awaitingAdmin) {
    tone = 'danger';
    tag = `Khách vắng ${rs.absentCount}/2`;
    head = 'Đang chờ Admin xét';
    sub =
      rs.absentCount >= 2
        ? 'Khách vắng 2 lần. Vườn tiếp tục giữ cây, chưa cần làm gì thêm cho tới khi Admin chốt.'
        : 'Khách vắng 1 lần và quá 48 giờ không chọn giờ giao lại. Vườn tiếp tục giữ cây, chưa cần làm gì thêm.';
  } else if (rs.absentCount === 1 && !rs.redeliveryAt) {
    tone = 'warn';
    tag = 'Khách vắng 1/2';
    head = 'Chờ khách chọn giờ giao lại';
    sub = `Báo vắng lúc ${fmt(rs.absentReportedAt)}. Khách có đến ${fmt(rs.rescheduleDeadline)} để chọn giờ. Đồng hồ hạn trả tạm dừng.`;
  } else if (rs.absentCount === 1 && rs.redeliveryAt) {
    // BE đặt returnDueAt = giờ giao lại + 30 phút; quá mốc đó mà chưa chốt biên bản là trễ.
    const overdue = !!rs.returnDueAt && now > new Date(rs.returnDueAt).getTime();
    tone = overdue ? 'danger' : 'warn';
    tag = overdue ? 'Trả trễ' : 'Khách vắng 1/2';
    head = overdue ? `Quá hạn giao lại ${duration(new Date(rs.returnDueAt!).getTime() - now)}` : `Giao lại lúc ${fmt(rs.redeliveryAt)}`;
    sub = overdue
      ? `Khách hẹn giao lại lúc ${fmt(rs.redeliveryAt)}, hạn chốt biên bản là ${fmt(rs.returnDueAt)}. Hãy trả cây sớm nhất có thể; nếu khách vẫn vắng thì báo vắng lần 2.`
      : `Đến đúng giờ hẹn (hạn chốt biên bản ${fmt(rs.returnDueAt ?? rs.redeliveryAt)}). Nếu khách vẫn vắng, báo vắng lần 2 được từ ${fmt(rs.secondAbsenceWindow?.from ?? rs.redeliveryAt)} trở đi.`;
  } else if (rs.returnDueAt) {
    const left = new Date(rs.returnDueAt).getTime() - now;
    if (left <= 0 || rs.isLate) {
      tone = 'danger';
      tag = 'Trả trễ';
      head = left <= 0 ? `Quá hạn ${duration(left)}` : `Còn ${duration(left)}`;
      sub = `Hạn là ${fmt(rs.returnDueAt)}. Đơn đã được ghi trễ vào hồ sơ vườn – hãy trả cây sớm nhất có thể.`;
      barPct = 100;
    } else if (left <= REMIND_BEFORE_MS) {
      tone = 'warn';
      tag = 'Sắp hết hạn';
      head = `Còn ${duration(left)}`;
      sub = `Chốt biên bản trả trước ${fmt(rs.returnDueAt)}. Quá hạn sẽ bị ghi “trả trễ” vào hồ sơ vườn.`;
      barPct = Math.max(4, Math.round((left / RETURN_WINDOW_MS) * 100));
    } else {
      tag = 'Còn hạn';
      head = `Còn ${duration(left)}`;
      sub = `Chốt biên bản trả trước ${fmt(rs.returnDueAt)}. Quá hạn sẽ bị ghi “trả trễ” vào hồ sơ vườn.`;
      barPct = Math.min(100, Math.round((left / RETURN_WINDOW_MS) * 100));
    }
  } else if (rs.isLate) {
    tone = 'danger';
    tag = 'Trả trễ';
    head = 'Đơn đã bị ghi trả trễ';
    sub = `Quá hạn trả từ ${fmt(rs.lateAt)}. Hãy hoàn tất trả cây sớm nhất có thể.`;
  } else {
    return null;
  }

  const t = TONE[tone];
  return (
    <section className={`bg-white rounded-2xl border ${t.border} p-5 flex flex-col gap-3`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="text-sm font-bold text-[#1E1B2E] m-0">Hạn trả cây</h3>
        <span className={`text-xs font-bold rounded-full px-2.5 py-0.5 ${t.tag}`}>{tag}</span>
      </div>
      <div className="flex flex-col gap-1">
        <span className={`text-xl font-extrabold ${t.head}`}>{head}</span>
        <span className="text-[13px] text-[#4B4764] leading-relaxed">{sub}</span>
      </div>
      {barPct !== null && (
        <div className="h-2 rounded-full bg-[#F1EDFA] overflow-hidden" aria-hidden="true">
          <div className={`h-2 rounded-full ${t.bar}`} style={{ width: `${barPct}%` }} />
        </div>
      )}
    </section>
  );
}
