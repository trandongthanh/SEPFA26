'use client';

import React from 'react';
import dayjs from 'dayjs';
import { Image } from 'antd';
import { CheckCircleOutlined, ClockCircleOutlined, WalletOutlined } from '@ant-design/icons';

/**
 * Khối "Tiền về tài khoản nhà vườn" khi đơn đã chia tiền (COMPLETED, cả đơn thường lẫn đơn tranh chấp).
 * Đọc nguyên số BE đã chia (orders.service loadSettlement → customer-settlement.ts loadProviderSettlement),
 * không tính lại. Trạng thái chuyển:
 * - Tiền công (lệnh PAYOUT): BE trả settlement.payout → "Chờ đối soát đến … / Đã chuyển lúc …" + biên lai.
 * - Các khoản khác của vườn: BE trả providerDisbursements (GET /orders/:id khi vườn gọi) — mỗi lệnh chi
 *   { type, amount, status, eligibleAt, paidAt, receiptUrl }: SECURITY_RETURN (trả lại tiền bảo đảm),
 *   DECLARED_FORFEIT (tiền khai giá của khách chuyển cho vườn), OVERPAY_RETURN (vườn chuyển dư), PAYOUT.
 * Admin chuyển xong → BE gửi thông báo DISBURSEMENT_PAID kèm orderId → trang tự tải lại (useOrderLiveRefresh).
 */

interface Payout {
  status: 'PENDING' | 'PAID' | string;
  eligibleAt: string;
  paidAt: string | null;
  receiptUrl: string | null;
}

interface SettlementView {
  serviceAmount?: string | null;
  providerFee?: string | null;
  pickupFee?: string | null;
  // Khách chấm dứt do vườn vi phạm: phí lấy cây hoàn về khách, vườn không nhận (BE f7549c2). Đơn khác "0".
  pickupFeeForfeited?: string | null;
  providerReceives?: string | null;
  refundAmount?: string | null;
  compensationAmount?: string | null;
  declaredForfeitReceived?: string | null;
  payout?: Payout | null;
}

// Một lệnh chi trả về vườn (BE: providerDisbursements).
export interface ProviderDisbursement extends Payout {
  id: string;
  type: 'PAYOUT' | 'SECURITY_RETURN' | 'DECLARED_FORFEIT' | 'OVERPAY_RETURN' | string;
  amount: string;
}

interface PayoutOrder {
  settlement?: SettlementView | null;
  providerDisbursements?: ProviderDisbursement[] | null;
  securityDeposit?: { status?: string | null; amount?: string | number | null } | null;
  dispute?: { id: string } | null;
  earlyReturn?: { reason?: string | null } | null;
}

const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const vnd = (v: number) => `${v.toLocaleString('vi-VN')}đ`;
const at = (iso: string | null | undefined) => (iso ? dayjs(iso).format('HH:mm DD/MM/YYYY') : '');

function StatusPill({ tone, children }: { tone: 'wait' | 'paid' | 'info'; children: React.ReactNode }) {
  const cls =
    tone === 'paid'
      ? 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]'
      : tone === 'wait'
        ? 'bg-[#FFF7E6] text-[#B45309] border-[#F5D39A]'
        : 'bg-[#F1F0F5] text-[#4B4764] border-[#DDD6FE] border-dashed';
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${cls}`}>
      {children}
    </span>
  );
}

function Line({
  title,
  amount,
  reason,
  status,
}: {
  title: string;
  amount: number;
  reason?: string;
  status?: React.ReactNode;
}) {
  return (
    <div className="py-3 border-t border-[#ECE7FA] first:border-t-0 flex flex-col gap-1">
      <div className="flex items-start justify-between gap-3">
        <span className="text-[13px] font-bold text-[#1E1B2E]">{title}</span>
        <span className="text-[14px] font-extrabold tabular-nums whitespace-nowrap text-[#1E1B2E]">{vnd(amount)}</span>
      </div>
      {reason && <span className="text-[11.5px] text-[#6E6A8A]">{reason}</span>}
      {status && <div className="flex items-center gap-2 flex-wrap pt-0.5">{status}</div>}
    </div>
  );
}

// Trạng thái chuyển của một lệnh chi: chờ đối soát / chờ admin chuyển / đã chuyển (+ biên lai).
// Dùng chung với khối "Đơn đã huỷ" (phí lấy cây vườn giữ).
export function TransferStatus({ payout, label }: { payout: Payout | null | undefined; label: string }) {
  if (!payout) return <StatusPill tone="info">Chưa có lệnh chi</StatusPill>;
  if (payout.status === 'PAID') {
    return (
      <>
        <StatusPill tone="paid">
          <CheckCircleOutlined /> Đã chuyển lúc {at(payout.paidAt)}
        </StatusPill>
        {payout.receiptUrl && (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#6027D2]">
            Biên lai:
            <Image
              src={payout.receiptUrl}
              alt={`Biên lai chuyển khoản ${label}`}
              width={26}
              height={26}
              className="rounded object-cover border border-[#DDD6FE]"
            />
          </span>
        )}
      </>
    );
  }
  if ((payout.status as string) === 'CANCELLED') return <StatusPill tone="info">Đã huỷ, tiền hoàn về khách</StatusPill>;
  const eligibleNow = dayjs(payout.eligibleAt).isBefore(dayjs());
  return (
    <StatusPill tone="wait">
      <ClockCircleOutlined />
      {eligibleNow ? 'Đã hết đối soát, chờ admin chuyển khoản' : `Chờ đối soát đến ${at(payout.eligibleAt)}`}
    </StatusPill>
  );
}

const EARLY_LINES: Record<string, [string, string]> = {
  OVERPAY_RETURN: ['Trả lại tiền vườn chuyển dư', 'Vườn nộp tiền bảo đảm nhiều hơn số phải nộp'],
  SECURITY_RETURN: ['Trả lại tiền bảo đảm', 'Tiền vườn nộp lúc nhận cây'],
  DECLARED_FORFEIT: ['Tiền khai giá của khách chuyển cho vườn', 'Admin phán cây đó vườn không có lỗi'],
  PAYOUT: ['Tiền về cho vườn', 'Phần vườn được nhận của đơn'],
};

/**
 * Khối rút gọn "Tiền về tài khoản nhà vườn" cho đơn CHƯA hoàn tất mà BE đã có lệnh chi trả về vườn
 * (vd vườn nộp dư tiền bảo đảm → OVERPAY_RETURN sinh ngay). Đơn COMPLETED dùng ProviderPayoutStatus;
 * đơn CANCELLED thì phí lấy cây (PAYOUT) đã hiện trong khối "Đơn đã huỷ" nên bỏ ra ở đây.
 */
export function ProviderEarlyPayouts({
  order,
}: {
  order: { status?: string; providerDisbursements?: ProviderDisbursement[] | null };
}) {
  if (order.status === 'COMPLETED') return null;
  const rows = (order.providerDisbursements ?? []).filter(
    (d) => !(order.status === 'CANCELLED' && d.type === 'PAYOUT'),
  );
  if (rows.length === 0) return null;
  return (
    <section
      aria-label="Tiền về tài khoản nhà vườn"
      className="p-4 rounded-2xl bg-white border border-[#ECE7FA] flex flex-col gap-3"
    >
      <span className="flex items-center gap-2 font-bold text-sm text-[#1E1B2E]">
        <WalletOutlined className="text-[#047857]" />
        Tiền về tài khoản nhà vườn
      </span>
      <div className="flex flex-col">
        {rows.map((d) => {
          const [title, reason] = EARLY_LINES[d.type] ?? ['Khoản tiền về cho vườn', ''];
          return (
            <Line
              key={d.id}
              title={title}
              amount={num(d.amount)}
              reason={reason || undefined}
              status={<TransferStatus payout={d} label={title.toLowerCase()} />}
            />
          );
        })}
      </div>
    </section>
  );
}

export default function ProviderPayoutStatus({ order }: { order: PayoutOrder }) {
  const s = order.settlement;
  if (!s || s.providerReceives == null) return null;

  const disbursements = order.providerDisbursements ?? [];
  const byType = (type: string) => disbursements.find((d) => d.type === type) ?? null;
  // Tiền công: ưu tiên lệnh PAYOUT trong providerDisbursements, thiếu thì dùng settlement.payout như cũ.
  const payout = byType('PAYOUT') ?? s.payout ?? null;
  const securityReturn = byType('SECURITY_RETURN');
  const forfeitPayout = byType('DECLARED_FORFEIT');
  const overpay = byType('OVERPAY_RETURN');
  const fee = num(s.providerFee);
  const forfeited = num(s.pickupFeeForfeited);
  const pickup = num(s.pickupFee) - forfeited;
  const receives = num(s.providerReceives);
  // Tiền công được tính, suy từ số thật đã chia (= serviceAmount với đơn thường). Đơn tranh chấp: serviceAmount
  // của BE chưa trừ phần hoàn công theo thoả thuận / phân xử, nên lấy theo lệnh chi để các số cộng khớp.
  const serviceAmount = receives + fee - pickup;
  const refund = num(s.refundAmount);
  const compensation = num(s.compensationAmount);
  const deposit = order.securityDeposit?.status === 'PAID' ? num(order.securityDeposit.amount) : 0;
  const depositReturn = Math.max(0, deposit - compensation);
  const forfeit = num(s.declaredForfeitReceived);
  const disputed = !!order.dispute;

  const payoutPaid = payout?.status === 'PAID';

  const fault = order.earlyReturn?.reason === 'PROVIDER_FAULT';
  const refundReason = fault
    ? 'Hoàn khách khi chấm dứt do vườn bỏ báo cáo: phần công không trả vườn và phí lấy cây (đã gồm 6%)'
    : disputed
    ? order.earlyReturn
      ? 'Hoàn tiền dịch vụ cho khách: phần công chưa dùng (lấy cây sớm) và theo kết quả tranh chấp (đã gồm 6%)'
      : 'Hoàn tiền dịch vụ cho khách theo kết quả tranh chấp (đã gồm 6%)'
    : order.earlyReturn
      ? 'Hoàn phần công chưa dùng khi khách lấy cây về sớm (đã gồm 6%)'
      : 'Hoàn tiền dịch vụ của cây vườn không nhận (đã gồm 6%)';

  return (
    <section
      aria-label="Tiền về tài khoản nhà vườn"
      className="p-4 rounded-2xl bg-white border border-[#ECE7FA] flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="flex items-center gap-2 font-bold text-sm text-[#1E1B2E]">
          <WalletOutlined className="text-[#047857]" />
          Tiền về tài khoản nhà vườn
        </span>
        {payout && (
          <span
            className={`text-xs font-bold rounded-lg px-2.5 py-1 ${
              payoutPaid ? 'bg-[#ECFDF5] text-[#047857]' : 'bg-[#FFF7E6] text-[#B45309]'
            }`}
          >
            {payoutPaid ? 'Tiền công đã chuyển' : 'Tiền công đang chờ chuyển'}
          </span>
        )}
      </div>

      {(refund > 0 || compensation > 0) && (
        <div className="rounded-xl border border-[#F7D4D6] bg-[#FFF8F8] px-3 py-2.5 flex flex-col gap-1.5">
          <span className="text-[11px] font-extrabold uppercase tracking-wide text-[#C0262D]">
            {disputed ? 'Đã trừ theo kết quả tranh chấp' : 'Đã hoàn cho khách'}
          </span>
          {refund > 0 && (
            <div className="flex justify-between gap-3 text-[12.5px]">
              <span className="text-[#4B4764]">{refundReason}</span>
              <span className="font-semibold tabular-nums whitespace-nowrap text-[#C0262D]">−{vnd(refund)}</span>
            </div>
          )}
          {compensation > 0 && (
            <div className="flex justify-between gap-3 text-[12.5px]">
              <span className="text-[#4B4764]">Đền giá trị cây cho khách (trừ vào tiền bảo đảm)</span>
              <span className="font-semibold tabular-nums whitespace-nowrap text-[#C0262D]">−{vnd(compensation)}</span>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-col">
        <Line
          title="Tiền công"
          amount={receives}
          reason={
            forfeited > 0
              ? `${vnd(serviceAmount)} tiền công được tính − ${vnd(fee)} phí nền tảng 12% (phí lấy cây ${vnd(forfeited)} đã hoàn khách)`
              : `${vnd(serviceAmount)} tiền công được tính − ${vnd(fee)} phí nền tảng 12% + ${vnd(pickup)} phí lấy cây`
          }
          status={<TransferStatus payout={payout} label="tiền công" />}
        />
        {deposit > 0 && (
          <Line
            title="Trả lại tiền bảo đảm"
            amount={depositReturn}
            reason={
              compensation > 0
                ? `${vnd(deposit)} đã nộp − ${vnd(compensation)} đền khách`
                : 'Tiền vườn nộp lúc nhận cây'
            }
            status={depositReturn > 0 ? <TransferStatus payout={securityReturn} label="trả lại tiền bảo đảm" /> : undefined}
          />
        )}
        {forfeit > 0 && (
          <Line
            title="Tiền khai giá của khách chuyển cho vườn"
            amount={forfeit}
            reason="Admin phán cây đó vườn không có lỗi"
            status={<TransferStatus payout={forfeitPayout} label="tiền khai giá" />}
          />
        )}
        {overpay && (
          <Line
            title="Trả lại tiền vườn chuyển dư"
            amount={num(overpay.amount)}
            reason="Vườn nộp tiền bảo đảm nhiều hơn số phải nộp"
            status={<TransferStatus payout={overpay} label="tiền chuyển dư" />}
          />
        )}
      </div>
    </section>
  );
}
