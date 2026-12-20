'use client';

import React from 'react';
import { RollbackOutlined, WarningOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';

/**
 * Khối "Khách lấy cây về sớm" trên chi tiết đơn của vườn — từ `earlyReturn` BE trả
 * (orders/early-return-view.ts buildEarlyReturnView; null với đơn thường).
 * usedAmount = tiền công phần đã chăm (vườn được tính), refundAmount = phần chưa chăm hoàn cho khách.
 * Khách lấy về vì vườn có lỗi: reason = PROVIDER_FAULT, reasons = lý do cửa mở (BE 0d061a8) — MISSED_REPORTS (bỏ báo
 * cáo kỳ liền nhau ≥ 6 ngày) và / hoặc CARE_FEEDBACK_FAULT (phản ánh báo cáo kỳ là lỗi vườn). usedAmount tính theo
 * lịch ô cây × ngày (đã gạch ngày bỏ báo cáo + ngày của cây bị phản ánh lỗi), phí lấy cây pickupFeeRefunded hoàn khách.
 */

export interface EarlyReturnView {
  requestedAt: string;
  usedDays: number;
  durationDays: number;
  usedAmount: string;
  refundAmount: string;
  feeRefund: string;
  customerReceives: string;
  reason?: 'CUSTOMER_EARLY' | 'PROVIDER_FAULT' | string;
  reasons?: ('MISSED_REPORTS' | 'CARE_FEEDBACK_FAULT')[];
  missedDaysDeducted?: number;
  paidDays?: number;
  pickupFeeRefunded?: string;
}

interface OrderWithEarlyReturn {
  status: string;
  finalTotal?: string | null;
  provisionalTotal?: string | null;
  earlyReturn?: EarlyReturnView | null;
  returnSchedule?: { returnDueAt: string | null } | null;
}

const vnd = (v: string | number | null | undefined) => `${Number(v || 0).toLocaleString('vi-VN')} VNĐ`;
const fmt = (iso: string) => dayjs(iso).format('DD/MM HH:mm');

export default function EarlyReturnInfo({ order }: { order: OrderWithEarlyReturn | null | undefined }) {
  const er = order?.earlyReturn;
  if (!er) return null;

  const total = order?.finalTotal ?? order?.provisionalTotal;
  const dueAt = order?.returnSchedule?.returnDueAt ?? null;
  const stillReturning = order?.status === 'IN_CARE' || order?.status === 'RETURN_IN_PROGRESS';

  if (er.reason === 'PROVIDER_FAULT') {
    const reasons = er.reasons ?? [];
    const missed = reasons.includes('MISSED_REPORTS') || (reasons.length === 0 && (er.missedDaysDeducted ?? 0) > 0);
    const feedback = reasons.includes('CARE_FEEDBACK_FAULT');
    const why = [missed && 'Vườn bỏ báo cáo kỳ liền nhau từ 6 ngày', feedback && 'Phản ánh báo cáo kỳ của khách là lỗi vườn'].filter(
      (x): x is string => !!x
    );
    const box = 'bg-white border border-[#FDE2DF] rounded-xl px-3.5 py-3 flex flex-col gap-1';
    return (
      <section className="rounded-2xl border border-[#FECDCA] bg-[#FEF6F5] p-5 flex flex-col gap-4">
        <div className="flex gap-3 items-start">
          <span className="w-10 h-10 rounded-xl bg-[#FEE4E2] text-[#B42318] flex items-center justify-center text-lg shrink-0">
            <WarningOutlined />
          </span>
          <div className="flex flex-col gap-1">
            <h3 className="text-base font-extrabold text-[#B42318] m-0">Khách lấy về vì vườn có lỗi</h3>
            {/* Mỗi ý một dòng, không dồn thành đoạn. */}
            <ul className="text-[13px] text-[#4B4764] leading-relaxed m-0 pl-4 list-disc">
              {why.map((w) => (
                <li key={w}>{w}</li>
              ))}
              <li>
                Khách bấm lúc <b>{fmt(er.requestedAt)}</b>
              </li>
              {stillReturning && dueAt && (
                <li>
                  Chốt biên bản trả cây trước <b>{fmt(dueAt)}</b>
                </li>
              )}
              <li>Tính 1 lần bỏ đơn của vườn</li>
            </ul>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <div className={box}>
            <span className="text-xs text-[#6E6A8A] whitespace-nowrap">Đã chăm</span>
            <span className="text-lg font-extrabold text-[#1E1B2E] whitespace-nowrap">
              {er.usedDays} / {er.durationDays} ngày
            </span>
          </div>
          {(er.missedDaysDeducted ?? 0) > 0 && (
            <div className={box}>
              <span className="text-xs text-[#6E6A8A] whitespace-nowrap">Trừ ngày bỏ báo cáo</span>
              <span className="text-lg font-extrabold text-[#B42318] whitespace-nowrap">−{er.missedDaysDeducted} ngày</span>
              <span className="text-[11px] text-[#6E6A8A] whitespace-nowrap">không trả công, mọi cây</span>
            </div>
          )}
          <div className={box}>
            <span className="text-xs text-[#6E6A8A] whitespace-nowrap">Tiền công vườn được tính</span>
            <span className="text-lg font-extrabold text-[#1E1B2E] whitespace-nowrap">{vnd(er.usedAmount)}</span>
            {!feedback && <span className="text-[11px] text-[#6E6A8A] whitespace-nowrap">{er.paidDays ?? 0} ngày được trả công</span>}
          </div>
          <div className={box}>
            <span className="text-xs text-[#6E6A8A] whitespace-nowrap">Phí lấy cây hoàn khách</span>
            <span className="text-lg font-extrabold text-[#1E1B2E] whitespace-nowrap">{vnd(er.pickupFeeRefunded)}</span>
            <span className="text-[11px] text-[#6E6A8A] whitespace-nowrap">vườn không nhận khoản này</span>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-[#DDD6FE] bg-[#FAF8FF] p-5 flex flex-col gap-4">
      <div className="flex gap-3 items-start">
        <span className="w-10 h-10 rounded-xl bg-[#EEE8FD] text-[#6027D2] flex items-center justify-center text-lg shrink-0">
          <RollbackOutlined />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-base font-extrabold text-[#4E1BA8] m-0">Khách lấy cây về sớm</h3>
          <ul className="text-[13px] text-[#4B4764] leading-relaxed m-0 pl-4 list-disc">
            <li>
              Khách bấm lúc <b>{fmt(er.requestedAt)}</b>
            </li>
            {stillReturning && dueAt && (
              <li>
                Chốt biên bản trả cây trước <b>{fmt(dueAt)}</b>
              </li>
            )}
            <li>Báo cáo dừng ở kỳ đang chạy, không đề xuất thêm dịch vụ được nữa</li>
          </ul>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white border border-[#ECE7FA] rounded-xl px-3.5 py-3 flex flex-col gap-1">
          <span className="text-xs text-[#6E6A8A]">Đã chăm</span>
          <span className="text-lg font-extrabold text-[#1E1B2E]">
            {er.usedDays} / {er.durationDays} ngày
          </span>
        </div>
        <div className="bg-white border border-[#ECE7FA] rounded-xl px-3.5 py-3 flex flex-col gap-1">
          <span className="text-xs text-[#6E6A8A]">Tiền công vườn được tính</span>
          <span className="text-lg font-extrabold text-[#4E1BA8]">{vnd(er.usedAmount)}</span>
          {total && <span className="text-[11px] text-[#6E6A8A]">phần đã chăm, trên tổng {vnd(total)}</span>}
        </div>
        <div className="bg-white border border-[#ECE7FA] rounded-xl px-3.5 py-3 flex flex-col gap-1">
          <span className="text-xs text-[#6E6A8A]">Hoàn cho khách</span>
          <span className="text-lg font-extrabold text-[#1E1B2E]">{vnd(er.refundAmount)}</span>
          <span className="text-[11px] text-[#6E6A8A]">phần chưa chăm, hệ thống tự hoàn</span>
        </div>
      </div>

      <p className="text-xs text-[#6E6A8A] m-0">Số tiền vườn nhận thực tế hiện ở khối quyết toán khi đơn hoàn tất.</p>
    </section>
  );
}
