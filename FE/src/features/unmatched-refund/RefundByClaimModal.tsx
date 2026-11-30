'use client';

// Hộp thoại "Hoàn tiền theo phiếu báo": admin chọn khoản tiền chưa khớp ứng với phiếu báo đã chuyển tiền,
// chọn tài khoản nhận, rồi hoàn kèm claimId → BE tạo lệnh chi hoàn và chuyển phiếu sang "Đã hoàn".
// Chỉ liệt kê khoản tiền BE cho gắn với phiếu (canAttachClaim), cùng đơn / đúng số tiền / gần giờ chuyển lên đầu.
import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { App, Button, Empty, Form, Image, Modal, Spin, Tag } from 'antd';
import dayjs from 'dayjs';
import { getApiErrorCode } from '@/lib/api';
import { UnmatchedTransactionItem, adminApi } from '@/lib/admin.api';
import { PaymentClaimItem } from '@/lib/payment-claims.api';
import {
  PARTY_LABELS,
  REASON_LABELS,
  REFUND_ERRORS,
  RefundAccountFields,
  RefundFormValues,
  STALE_REFUND_ERRORS,
  buildRefundPayload,
  canAttachClaim,
  defaultBankChoice,
  formatVnd,
  loadOpenUnmatchedTransactions,
  rankByClaim,
  refundRules,
} from './refund-shared';

interface Props {
  claim: PaymentClaimItem | null;
  onClose: () => void;
  // Hoàn xong, hoặc gặp lỗi cho thấy danh sách đã cũ → trang tải lại danh sách phiếu.
  onDone: () => void;
  // Không có khoản nào phù hợp → admin có thể từ chối phiếu ngay từ đây.
  onReject: (claim: PaymentClaimItem) => void;
}

export default function RefundByClaimModal({ claim, onClose, onDone, onReject }: Props) {
  const router = useRouter();
  const { message } = App.useApp();
  const [form] = Form.useForm<RefundFormValues>();
  const bankChoice = Form.useWatch('bankChoice', form);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [txns, setTxns] = useState<UnmatchedTransactionItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setTxns(await loadOpenUnmatchedTransactions());
    } catch {
      setTxns([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!claim) return;
    setSelectedId(null);
    form.resetFields();
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claim?.id]);

  const candidates = useMemo(() => {
    if (!claim) return [];
    const usable = txns.filter((t) => canAttachClaim(claim, t));
    return rankByClaim(
      usable,
      (t) => Number(t.amount),
      (t) => t.order?.id === claim.serviceOrderId,
      (t) => dayjs(t.receivedAt).valueOf(),
      Number(claim.amount),
      dayjs(claim.transferredAt || claim.createdAt).valueOf(),
    );
  }, [txns, claim]);

  const selected = candidates.find((t) => t.id === selectedId) ?? null;
  const { usingOtherAccount } = refundRules(selected, bankChoice);

  const pickTxn = (t: UnmatchedTransactionItem) => {
    if (t.id === selectedId) return;
    setSelectedId(t.id);
    form.resetFields();
    form.setFieldsValue({ bankChoice: defaultBankChoice(t) });
  };

  const close = () => {
    if (submitting) return;
    onClose();
  };

  const handleSubmit = async () => {
    if (!claim || !selected) return;
    let values: RefundFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return; // lỗi đã hiện dưới từng ô
    }
    setSubmitting(true);
    try {
      await adminApi.refundUnmatchedTransaction(selected.id, buildRefundPayload(values, usingOtherAccount, claim.id));
      message.success({
        content: (
          <span>
            Đã tạo lệnh hoàn {formatVnd(selected.amount)} và chốt phiếu. Chuyển khoản xong thì bấm “Đã chuyển” ở trang{' '}
            <a onClick={() => router.push('/admin/disbursements')} className="font-semibold underline">
              Giải ngân
            </a>
            .
          </span>
        ),
        duration: 6,
      });
      onDone();
    } catch (err) {
      const code = getApiErrorCode(err);
      message.error((code && REFUND_ERRORS[code]) || 'Không tạo được lệnh hoàn. Vui lòng thử lại.');
      if (code === 'TRANSACTION_ALREADY_RESOLVED' || code === 'UNMATCHED_TRANSACTION_NOT_FOUND') {
        setSelectedId(null);
        void load();
      } else if (code && STALE_REFUND_ERRORS.has(code)) {
        onDone();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={Boolean(claim)}
      onCancel={close}
      title={claim ? `Hoàn tiền theo phiếu báo${claim.orderCode ? ` · #${claim.orderCode}` : ''}` : ''}
      width={900}
      destroyOnClose
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={close} disabled={submitting}>
            Huỷ
          </Button>
          <Button
            type="primary"
            onClick={handleSubmit}
            loading={submitting}
            disabled={!selected}
            className="!bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold disabled:!bg-[#D9D2EE]"
          >
            {selected ? `Hoàn ${formatVnd(selected.amount)} và chốt phiếu` : 'Chọn khoản tiền để hoàn'}
          </Button>
        </div>
      }
    >
      {claim && (
        <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-5 pt-1">
          {/* Phiếu báo */}
          <div className="rounded-xl border border-[#ECE7FA] p-3 space-y-3 self-start">
            <div className="text-xs font-bold text-[#1E1B2E]">Phiếu báo của {PARTY_LABELS[claim.party].toLowerCase()}</div>
            <dl className="grid grid-cols-[88px_1fr] gap-x-2 gap-y-1 text-xs !m-0">
              <dt className="text-[#6E6A8A]">Người nộp</dt>
              <dd className="!m-0 font-semibold text-[#1E1B2E]">{claim.submittedBy?.fullName || 'Chưa cập nhật tên'}</dd>
              <dt className="text-[#6E6A8A]">Số tiền khai</dt>
              <dd className="!m-0 font-extrabold text-[#1E1B2E] tabular-nums">{formatVnd(claim.amount)}</dd>
              <dt className="text-[#6E6A8A]">Lúc chuyển</dt>
              <dd className="!m-0">{claim.transferredAt ? dayjs(claim.transferredAt).format('HH:mm DD/MM/YYYY') : 'Không ghi'}</dd>
              <dt className="text-[#6E6A8A]">Nộp lúc</dt>
              <dd className="!m-0">{dayjs(claim.createdAt).format('HH:mm DD/MM/YYYY')}</dd>
              {claim.note && (
                <>
                  <dt className="text-[#6E6A8A]">Ghi chú</dt>
                  <dd className="!m-0 break-words">{claim.note}</dd>
                </>
              )}
            </dl>
            <Image.PreviewGroup>
              <div className="flex flex-wrap gap-2">
                {claim.photos?.map((p, idx) => (
                  <Image
                    key={p.id || idx}
                    src={p.photoUrl}
                    alt={`Ảnh sao kê ${idx + 1}`}
                    width={72}
                    height={92}
                    className="rounded-lg object-cover border border-[#DDD6FE]"
                  />
                ))}
              </div>
            </Image.PreviewGroup>
            <p className="text-[11px] text-[#8B86A4] !m-0">Bấm ảnh để xem cỡ lớn.</p>
          </div>

          {/* Chọn khoản tiền + tài khoản */}
          <div className="space-y-4 min-w-0">
            <div className="space-y-2">
              <div className="text-xs font-bold text-[#1E1B2E]">1. Chọn khoản tiền đã về</div>
              <p className="text-[11px] text-[#6E6A8A] !m-0">
                Chỉ hiện khoản đang chờ xử lý của {claim.orderCode ? <>đơn <b>#{claim.orderCode}</b></> : 'đơn này'}, đúng
                tiền do {PARTY_LABELS[claim.party].toLowerCase()} chuyển, và các khoản không gắn đơn nào.
              </p>
              {loading ? (
                <div className="py-8 text-center">
                  <Spin />
                </div>
              ) : loadError ? (
                <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B] flex items-center justify-between gap-3">
                  Không tải được danh sách tiền chưa khớp.
                  <Button size="small" onClick={() => void load()}>
                    Thử lại
                  </Button>
                </div>
              ) : candidates.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#DDD6FE] p-4">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      <span className="text-xs text-[#6E6A8A]">
                        Chưa thấy khoản tiền nào khớp với phiếu này. Có thể tiền chưa về, hoặc đã được ghi vào đơn.
                      </span>
                    }
                  >
                    <div className="flex justify-center gap-2">
                      <Button size="small" onClick={() => router.push('/admin/unmatched-transactions')}>
                        Xem Tiền chưa khớp
                      </Button>
                      <Button size="small" danger onClick={() => onReject(claim)}>
                        Từ chối phiếu
                      </Button>
                    </div>
                  </Empty>
                </div>
              ) : (
                <div role="radiogroup" aria-label="Khoản tiền chưa khớp" className="space-y-2 max-h-[260px] overflow-y-auto pr-1">
                  {candidates.map((t) => {
                    const on = t.id === selectedId;
                    const reason = REASON_LABELS[t.reason]?.label ?? t.reason;
                    return (
                      <button
                        type="button"
                        role="radio"
                        aria-checked={on}
                        key={t.id}
                        onClick={() => pickTxn(t)}
                        className={`w-full text-left rounded-xl border p-3 flex gap-3 items-start transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#6027D2] ${
                          on ? 'border-[#6027D2] bg-[#FBF8FF] shadow-[0_0_0_2px_#EFE7FD]' : 'border-[#ECE7FA] bg-white hover:border-[#C7B6F2]'
                        }`}
                      >
                        <span
                          className={`mt-0.5 w-3.5 h-3.5 rounded-full border-2 shrink-0 ${
                            on ? 'border-[#6027D2] bg-[#6027D2] shadow-[inset_0_0_0_2px_#fff]' : 'border-[#C7BFE4]'
                          }`}
                        />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <b className="text-sm tabular-nums text-[#1E1B2E]">{formatVnd(t.amount)}</b>
                            {Number(t.amount) === Number(claim.amount) && (
                              <Tag color="success" className="!m-0 !rounded-md !text-[10px]">
                                Khớp số tiền
                              </Tag>
                            )}
                          </span>
                          <span className="block text-[11px] text-[#6E6A8A] break-all">
                            Về lúc {dayjs(t.receivedAt).format('HH:mm DD/MM')} · Nội dung: “{t.transferContent || 'trống'}”
                          </span>
                          <span className="block text-[11px] text-[#6E6A8A]">
                            Lý do: {reason} · {t.order ? <>Đơn #{t.order.orderCode}</> : 'Không gắn đơn'}
                          </span>
                        </span>
                        {t.sepayTxnId && (
                          <span className="text-[11px] text-[#8B86A4] font-mono shrink-0">SePay #{t.sepayTxnId}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {selected && (
              <Form form={form} layout="vertical" requiredMark={false}>
                <div className="text-xs font-bold text-[#1E1B2E] mb-2">2. Hoàn về tài khoản và ghi chú</div>
                <RefundAccountFields
                  txn={selected}
                  form={form}
                  notePlaceholder="VD: Khớp ảnh sao kê của người nộp: số tiền và giờ chuyển trùng khoản này."
                />
              </Form>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
