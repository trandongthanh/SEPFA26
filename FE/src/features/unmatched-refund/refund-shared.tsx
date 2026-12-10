'use client';

// Phần dùng chung khi admin hoàn một khoản tiền chưa khớp: nhãn lý do, câu báo lỗi, luật gắn phiếu báo
// đã chuyển tiền (khớp BE payment-claim-rules.ts) và ô chọn tài khoản nhận + ghi chú.
// Dùng ở trang Tiền chưa khớp và hộp thoại "Hoàn tiền theo phiếu báo" ở trang Phiếu báo.
import React from 'react';
import { Form, Input, Radio } from 'antd';
import type { FormInstance } from 'antd';
import BankSelect from '@/components/BankSelect';
import {
  RefundUnmatchedPayload,
  UnmatchedReason,
  UnmatchedTransactionItem,
  adminApi,
} from '@/lib/admin.api';
import { PaymentClaimItem, PaymentClaimParty, paymentClaimsApi } from '@/lib/payment-claims.api';

export type BankChoice = 'SUGGESTED' | 'OTHER';

export interface RefundFormValues {
  bankChoice: BankChoice;
  bankName?: string;
  bankAccount?: string;
  bankHolder?: string;
  bankBin?: string;
  note?: string;
}

export const REASON_LABELS: Record<UnmatchedReason, { label: string; color: string }> = {
  NO_CODE: { label: 'Không có mã', color: 'default' },
  CODE_NOT_FOUND: { label: 'Mã không khớp', color: 'default' },
  ORDER_NOT_AWAITING_PAYMENT: { label: 'Đơn không còn chờ thanh toán', color: 'orange' },
  PAYMENT_DEADLINE_PASSED: { label: 'Về sau hạn thanh toán', color: 'orange' },
  INSUFFICIENT_AMOUNT: { label: 'Chuyển thiếu tiền đơn', color: 'gold' },
  ADDON_NOT_PAYABLE: { label: 'Dịch vụ thêm không còn nhận tiền', color: 'orange' },
  ADDON_INSUFFICIENT: { label: 'Chuyển thiếu tiền dịch vụ thêm', color: 'gold' },
  DEPOSIT_NOT_PENDING: { label: 'Tiền bảo đảm không còn chờ nộp', color: 'purple' },
  DEPOSIT_EXPIRED: { label: 'Tiền bảo đảm về trễ', color: 'purple' },
  DEPOSIT_INSUFFICIENT: { label: 'Nộp thiếu tiền bảo đảm', color: 'purple' },
  LEGACY_UNKNOWN: { label: 'Chưa rõ lý do', color: 'default' },
};

export const RECIPIENT_LABELS = { CUSTOMER: 'khách', PROVIDER: 'nhà vườn' } as const;

export const REFUND_ERRORS: Record<string, string> = {
  REFUND_BANK_INFO_REQUIRED: 'Chưa có tài khoản nhận tiền. Hãy nhập ngân hàng, số tài khoản và chủ tài khoản.',
  RESOLUTION_NOTE_REQUIRED: 'Cần ghi chú bằng chứng khi hoàn khoản không gắn đơn hoặc khi đổi tài khoản nhận.',
  BANK_INFO_INCOMPLETE: 'Thông tin tài khoản chưa đủ: cần cả ngân hàng, số tài khoản và chủ tài khoản.',
  BANK_INFO_CANNOT_BE_CLEARED: 'Thông tin tài khoản chưa đủ: cần cả ngân hàng, số tài khoản và chủ tài khoản.',
  TRANSACTION_ALREADY_RESOLVED: 'Khoản này đã được hoàn trước đó. Danh sách sẽ được tải lại.',
  TRANSACTION_NOT_REFUNDABLE: 'Khoản này đã được ghi vào đơn nên không hoàn ở đây.',
  UNMATCHED_TRANSACTION_NOT_FOUND: 'Không tìm thấy khoản tiền này. Danh sách sẽ được tải lại.',
  PAYMENT_CLAIM_NOT_FOUND: 'Không tìm thấy phiếu báo này. Danh sách sẽ được tải lại.',
  PAYMENT_CLAIM_NOT_OPEN: 'Phiếu báo đã được xử lý trước đó (đã hoàn hoặc đã từ chối). Danh sách sẽ được tải lại.',
  PAYMENT_CLAIM_MISMATCH: 'Phiếu báo không cùng đơn hoặc không đúng người đã chuyển khoản tiền này.',
};

// Lỗi mà sau đó danh sách đang hiện đã cũ → đóng hộp thoại và tải lại.
export const STALE_REFUND_ERRORS = new Set([
  'TRANSACTION_ALREADY_RESOLVED',
  'UNMATCHED_TRANSACTION_NOT_FOUND',
  'PAYMENT_CLAIM_NOT_FOUND',
  'PAYMENT_CLAIM_NOT_OPEN',
]);

export const formatVnd = (value: string | number) => `${Number(value || 0).toLocaleString('vi-VN')} đ`;

export const PARTY_LABELS: Record<PaymentClaimParty, string> = { CUSTOMER: 'Khách hàng', PROVIDER: 'Nhà vườn' };

// Tiền bảo đảm là tiền vườn chuyển; tiền đơn / add-on là tiền khách chuyển (BE isProviderMoney).
const PROVIDER_MONEY: UnmatchedReason[] = ['DEPOSIT_NOT_PENDING', 'DEPOSIT_EXPIRED', 'DEPOSIT_INSUFFICIENT'];
export const senderPartyOf = (reason: UnmatchedReason): PaymentClaimParty =>
  PROVIDER_MONEY.includes(reason) ? 'PROVIDER' : 'CUSTOMER';

/**
 * Phiếu có gắn được vào khoản tiền này không — cùng luật với BE assertClaimUsableForTransaction:
 * phiếu phải đang mở; khoản tiền gắn đơn thì phiếu phải cùng đơn và đúng bên đã chuyển;
 * khoản không gắn đơn thì phiếu đang mở nào cũng gắn được (admin đối chiếu ảnh, ghi chú bằng chứng).
 */
export function canAttachClaim(claim: PaymentClaimItem, txn: UnmatchedTransactionItem): boolean {
  if (claim.status !== 'OPEN') return false;
  if (!txn.order) return true;
  return claim.serviceOrderId === txn.order.id && claim.party === senderPartyOf(txn.reason);
}

// Đưa lên đầu: khoản đúng số tiền, rồi khoản cùng đơn, rồi khoản gần thời gian chuyển nhất.
export function rankByClaim<T>(
  rows: T[],
  amountOf: (row: T) => number,
  sameOrder: (row: T) => boolean,
  timeOf: (row: T) => number,
  amount: number,
  time: number,
): T[] {
  return [...rows].sort((a, b) => {
    const exact = Number(amountOf(b) === amount) - Number(amountOf(a) === amount);
    if (exact) return exact;
    const order = Number(sameOrder(b)) - Number(sameOrder(a));
    if (order) return order;
    return Math.abs(timeOf(a) - time) - Math.abs(timeOf(b) - time);
  });
}

// Tải đủ mọi trang (BE cho tối đa 50 dòng / trang), dừng ở 20 trang cho an toàn.
async function loadAllPages<T>(fetchPage: (page: number) => Promise<{ data: T[]; total: number }>): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await fetchPage(page);
    rows.push(...(res.data || []));
    if (!res.data?.length || rows.length >= res.total) break;
  }
  return rows;
}

export const loadOpenUnmatchedTransactions = () =>
  loadAllPages((page) => adminApi.listUnmatchedTransactions({ status: 'OPEN', page, limit: 50 }));

export const loadOpenPaymentClaims = () =>
  loadAllPages((page) => paymentClaimsApi.listForAdmin({ status: 'OPEN', page, limit: 50 }));

// Luật ô tài khoản + ghi chú của BE cho một khoản tiền.
export function refundRules(txn: UnmatchedTransactionItem | null, bankChoice: BankChoice | undefined) {
  const suggestedBank = txn?.suggestedRecipient?.bank ?? null;
  // Không có tài khoản gợi ý → bắt buộc nhập tay.
  const usingOtherAccount = !suggestedBank || bankChoice === 'OTHER';
  // BE bắt ghi chú khi không gắn đơn hoặc đổi tài khoản khác gợi ý.
  const noteRequired = !txn?.order || (Boolean(suggestedBank) && bankChoice === 'OTHER');
  return { suggestedBank, usingOtherAccount, noteRequired };
}

export const defaultBankChoice = (txn: UnmatchedTransactionItem): BankChoice =>
  txn.suggestedRecipient?.bank ? 'SUGGESTED' : 'OTHER';

export function buildRefundPayload(
  values: RefundFormValues,
  usingOtherAccount: boolean,
  claimId?: string | null,
): RefundUnmatchedPayload {
  const payload: RefundUnmatchedPayload = {};
  if (usingOtherAccount) {
    payload.bankName = values.bankName?.trim();
    payload.bankAccount = values.bankAccount?.trim();
    payload.bankHolder = values.bankHolder?.trim();
    if (values.bankBin?.trim()) payload.bankBin = values.bankBin.trim();
  }
  if (values.note?.trim()) payload.note = values.note.trim();
  if (claimId) payload.claimId = claimId;
  return payload;
}

/** Ô "Hoàn về tài khoản" + nhập tay tài khoản + ghi chú. Đặt bên trong <Form form={form}>. */
export function RefundAccountFields({
  txn,
  form,
  notePlaceholder = 'VD: Người gửi gửi ảnh sao kê, xác nhận chuyển nhầm.',
}: {
  txn: UnmatchedTransactionItem;
  form: FormInstance<RefundFormValues>;
  notePlaceholder?: string;
}) {
  const bankChoice = Form.useWatch('bankChoice', form);
  const watchedBankName = Form.useWatch('bankName', form);
  const watchedBankBin = Form.useWatch('bankBin', form);
  const { suggestedBank, usingOtherAccount, noteRequired } = refundRules(txn, bankChoice);

  return (
    <>
      {suggestedBank && txn.suggestedRecipient ? (
        <Form.Item name="bankChoice" label="Hoàn về tài khoản" className="!mb-3">
          <Radio.Group className="flex flex-col gap-2">
            <Radio value="SUGGESTED">
              <span className="text-xs">
                Tài khoản trong hồ sơ {RECIPIENT_LABELS[txn.suggestedRecipient.type]}{' '}
                <b>{txn.suggestedRecipient.name || ''}</b>
                <br />
                <span className="text-[#6E6A8A]">
                  {suggestedBank.bankName} · {suggestedBank.bankAccount} · {suggestedBank.bankHolder}
                </span>
              </span>
            </Radio>
            <Radio value="OTHER">
              <span className="text-xs">Tài khoản khác (cần ghi chú bằng chứng)</span>
            </Radio>
          </Radio.Group>
        </Form.Item>
      ) : (
        <>
          <Form.Item name="bankChoice" hidden>
            <Input />
          </Form.Item>
          <p className="text-xs text-[#D97706] !mb-3">
            {txn.suggestedRecipient
              ? `Hồ sơ ${RECIPIENT_LABELS[txn.suggestedRecipient.type]} chưa có tài khoản ngân hàng. Nhập tài khoản nhận tiền bên dưới.`
              : 'Khoản này không gắn đơn nào nên không biết người gửi. Nhập tài khoản nhận và ghi chú bằng chứng.'}
          </p>
        </>
      )}

      {usingOtherAccount && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3">
          <Form.Item name="bankBin" hidden>
            <Input />
          </Form.Item>
          <Form.Item
            name="bankName"
            label="Ngân hàng"
            rules={[{ required: true, whitespace: true, message: 'Chọn ngân hàng' }, { max: 100 }]}
            className="sm:col-span-2"
          >
            <BankSelect
              bankBin={watchedBankBin}
              bankName={watchedBankName}
              className="!w-full"
              onSelectBank={(bank) => {
                form.setFieldsValue({
                  bankName: bank?.bankName ?? '',
                  bankBin: bank?.bankBin ?? '',
                });
              }}
            />
          </Form.Item>
          <Form.Item
            name="bankAccount"
            label="Số tài khoản"
            rules={[{ required: true, whitespace: true, message: 'Nhập số tài khoản' }, { max: 50 }]}
          >
            <Input placeholder="VD: 0123456789" />
          </Form.Item>
          <Form.Item
            name="bankHolder"
            label="Chủ tài khoản"
            rules={[{ required: true, whitespace: true, message: 'Nhập tên chủ tài khoản' }, { max: 100 }]}
          >
            <Input placeholder="VD: NGUYEN VAN A" />
          </Form.Item>
        </div>
      )}

      <Form.Item
        name="note"
        label={noteRequired ? 'Ghi chú bằng chứng (bắt buộc)' : 'Ghi chú (không bắt buộc)'}
        rules={[
          { required: noteRequired, whitespace: true, message: 'Ghi lại bằng chứng: ai xác nhận, ảnh sao kê...' },
          { max: 1000 },
        ]}
      >
        <Input.TextArea rows={3} showCount maxLength={1000} placeholder={notePlaceholder} />
      </Form.Item>
    </>
  );
}
