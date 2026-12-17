'use client';

import React from 'react';
import { WalletOutlined } from '@ant-design/icons';

/**
 * Khung "Nhà vườn dự kiến nhận" đặt ngay trên nút "Hoàn tất & Gửi khách xác nhận" (hộp bàn giao trả cây).
 * Trước khi đơn COMPLETED, BE chưa trả số vườn nhận (settlement của vườn chỉ có khi đơn đã chia tiền),
 * nên FE tính lại theo đúng công thức BE (payments/settlement.ts + customer-settlement.ts):
 *   tiền công = giá chốt lúc nhận cây (finalTotal) — đơn khách lấy cây sớm thì chỉ phần đã chăm (earlyReturn.usedAmount)
 *             + từng dịch vụ thêm khách đã trả (PAID / DONE; REFUNDED không tính)
 *   phí 12% tính và làm tròn HALF_UP riêng từng dòng (gói, mỗi add-on) như BE
 *   + phí lấy cây (không trừ phí) — khách chấm dứt do vườn vi phạm (earlyReturn.reason PROVIDER_FAULT) thì phí lấy
 *     cây hoàn về khách, vườn không nhận (BE f7549c2); usedAmount khi đó chỉ tính paidDays (đã trừ ngày bỏ báo cáo)
 *   tiền bảo đảm vườn đã nộp được trả lại bằng lệnh chi riêng khi đơn kết thúc không tranh chấp.
 * Đây là số dự kiến: khách còn 48 giờ khiếu nại, có tranh chấp thì tính lại theo kết quả.
 */

const PROVIDER_FEE_PERCENT = 12;
// amount × 12% làm tròn HALF_UP về đồng nguyên — giống halfUpPercent của BE.
const providerFeeOf = (amount: number) => Math.floor((amount * PROVIDER_FEE_PERCENT * 2 + 100) / 200);
const vnd = (v: number) => `${v.toLocaleString('vi-VN')}đ`;
const toNum = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

interface PreviewOrder {
  finalTotal?: string | number | null;
  provisionalTotal?: string | number | null;
  pickupFeeSnapshot?: string | number | null;
  earlyReturn?: {
    usedAmount?: string | number | null;
    reason?: string | null;
    usedDays?: number | null;
    paidDays?: number | null;
  } | null;
  securityDeposit?: { status?: string | null; amount?: string | number | null } | null;
}

interface PreviewAddon {
  status: string;
  price: string | number;
}

export function computeReturnPayout(order: PreviewOrder, addons: PreviewAddon[]) {
  const packageAmount = order.earlyReturn
    ? toNum(order.earlyReturn.usedAmount)
    : toNum(order.finalTotal ?? order.provisionalTotal);
  const paidAddons = addons.filter((a) => a.status === 'PAID' || a.status === 'DONE');
  const addonAmount = paidAddons.reduce((sum, a) => sum + toNum(a.price), 0);
  const fee =
    providerFeeOf(packageAmount) + paidAddons.reduce((sum, a) => sum + providerFeeOf(toNum(a.price)), 0);
  const isFault = order.earlyReturn?.reason === 'PROVIDER_FAULT';
  const pickupFee = isFault ? 0 : toNum(order.pickupFeeSnapshot);
  const servicePayout = packageAmount + addonAmount - fee + pickupFee;
  const deposit = order.securityDeposit?.status === 'PAID' ? toNum(order.securityDeposit.amount) : 0;
  return {
    packageAmount,
    addonCount: paidAddons.length,
    addonAmount,
    fee,
    pickupFee,
    servicePayout,
    deposit,
    total: servicePayout + deposit,
    isEarlyReturn: Boolean(order.earlyReturn),
    isFault,
    paidDays: toNum(order.earlyReturn?.paidDays),
    usedDays: toNum(order.earlyReturn?.usedDays),
  };
}

export default function ReturnPayoutPreview({ order, addons }: { order: PreviewOrder; addons: PreviewAddon[] }) {
  const p = computeReturnPayout(order, addons);

  const Row = ({ label, value, tone }: { label: string; value: string; tone?: 'minus' }) => (
    <div className="flex items-center justify-between gap-3 text-[12.5px]">
      <span className="text-[#475467]">{label}</span>
      <span className={`font-semibold tabular-nums whitespace-nowrap ${tone === 'minus' ? 'text-[#C0262D]' : 'text-[#1E1B2E]'}`}>
        {value}
      </span>
    </div>
  );

  return (
    <section
      aria-label="Tiền nhà vườn dự kiến nhận"
      className="w-full rounded-2xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-3 flex flex-col gap-1.5 text-left"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="flex items-center gap-2 text-[13px] font-bold text-[#065F46]">
          <WalletOutlined />
          Nhà vườn dự kiến nhận
        </span>
        <span className="text-xl font-extrabold text-[#047857] tabular-nums">{vnd(p.total)}</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 pt-1">
        <div className="flex flex-col gap-1">
          <Row
            label={
              p.isFault
                ? `Tiền công ${p.paidDays}/${p.usedDays} ngày được trả`
                : p.isEarlyReturn
                  ? 'Tiền công phần đã chăm'
                  : 'Tiền công gói'
            }
            value={vnd(p.packageAmount)}
          />
          {p.addonCount > 0 && (
            <Row label={`Dịch vụ thêm khách đã trả (${p.addonCount})`} value={vnd(p.addonAmount)} />
          )}
          <Row label="Phí nền tảng 12%" value={`−${vnd(p.fee)}`} tone="minus" />
          <Row label={p.isFault ? 'Phí lấy cây (đã hoàn khách)' : 'Phí lấy cây'} value={vnd(p.pickupFee)} />
          <div className="flex items-center justify-between gap-3 text-[12.5px] border-t border-[#A7F3D0] pt-1 mt-0.5">
            <span className="font-bold text-[#1E1B2E]">Tiền công về tài khoản</span>
            <span className="font-bold tabular-nums text-[#047857]">{vnd(p.servicePayout)}</span>
          </div>
        </div>
        <div className="flex flex-col gap-1 sm:border-l sm:border-[#A7F3D0] sm:pl-6">
          <Row label="Trả lại tiền bảo đảm đã nộp" value={p.deposit > 0 ? vnd(p.deposit) : 'Không có'} />
          <p className="m-0 text-[11.5px] leading-relaxed text-[#4B5563]">
            Tiền công chuyển sau khi khách xác nhận đã nhận cây và hết thời gian đối soát. Tiền bảo đảm trả bằng lệnh
            chi riêng. Nếu khách khiếu nại trong 48 giờ, số tiền được tính lại theo kết quả tranh chấp.
          </p>
        </div>
      </div>
    </section>
  );
}
