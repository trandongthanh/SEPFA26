'use client';

// Tiền chưa khớp: tiền đã vào tài khoản LanCare nhưng BE không ghi được vào đơn nào
// (không mã, sai mã, về trễ, chuyển thiếu...). Admin bấm Hoàn tiền → BE tạo lệnh chi UNMATCHED_REFUND chi ngay,
// rồi admin chuyển khoản và bấm "Đã chuyển" ở trang Giải ngân như các lệnh chi khác.
// Có thể gắn kèm một phiếu báo đã chuyển tiền đang mở → BE chuyển phiếu đó sang "Đã hoàn".
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ReloadOutlined, RollbackOutlined } from '@ant-design/icons';
import { App, Button, Form, Modal, Segmented, Select, Spin, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import { getApiErrorCode } from '@/lib/api';
import { UnmatchedTransactionItem, adminApi } from '@/lib/admin.api';
import { PaymentClaimItem } from '@/lib/payment-claims.api';
import {
  PARTY_LABELS,
  REASON_LABELS,
  RECIPIENT_LABELS,
  REFUND_ERRORS,
  RefundAccountFields,
  RefundFormValues,
  STALE_REFUND_ERRORS,
  buildRefundPayload,
  canAttachClaim,
  defaultBankChoice,
  formatVnd,
  loadOpenPaymentClaims,
  rankByClaim,
  refundRules,
} from '@/features/unmatched-refund/refund-shared';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';
import AdminSearchBar from '../components/AdminSearchBar';
import { fetchAllPages, matchesQuery } from '@/lib/admin-list';

type FilterStatus = 'OPEN' | 'RESOLVED';

const PAGE_SIZE = 10;

export default function AdminUnmatchedTransactionsPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<UnmatchedTransactionItem[]>([]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<FilterStatus>('OPEN');

  const [selected, setSelected] = useState<UnmatchedTransactionItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm<RefundFormValues>();
  const bankChoice = Form.useWatch('bankChoice', form);

  // Phiếu báo đang mở, tải khi mở hộp thoại Hoàn tiền để gợi ý gắn kèm.
  const [openClaims, setOpenClaims] = useState<PaymentClaimItem[]>([]);
  const [claimsLoading, setClaimsLoading] = useState(false);
  const [claimId, setClaimId] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated || user?.role !== 'ADMIN') {
      router.replace('/auth/login');
    }
  }, [mounted, isAuthenticated, user, router]);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      // BE chưa nhận từ khoá tìm kiếm → tải hết theo trạng thái rồi tìm, chia trang trên trình duyệt.
      const rows = await fetchAllPages(
        (p, l) => adminApi.listUnmatchedTransactions({ status: statusFilter, page: p, limit: l }),
        (row) => row.id,
      );
      setItems(rows);
    } catch {
      message.error('Không tải được danh sách tiền chưa khớp. Bấm Làm mới để thử lại.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, message]);

  const visibleItems = useMemo(
    () =>
      items.filter((r) =>
        matchesQuery(query, [
          r.transferContent,
          r.sepayTxnId,
          r.order?.orderCode,
          r.suggestedRecipient?.name,
          r.amount,
          REASON_LABELS[r.reason]?.label,
        ]),
      ),
    [items, query],
  );
  const lastPage = Math.max(1, Math.ceil(visibleItems.length / PAGE_SIZE));
  useEffect(() => {
    if (page > lastPage) setPage(lastPage);
  }, [page, lastPage]);

  useEffect(() => {
    if (mounted && isAuthenticated && user?.role === 'ADMIN') {
      fetchItems();
    }
  }, [mounted, isAuthenticated, user, fetchItems]);

  const { usingOtherAccount } = refundRules(selected, bankChoice);

  // Phiếu gắn được với khoản đang hoàn (cùng luật BE), cùng đơn / đúng số tiền / gần giờ chuyển lên đầu.
  const claimOptions = useMemo(() => {
    if (!selected) return [];
    const usable = openClaims.filter((c) => canAttachClaim(c, selected));
    return rankByClaim(
      usable,
      (c) => Number(c.amount),
      (c) => Boolean(selected.order && c.serviceOrderId === selected.order.id),
      (c) => dayjs(c.transferredAt || c.createdAt).valueOf(),
      Number(selected.amount),
      dayjs(selected.receivedAt).valueOf(),
    );
  }, [openClaims, selected]);

  const openRefund = (record: UnmatchedTransactionItem) => {
    setSelected(record);
    setClaimId(null);
    form.resetFields();
    form.setFieldsValue({ bankChoice: defaultBankChoice(record) });
    setClaimsLoading(true);
    loadOpenPaymentClaims()
      .then(setOpenClaims)
      .catch(() => setOpenClaims([]))
      .finally(() => setClaimsLoading(false));
  };

  const closeRefund = () => {
    if (submitting) return;
    setSelected(null);
  };

  const handleRefund = async () => {
    if (!selected) return;
    let values: RefundFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return; // lỗi đã hiện dưới từng ô
    }
    const payload = buildRefundPayload(values, usingOtherAccount, claimId);

    setSubmitting(true);
    try {
      await adminApi.refundUnmatchedTransaction(selected.id, payload);
      setSelected(null);
      message.success({
        content: (
          <span>
            Đã tạo lệnh hoàn {formatVnd(selected.amount)}
            {claimId ? ' và chốt phiếu báo đi kèm' : ''}. Chuyển khoản xong thì bấm “Đã chuyển” ở trang{' '}
            <a onClick={() => router.push('/admin/disbursements')} className="font-semibold underline">
              Giải ngân
            </a>
            .
          </span>
        ),
        duration: 6,
      });
      fetchItems();
    } catch (err) {
      const code = getApiErrorCode(err);
      message.error((code && REFUND_ERRORS[code]) || 'Không tạo được lệnh hoàn. Vui lòng thử lại.');
      if (code && STALE_REFUND_ERRORS.has(code)) {
        setSelected(null);
        fetchItems();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const columns: ColumnsType<UnmatchedTransactionItem> = [
    {
      title: 'Nhận lúc',
      key: 'receivedAt',
      width: 150,
      render: (_, r) => (
        <div>
          <div className="text-xs font-semibold text-[#1E1B2E]">{dayjs(r.receivedAt).format('DD/MM/YYYY HH:mm')}</div>
          {r.sepayTxnId && <div className="text-[11px] text-[#8B86A4] font-mono">SePay #{r.sepayTxnId}</div>}
        </div>
      ),
    },
    {
      title: 'Nội dung chuyển khoản',
      key: 'transferContent',
      render: (_, r) => (
        <span className="text-xs font-mono text-[#1E1B2E] break-all">
          {r.transferContent || <span className="text-[#8B86A4] font-sans">(trống)</span>}
        </span>
      ),
    },
    {
      title: 'Lý do chưa khớp',
      key: 'reason',
      render: (_, r) => {
        const info = REASON_LABELS[r.reason] ?? { label: r.reason, color: 'default' };
        return (
          <div className="flex flex-col items-start gap-1">
            <Tag color={info.color} className="!m-0 !rounded-md !text-[11px]">
              {info.label}
            </Tag>
            {r.order ? (
              <span className="text-[11px] text-[#6E6A8A]">
                Đơn <b className="font-mono text-[#6027D2]">#{r.order.orderCode}</b>
              </span>
            ) : (
              <span className="text-[11px] text-[#8B86A4]">Không gắn đơn nào</span>
            )}
          </div>
        );
      },
    },
    {
      title: 'Số tiền',
      dataIndex: 'amount',
      key: 'amount',
      align: 'right',
      render: (v: string) => <span className="font-extrabold text-[#4E1BA8] text-sm tabular-nums">{formatVnd(v)}</span>,
    },
    {
      title: statusFilter === 'OPEN' ? 'Gợi ý hoàn về' : 'Đã xử lý',
      key: 'action',
      width: 280,
      render: (_, r) => {
        if (r.resolution) {
          return (
            <div className="text-[11px] text-[#4B4764] space-y-0.5">
              <div>
                <Tag color={r.resolution.disbursementStatus === 'PAID' ? 'success' : 'warning'} className="!m-0 !rounded-md !text-[10px]">
                  {r.resolution.disbursementStatus === 'PAID' ? 'Đã chuyển tiền' : 'Chờ chuyển ở Giải ngân'}
                </Tag>
              </div>
              <div>
                {r.resolution.resolvedBy || 'Admin'}
                {r.resolution.resolvedAt ? ` · ${dayjs(r.resolution.resolvedAt).format('DD/MM HH:mm')}` : ''}
              </div>
              {r.resolution.note && <div className="text-[#6E6A8A]">“{r.resolution.note}”</div>}
            </div>
          );
        }
        const s = r.suggestedRecipient;
        return (
          <div className="flex items-center justify-between gap-3">
            <div className="text-[11px] text-[#4B4764] min-w-0">
              {s ? (
                <>
                  Trả {RECIPIENT_LABELS[s.type]} <b>{s.name || 'chưa rõ tên'}</b>
                  {!s.bank && <div className="text-[#D97706]">Hồ sơ chưa có tài khoản</div>}
                </>
              ) : (
                <span className="text-[#8B86A4]">Không rõ người gửi</span>
              )}
            </div>
            <Button
              type="primary"
              size="small"
              icon={<RollbackOutlined />}
              onClick={() => openRefund(r)}
              className="!rounded-lg !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold shrink-0"
            >
              Hoàn tiền
            </Button>
          </div>
        );
      },
    },
  ];

  if (!mounted || !isAuthenticated || user?.role !== 'ADMIN') {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Spin size="large" />
      </div>
    );
  }

  const reasonInfo = selected ? REASON_LABELS[selected.reason] : null;

  return (
    <div className="h-screen overflow-hidden bg-[#F8F9FA] flex">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader />

        <main className="flex-1 p-6 space-y-6 overflow-y-auto">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold text-[#1E1B2E]">Tiền chưa khớp</h1>
              <p className="text-xs text-[#6E6A8A] mt-1 max-w-2xl">
                Tiền đã vào tài khoản LanCare nhưng không ghi được vào đơn nào: không có mã, sai mã, về sau hạn, chuyển
                thiếu. Bấm Hoàn tiền để tạo lệnh chi, rồi chuyển khoản và bấm “Đã chuyển” ở trang Giải ngân.
              </p>
            </div>
            <Button
              icon={<ReloadOutlined />}
              onClick={fetchItems}
              className="!rounded-xl !border-[#ECE7FA] text-[#6027D2] font-semibold"
            >
              Làm mới
            </Button>
          </div>

          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-5 shadow-xs flex flex-col gap-4">
            <AdminSearchBar
              query={query}
              onQueryChange={(v) => {
                setQuery(v);
                setPage(1);
              }}
              placeholder="Tìm theo nội dung chuyển khoản, mã giao dịch, mã đơn, tên người chuyển, số tiền"
            />
            <Segmented
              value={statusFilter}
              onChange={(val) => {
                setPage(1);
                setStatusFilter(val as FilterStatus);
              }}
              options={[
                { label: 'Đang chờ xử lý', value: 'OPEN' },
                { label: 'Đã hoàn', value: 'RESOLVED' },
              ]}
              className="!bg-[#F6F4FC] font-semibold text-xs self-start"
            />

            <Table
              rowKey="id"
              columns={columns}
              dataSource={visibleItems}
              loading={loading}
              scroll={{ x: 900 }}
              locale={{
                emptyText: query
                  ? `Không có khoản nào khớp “${query.trim()}”.`
                  : statusFilter === 'OPEN'
                    ? 'Không có khoản tiền nào đang chờ xử lý.'
                    : 'Chưa hoàn khoản nào.',
              }}
              pagination={{
                current: page,
                pageSize: PAGE_SIZE,
                total: visibleItems.length,
                showSizeChanger: false,
                onChange: setPage,
                showTotal: (t) => `${t} khoản`,
              }}
            />
          </div>
        </main>
      </div>

      <Modal
        open={Boolean(selected)}
        onCancel={closeRefund}
        title={selected ? `Hoàn ${formatVnd(selected.amount)}` : ''}
        okText="Tạo lệnh hoàn"
        cancelText="Huỷ"
        onOk={handleRefund}
        confirmLoading={submitting}
        okButtonProps={{ className: '!bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold' }}
        destroyOnClose
        width={520}
      >
        {selected && (
          <div className="space-y-4 pt-1">
            <div className="rounded-xl bg-[#FAF8FE] border border-[#ECE7FA] p-3 text-xs text-[#4B4764] space-y-1">
              <div>
                Nội dung CK: <b className="font-mono text-[#1E1B2E]">{selected.transferContent || '(trống)'}</b>
              </div>
              <div>
                Lý do: <b className="text-[#1E1B2E]">{reasonInfo?.label ?? selected.reason}</b>
                {selected.order && (
                  <>
                    {' '}· đơn <b className="font-mono text-[#6027D2]">#{selected.order.orderCode}</b>
                  </>
                )}
              </div>
              <div>Nhận lúc {dayjs(selected.receivedAt).format('DD/MM/YYYY HH:mm')}</div>
            </div>

            <div className="space-y-1.5">
              <div className="text-sm font-medium text-[#1E1B2E]">Gắn phiếu báo (không bắt buộc)</div>
              <Select
                id="refund-claim"
                className="w-full"
                allowClear
                loading={claimsLoading}
                value={claimId ?? undefined}
                onChange={(v) => setClaimId(v ?? null)}
                placeholder={
                  claimsLoading
                    ? 'Đang tải phiếu báo...'
                    : claimOptions.length
                      ? `Chọn phiếu báo (${claimOptions.length} phiếu phù hợp)`
                      : 'Không có phiếu báo nào phù hợp'
                }
                disabled={!claimsLoading && claimOptions.length === 0}
                optionLabelProp="label"
                options={claimOptions.map((c) => ({
                  value: c.id,
                  label: `${c.submittedBy?.fullName || PARTY_LABELS[c.party]} · ${formatVnd(c.amount)} · ${dayjs(c.createdAt).format('DD/MM HH:mm')}`,
                  title: c.note || undefined,
                  data: c,
                }))}
                optionRender={(opt) => {
                  const c = (opt.data as { data: PaymentClaimItem }).data;
                  return (
                    <div className="py-0.5">
                      <div className="text-xs">
                        <b>{c.submittedBy?.fullName || PARTY_LABELS[c.party]}</b> ({PARTY_LABELS[c.party].toLowerCase()}) ·{' '}
                        <b className="tabular-nums">{formatVnd(c.amount)}</b>
                        {Number(c.amount) === Number(selected.amount) && (
                          <Tag color="success" className="!ml-1.5 !text-[10px] !rounded-md">
                            Khớp số tiền
                          </Tag>
                        )}
                      </div>
                      <div className="text-[11px] text-[#6E6A8A] truncate">
                        {c.orderCode ? `#${c.orderCode} · ` : ''}
                        {c.note ? `“${c.note}” · ` : ''}
                        {c.photos?.length || 0} ảnh
                      </div>
                    </div>
                  );
                }}
              />
              <p className="text-[11px] text-[#8B86A4] !m-0">
                {selected.order
                  ? 'Chỉ hiện phiếu cùng đơn và đúng người đã chuyển khoản này.'
                  : 'Khoản không gắn đơn: đối chiếu ảnh sao kê của phiếu trước khi chọn.'}{' '}
                Chọn phiếu thì phiếu đó tự chuyển sang “Đã hoàn”.
              </p>
            </div>

            <Form form={form} layout="vertical" requiredMark={false} className="space-y-1">
              <RefundAccountFields txn={selected} form={form} />
            </Form>
          </div>
        )}
      </Modal>
    </div>
  );
}
