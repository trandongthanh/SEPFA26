'use client';

import React from 'react';
import { RollbackOutlined, WarningOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';

/**
 * Khối "Khách lấy cây về sớm" trên chi tiết đơn của vườn — từ `earlyReturn` BE trả
 * (orders/early-return-view.ts buildEarlyReturnView; null với đơn thường).
 * usedAmount = tiền công phần đã chăm (vườn được tính), refundAmount = phần chưa chăm hoàn cho khách.
 * Khách chấm dứt do vườn bỏ báo cáo kỳ (BE f7549c2): reason = PROVIDER_FAULT — usedAmount chỉ tính paidDays
 * (đã trừ missedDaysDeducted ngày bỏ báo cáo), phí lấy cây pickupFeeRefunded hoàn về khách.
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
    const box = 'bg-white border border-[#FDE2DF] rounded-xl px-3.5 py-3 flex flex-col gap-1';
    return (
      <section className="rounded-2xl border border-[#FECDCA] bg-[#FEF6F5] p-5 flex flex-col gap-4">
        <div className="flex gap-3 items-start">
          <span className="w-10 h-10 rounded-xl bg-[#FEE4E2] text-[#B42318] flex items-center justify-center text-lg shrink-0">
            <WarningOutlined />
          </span>
          <div className="flex flex-col gap-1">
            <h3 className="text-base font-extrabold text-[#B42318] m-0">Khách chấm dứt do vườn bỏ báo cáo kỳ</h3>
            <p className="text-[13px] text-[#4B4764] leading-relaxed m-0">
              Khách bấm lúc <b>{fmt(er.requestedAt)}</b> vì vườn bỏ báo cáo kỳ liền nhau từ 6 ngày trở lên.
              {stillReturning && dueAt && (
                <>
                  {' '}
                  Vườn cần chốt biên bản trả cây trước <b>{fmt(dueAt)}</b> (24 giờ).
                </>
              )}{' '}
              Đơn này tính 1 lần bỏ đơn của vườn.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <div className={box}>
            <span className="text-xs text-[#6E6A8A] whitespace-nowrap">Đã chăm</span>
            <span className="text-lg font-extrabold text-[#1E1B2E] whitespace-nowrap">
              {er.usedDays} / {er.durationDays} ngày
            </span>
          </div>
          <div className={box}>
            <span className="text-xs text-[#6E6A8A] whitespace-nowrap">Trừ ngày bỏ báo cáo</span>
            <span className="text-lg font-extrabold text-[#B42318] whitespace-nowrap">−{er.missedDaysDeducted ?? 0} ngày</span>
            <span className="text-[11px] text-[#6E6A8A] whitespace-nowrap">không trả công</span>
          </div>
          <div className={box}>
            <span className="text-xs text-[#6E6A8A] whitespace-nowrap">Tiền công vườn được tính</span>
            <span className="text-lg font-extrabold text-[#1E1B2E] whitespace-nowrap">{vnd(er.usedAmount)}</span>
            <span className="text-[11px] text-[#6E6A8A] whitespace-nowrap">{er.paidDays ?? 0} ngày được trả công</span>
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
          <p className="text-[13px] text-[#4B4764] leading-relaxed m-0">
            Khách bấm lúc <b>{fmt(er.requestedAt)}</b>.
            {stillReturning && dueAt && (
              <>
                {' '}
                Vườn cần chốt biên bản trả cây trước <b>{fmt(dueAt)}</b> (24 giờ).
              </>
            )}{' '}
            Báo cáo chăm sóc dừng ở kỳ đang chạy, không đề xuất thêm dịch vụ được nữa.
          </p>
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

      <p className="text-xs text-[#6E6A8A] leading-relaxed m-0">
        Số tiền vườn nhận thực tế (sau phí nền tảng, cộng phí lấy cây) hiện ở khối quyết toán khi đơn hoàn tất.
        Dịch vụ thêm khách đã trả mà vườn chưa làm: khách đã chọn giữ hoặc huỷ lúc bấm lấy sớm.
      </p>
    </section>
  );
}
