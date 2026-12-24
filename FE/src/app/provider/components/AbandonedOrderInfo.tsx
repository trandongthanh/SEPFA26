'use client';

import React, { useState } from 'react';
import { App, Button, Modal } from 'antd';
import dayjs from 'dayjs';
import { providerApi } from '@/lib/provider.api';

/**
 * Khối "Admin đã chốt khách bỏ cây" trên chi tiết đơn của vườn — từ `abandonment` BE trả
 * (orders/return-schedule-view.ts buildAbandonment; null khi Admin chưa chốt).
 * Vườn giữ cây cho khách 14 ngày (plantHoldUntil); khách tới lấy thì bấm POST /orders/:id/plants-collected.
 * Quá hạn giữ vẫn bấm được (BE không chặn). Bấm rồi không đổi lại được.
 */

export interface AbandonmentView {
  abandonedAt: string;
  note: string | null;
  plantHoldUntil: string | null;
  plantsCollectedAt: string | null;
}

interface OrderWithAbandonment {
  id: string;
  orderCode: string;
  abandonment?: AbandonmentView | null;
}

const fmt = (iso: string | null | undefined) => (iso ? dayjs(iso).format('DD/MM/YYYY HH:mm') : '—');

export default function AbandonedOrderInfo({
  order,
  onChanged,
}: {
  order: OrderWithAbandonment | null | undefined;
  onChanged: () => void;
}) {
  const { message } = App.useApp();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const ab = order?.abandonment;
  if (!order || !ab) return null;

  const collected = !!ab.plantsCollectedAt;
  const holdUntil = ab.plantHoldUntil ? dayjs(ab.plantHoldUntil) : null;
  const holdExpired = !!holdUntil && dayjs().isAfter(holdUntil);
  const daysLeft = holdUntil ? Math.max(0, Math.ceil(holdUntil.diff(dayjs(), 'hour') / 24)) : null;

  const handleCollected = async () => {
    setSubmitting(true);
    try {
      await providerApi.markPlantsCollected(order.id);
      message.success('Đã ghi nhận khách đã tới lấy cây.');
      setConfirmOpen(false);
      onChanged();
    } catch (err: any) {
      // Interceptor (lib/api.ts) đã đổi mã lỗi BE (NOT_ABANDONED / ALREADY_COLLECTED) thành câu tiếng Việt.
      message.error(err?.response?.data?.message || 'Không ghi nhận được, vui lòng thử lại.');
      setConfirmOpen(false);
      onChanged();
    } finally {
      setSubmitting(false);
    }
  };

  const border = collected ? 'border-[#ECE7FA]' : holdExpired ? 'border-[#FDE68A]' : 'border-[#FECDCA]';

  return (
    <section className={`bg-white rounded-2xl border ${border} p-5 flex flex-col gap-3.5`}>
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-extrabold text-[#1E1B2E] m-0">Admin đã chốt khách bỏ cây</h3>
        {!collected && (
          <p className="text-[13px] text-[#4B4764] leading-relaxed m-0">
            Đơn đã hoàn tất và tiền đã chia. Vườn giữ cây giúp khách đến hết hạn bên dưới, khi khách tới lấy thì bấm xác
            nhận.
          </p>
        )}
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[13px] m-0">
        <dt className="text-[#6E6A8A]">Chốt lúc</dt>
        <dd className="m-0 font-semibold">{fmt(ab.abandonedAt)}</dd>
        {ab.note && (
          <>
            <dt className="text-[#6E6A8A]">Ghi chú admin</dt>
            <dd className="m-0 whitespace-pre-line">{ab.note}</dd>
          </>
        )}
        <dt className="text-[#6E6A8A]">Giữ cây đến</dt>
        <dd className={`m-0 font-bold ${!collected && holdExpired ? 'text-[#B45309]' : ''}`}>
          {fmt(ab.plantHoldUntil)}
          {!collected &&
            (holdExpired ? (
              <span className="font-medium"> · đã quá hạn</span>
            ) : daysLeft !== null ? (
              <span className="font-medium text-[#6E6A8A]"> · còn {daysLeft} ngày</span>
            ) : null)}
        </dd>
        {collected && (
          <>
            <dt className="text-[#6E6A8A]">Khách lấy cây</dt>
            <dd className="m-0 font-bold text-[#047857]">Đã lấy lúc {fmt(ab.plantsCollectedAt)}</dd>
          </>
        )}
      </dl>

      {!collected && (
        <>
          {holdExpired && (
            <p className="text-xs text-[#78350F] bg-[#FFFBEB] border border-[#FDE68A] rounded-xl px-3 py-2.5 leading-relaxed m-0">
              Hết thời gian giữ cây. Nếu khách vẫn tới lấy, vườn vẫn bấm xác nhận được.
            </p>
          )}
          <Button
            type={holdExpired ? 'default' : 'primary'}
            size="large"
            block
            onClick={() => setConfirmOpen(true)}
            className={
              holdExpired
                ? '!rounded-xl !font-bold !bg-[#F3EFFF] !border-[#DDD6FE] !text-[#6027D2]'
                : '!rounded-xl !font-bold !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none'
            }
          >
            Khách đã tới lấy cây
          </Button>
        </>
      )}

      <Modal
        open={confirmOpen}
        title={<span className="font-bold text-[#1E1B2E]">Xác nhận khách đã lấy cây?</span>}
        onCancel={() => !submitting && setConfirmOpen(false)}
        onOk={handleCollected}
        okText="Xác nhận"
        cancelText="Huỷ"
        confirmLoading={submitting}
        okButtonProps={{ className: '!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold' }}
        cancelButtonProps={{ className: '!rounded-xl', disabled: submitting }}
        centered
      >
        <p className="text-[13px] text-[#4B4764] leading-relaxed m-0">
          Chỉ bấm khi khách đã nhận đủ cây của đơn {order.orderCode}. Sau khi xác nhận không đổi lại được.
        </p>
      </Modal>
    </section>
  );
}
