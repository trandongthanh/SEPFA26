'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  BankOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DollarOutlined,
  FileImageOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SendOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  App,
  Button,
  Form,
  Image,
  Input,
  Modal,
  Segmented,
  Select,
  Spin,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import { getApiErrorCode } from '@/lib/api';
import {
  DisbursementItem,
  DisbursementStatus,
  DisbursementType,
  adminApi,
} from '@/lib/admin.api';
import { paymentClaimsApi } from '@/lib/payment-claims.api';
import { banksApi, type BankItem } from '@/lib/banks.api';
import { fetchAllPages, matchesQuery } from '@/lib/admin-list';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';
import AdminSearchBar from '../components/AdminSearchBar';
import {
  DEFAULT_TIME_SORT,
  type Recipient,
  type StageFilter,
  type TimeSort,
  type TimeSortField,
  compareByTime,
  matchesStage,
  nextTimeSort,
  stageOf,
} from './disbursement-sort';

const normalizeBankKey = (v?: string | null) =>
  (v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

// Kết quả dựng VietQR cho 1 lệnh chi:
// - url: ảnh QR (null = không tạo được).
// - guessedBank: ngân hàng FE tự đoán theo tên (lệnh cũ thiếu BIN) → giao diện nhắc admin kiểm tra.
// - missingReason: lý do không có QR, chỉ khi lệnh đang chờ chi, đã tới hạn và có tài khoản.
interface DisbursementQr {
  url: string | null;
  guessedBank: BankItem | null;
  missingReason: string | null;
}

const NO_QR: DisbursementQr = { url: null, guessedBank: null, missingReason: null };

function resolveDisbursementQr(item: DisbursementItem, banks: BankItem[]): DisbursementQr {
  if (item.qrImageUrl) return { ...NO_QR, url: item.qrImageUrl };
  if (item.status !== 'PENDING' || !item.isEligible || !item.bank) return NO_QR;

  const account = (item.bank.bankAccount || '').replace(/\s+/g, '');
  if (!account || !/^[A-Za-z0-9]+$/.test(account)) {
    return { ...NO_QR, missingReason: 'Số tài khoản có ký tự không hợp lệ nên không tạo được QR.' };
  }

  let bin = item.bank.bankBin || '';
  let guessedBank: BankItem | null = null;
  // Có BIN nhưng không thuộc danh sách ngân hàng (dữ liệu cũ) → không vẽ QR với BIN lạ.
  if (bin && banks.length > 0 && !banks.some((b) => b.bin === bin)) {
    return { ...NO_QR, missingReason: 'Mã ngân hàng (BIN) của lệnh không hợp lệ nên không tạo được QR.' };
  }
  if (!bin && item.bank.bankName && banks.length > 0) {
    const target = normalizeBankKey(item.bank.bankName);
    const matched = banks.find(
      (b) =>
        normalizeBankKey(b.shortName) === target ||
        normalizeBankKey(b.code) === target ||
        normalizeBankKey(b.name) === target ||
        normalizeBankKey(b.shortName).includes(target) ||
        target.includes(normalizeBankKey(b.shortName)),
    );
    if (matched) {
      bin = matched.bin;
      guessedBank = matched;
    }
  }
  if (!bin) {
    return {
      ...NO_QR,
      missingReason: 'Thiếu mã ngân hàng (BIN), không nhận ra ngân hàng theo tên nên không tạo được QR.',
    };
  }

  const amount = Math.round(Number(item.amount || 0));
  const addInfo =
    item.transferContent ||
    (item.payoutCode ? `${item.payoutCode} GIAI NGAN` : item.orderCode ? `${item.orderCode} GIAI NGAN` : 'LANCARE GIAI NGAN');
  const holder = item.bank.bankHolder || '';
  return {
    url:
      `https://img.vietqr.io/image/${encodeURIComponent(bin)}-${encodeURIComponent(account)}-compact2.png` +
      `?amount=${encodeURIComponent(String(amount))}` +
      `&addInfo=${encodeURIComponent(addInfo)}` +
      `&accountName=${encodeURIComponent(holder)}`,
    guessedBank,
    missingReason: null,
  };
}

type FilterStatus = 'ALL' | DisbursementStatus;

// Nhãn từng loại lệnh chi. Đơn bình thường sinh PAYOUT + SECURITY_RETURN (vườn) + DECLARED_RETURN (khách);
// sau tranh chấp có thêm REFUND / COMPENSATION (khách) hoặc DECLARED_FORFEIT (vườn).
const TYPE_LABELS: Record<DisbursementType, string> = {
  PAYOUT: 'Tiền công cho vườn',
  SECURITY_RETURN: 'Trả lại tiền bảo đảm cho vườn',
  DECLARED_FORFEIT: 'Tiền khai giá của khách chuyển cho vườn',
  REFUND: 'Hoàn tiền công cho khách',
  COMPENSATION: 'Đền giá trị cây cho khách',
  DECLARED_RETURN: 'Trả lại tiền khai giá cho khách',
  // Hai loại chi ngay (không chờ đối soát): thối tiền chuyển dư và hoàn khoản tiền chưa khớp.
  OVERPAY_RETURN: 'Trả lại tiền chuyển dư',
  UNMATCHED_REFUND: 'Hoàn tiền chưa khớp',
};

const RECIPIENT_LABELS = { CUSTOMER: 'Khách hàng', PROVIDER: 'Nhà vườn', OTHER: 'Người ngoài' } as const;
const RECIPIENT_COLORS = { CUSTOMER: 'blue', PROVIDER: 'green', OTHER: 'default' } as const;

// Người nhận chưa khai tài khoản: khách bổ sung trên app, nhà vườn bổ sung ở web Hồ sơ.
// BE tự lấy tài khoản mới trong hồ sơ khi admin bấm xác nhận, không cần thao tác gì thêm.
const MISSING_BANK = {
  CUSTOMER: { label: 'Khách chưa khai tài khoản', hint: 'Chờ khách bổ sung trên app' },
  PROVIDER: { label: 'Nhà vườn chưa khai tài khoản', hint: 'Chờ nhà vườn bổ sung ở trang Hồ sơ' },
  // BE luôn lưu tài khoản cho lệnh OTHER; dòng này chỉ để phòng dữ liệu lỗi.
  OTHER: { label: 'Lệnh chi thiếu tài khoản nhận', hint: 'Kiểm tra lại khoản tiền chưa khớp gốc' },
} as const;

const MARK_PAID_ERRORS: Record<string, string> = {
  // Thời gian chờ do BE đặt (env DISBURSE_HOLD_MINUTES, mặc định 3 ngày) → không ghi cứng số ngày.
  DISBURSEMENT_NOT_ELIGIBLE: 'Chưa hết thời gian chờ khiếu nại nên chưa thể giải ngân.',
  DISBURSEMENT_BANK_INFO_MISSING:
    'Khách chưa khai tài khoản ngân hàng nên chưa thể xác nhận đã chuyển. Đợi khách bổ sung trên app rồi thử lại.',
  PROVIDER_BANK_INFO_MISSING:
    'Nhà vườn chưa khai tài khoản ngân hàng nên chưa thể xác nhận đã chuyển. Nhắc nhà vườn bổ sung ở trang Hồ sơ rồi thử lại.',
};

// Ngân hàng (webhook SePay tiền ra) tự xác nhận khoảng 15 giây sau khi chuyển → hỏi lại mỗi 3 giây khi đang mở QR.
const BANK_CONFIRM_POLL_MS = 3000;

// "Còn 5 phút" / "Còn 3 giờ" / "Còn 2 ngày" tới lúc đủ điều kiện chi (thời gian chờ đổi theo env của BE).
const remainingLabel = (eligibleAt: string) => {
  const minutes = Math.max(1, Math.ceil(dayjs(eligibleAt).diff(dayjs(), 'minute', true)));
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.ceil(minutes / 60);
  return hours < 24 ? `${hours} giờ` : `${Math.ceil(hours / 24)} ngày`;
};

const recipientOf = (record: DisbursementItem): Recipient =>
  record.recipient ?? (record.customerId ? 'CUSTOMER' : record.providerId ? 'PROVIDER' : 'OTHER');

const STAGE_FILTER_OPTIONS = [
  { value: '', label: 'Tất cả tình trạng' },
  { value: 'ready', label: 'Chi được ngay' },
  { value: 'missing', label: 'Thiếu tài khoản' },
  { value: 'waiting', label: 'Đang chờ hết thời gian khiếu nại' },
];

const RECIPIENT_FILTER_OPTIONS = [
  { value: '', label: 'Tất cả người nhận' },
  { value: 'CUSTOMER', label: 'Khách hàng' },
  { value: 'PROVIDER', label: 'Nhà vườn' },
  { value: 'OTHER', label: 'Người ngoài' },
];

const TYPE_FILTER_OPTIONS = [
  { value: '', label: 'Tất cả loại lệnh' },
  ...(Object.keys(TYPE_LABELS) as DisbursementType[]).map((t) => ({ value: t, label: TYPE_LABELS[t] })),
];

// Tải hết lệnh chi theo trạng thái (BE chia trang, tối đa 50 dòng/lần).
const loadAllDisbursements = (status: FilterStatus) =>
  fetchAllPages(
    (page, limit) =>
      adminApi.listDisbursements({ status: status === 'ALL' ? undefined : status, page, limit }),
    (row) => row.id,
  );

// Người ngoài không có hồ sơ → lấy tên chủ tài khoản ngân hàng admin đã nhập.
const recipientNameOf = (record: DisbursementItem) =>
  record.recipientName ?? record.providerName ?? record.bank?.bankHolder ?? 'Chưa rõ tên';

// Mã đơn để hiện; khoản tiền chưa khớp có thể không gắn đơn nào.
const orderLabelOf = (record: DisbursementItem) =>
  record.orderCode ? `#${record.orderCode}` : 'Không gắn đơn';

export default function AdminDisbursementsPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [mounted, setMounted] = useState(false);
  const [banks, setBanks] = useState<BankItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<DisbursementItem[]>([]);
  const [page, setPage] = useState(1);
  const [limit] = useState(10);
  const [statusFilter, setStatusFilter] = useState<FilterStatus>('ALL');

  // Tìm, lọc, sắp xếp trên trình duyệt (BE chưa nhận các tham số này).
  const [query, setQuery] = useState('');
  const [recipientFilter, setRecipientFilter] = useState<'' | Recipient>('');
  const [stageFilter, setStageFilter] = useState<StageFilter>('');
  const [typeFilter, setTypeFilter] = useState<'' | DisbursementType>('');
  const [timeSort, setTimeSort] = useState<TimeSort>(DEFAULT_TIME_SORT);

  const [payModalOpen, setPayModalOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<DisbursementItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [form] = Form.useForm<{ transferCode: string; note?: string }>();

  useEffect(() => {
    setMounted(true);
    banksApi.list().then(setBanks).catch(() => {});
  }, []);

  const resetFilters = () => {
    setQuery('');
    setRecipientFilter('');
    setStageFilter('');
    setTypeFilter('');
    setTimeSort(DEFAULT_TIME_SORT);
    setPage(1);
  };

  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated || user?.role !== 'ADMIN') {
      router.replace('/auth/login');
    }
  }, [mounted, isAuthenticated, user, router]);

  const fetchDisbursements = useCallback(
    async (targetStatus = statusFilter) => {
      setLoading(true);
      try {
        setItems(await loadAllDisbursements(targetStatus));
      } catch (err: any) {
        message.error(
          err?.response?.data?.message || 'Không thể tải danh sách lệnh giải ngân.'
        );
      } finally {
        setLoading(false);
      }
    },
    [statusFilter, message]
  );

  useEffect(() => {
    if (mounted && isAuthenticated && user?.role === 'ADMIN') {
      fetchDisbursements(statusFilter);
    }
  }, [mounted, isAuthenticated, user, statusFilter, fetchDisbursements]);

  const visibleItems = useMemo(() => {
    const rows = items.filter(
      (r) =>
        matchesQuery(query, [
          r.orderCode,
          r.payoutCode,
          r.transferContent,
          recipientNameOf(r),
          r.bank?.bankAccount,
          r.bank?.bankHolder,
          r.bank?.bankName,
          TYPE_LABELS[r.type],
        ]) &&
        (!recipientFilter || recipientOf(r) === recipientFilter) &&
        matchesStage(r, stageFilter) &&
        (!typeFilter || r.type === typeFilter),
    );
    return rows.sort(compareByTime(timeSort));
  }, [items, query, recipientFilter, stageFilter, typeFilter, timeSort]);

  // Lọc đổi làm danh sách ngắn lại → đưa về trang cuối còn dữ liệu.
  const lastPage = Math.max(1, Math.ceil(visibleItems.length / limit));
  useEffect(() => {
    if (page > lastPage) setPage(lastPage);
  }, [page, lastPage]);

  const hasFilter =
    Boolean(query || recipientFilter || stageFilter || typeFilter) ||
    timeSort.field !== DEFAULT_TIME_SORT.field ||
    timeSort.dir !== DEFAULT_TIME_SORT.dir;

  // Đóng hộp chuyển khoản khi lệnh đã được xác nhận (bởi ngân hàng hoặc ai khác) và báo cho admin.
  const finishAsPaid = useCallback(
    (item: DisbursementItem, source: 'BANK' | 'ADMIN' | null | undefined) => {
      const target = item.orderCode ? ` cho đơn #${item.orderCode}` : '';
      message.success(
        source === 'BANK'
          ? `Ngân hàng đã xác nhận chuyển khoản${target}.`
          : `Lệnh chi${target} đã được xác nhận chuyển khoản.`,
      );
      setPayModalOpen(false);
      setSelectedItem(null);
      form.resetFields();
    },
    [message, form],
  );

  // Khi đang mở QR: hỏi lại danh sách mỗi 3 giây (chạy ngầm, không hiện vòng xoay / lỗi) để thấy
  // ngân hàng tự xác nhận. Không có API lấy 1 lệnh nên đọc lại danh sách theo trạng thái đang xem.
  const pollState = useRef({ statusFilter, submitting, selected: selectedItem, inFlight: false });
  pollState.current.statusFilter = statusFilter;
  pollState.current.submitting = submitting;
  pollState.current.selected = selectedItem;
  const watchedId = payModalOpen && selectedItem?.status === 'PENDING' ? selectedItem.id : null;

  useEffect(() => {
    if (!watchedId) return;
    let stopped = false;
    const tick = async () => {
      const s = pollState.current;
      if (s.inFlight || s.submitting || document.visibilityState !== 'visible') return;
      s.inFlight = true;
      try {
        const rows = await loadAllDisbursements(s.statusFilter);
        if (stopped) return;
        setItems(rows);
        const fresh = rows.find((r) => r.id === watchedId);
        if (fresh?.status === 'PAID') {
          finishAsPaid(fresh, fresh.paidSource);
        } else if (!fresh && s.statusFilter === 'PENDING' && s.selected?.id === watchedId) {
          // Đang lọc "Chờ chuyển" mà lệnh biến khỏi danh sách → đã chuyển sang PAID.
          finishAsPaid(s.selected, null);
        }
      } catch {
        // Lỗi mạng tạm thời: bỏ qua, lần hỏi sau thử lại.
      } finally {
        s.inFlight = false;
      }
    };
    const timer = window.setInterval(tick, BANK_CONFIRM_POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [watchedId, finishAsPaid]);

  const handleOpenPayModal = (record: DisbursementItem) => {
    setSelectedItem(record);
    setReceiptUrl(null);
    setUploadingReceipt(false);
    form.resetFields();
    setPayModalOpen(true);
  };

  const handleUploadReceipt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      message.error('Ảnh biên lai không được vượt quá 5 MB.');
      return;
    }

    setUploadingReceipt(true);
    try {
      const res = await paymentClaimsApi.uploadDisbursementReceipt(file);
      setReceiptUrl(res.url);
      message.success('Đã tải ảnh biên lai thành công.');
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Tải ảnh biên lai thất bại.');
    } finally {
      setUploadingReceipt(false);
    }
  };

  const handleConfirmPaid = async () => {
    if (!selectedItem) return;
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      await adminApi.markDisbursementPaid(selectedItem.id, {
        transferCode: values.transferCode.trim(),
        note: values.note?.trim() || undefined,
        receiptUrl: receiptUrl || undefined,
      });
      message.success(
        selectedItem.orderCode
          ? `Đã xác nhận chuyển khoản cho đơn #${selectedItem.orderCode}`
          : 'Đã xác nhận chuyển khoản',
      );
      setPayModalOpen(false);
      setSelectedItem(null);
      await fetchDisbursements(statusFilter);
    } catch (err: any) {
      if (err?.errorFields) return;
      // Interceptor đã đổi data.message thành câu tiếng Việt → rẽ nhánh theo mã gốc (rawCode).
      const code = getApiErrorCode(err);
      // Lệnh đã được xác nhận trước khi admin bấm tay (thường là ngân hàng tự xác nhận) → tiền đã đi đúng,
      // coi như thành công rồi tải lại; cột Trạng thái sẽ cho biết ai xác nhận.
      if (code === 'DISBURSEMENT_ALREADY_PAID') {
        finishAsPaid(selectedItem, null);
        await fetchDisbursements(statusFilter);
        return;
      }
      const friendly =
        (code && MARK_PAID_ERRORS[code]) ||
        err?.response?.data?.message ||
        'Xác nhận chuyển khoản thất bại.';
      message.error(friendly);
      // Lệnh vừa được người khác xác nhận / hồ sơ ngân hàng vừa đổi → tải lại cho đúng trạng thái.
      if (code && MARK_PAID_ERRORS[code]) {
        setPayModalOpen(false);
        await fetchDisbursements(statusFilter);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyAccount = async (account: string) => {
    try {
      await navigator.clipboard.writeText(account);
      message.success('Đã sao chép số tài khoản.');
    } catch {
      message.error('Không sao chép được, hãy bôi đen số tài khoản để sao chép.');
    }
  };

  const renderMissingBank = (record: DisbursementItem) => (
    <div className="flex flex-col items-start gap-1">
      <Tag color="orange" className="!m-0 !rounded-lg text-[11px]">
        ⚠ {MISSING_BANK[recipientOf(record)].label}
      </Tag>
      <span className="text-[11px] text-[#6E6A8A]">{MISSING_BANK[recipientOf(record)].hint}</span>
    </div>
  );

  // Ô thống kê đếm trên toàn bộ danh sách đã lọc (không còn chỉ đếm 10 dòng của trang).
  const readyCount = visibleItems.filter((i) => stageOf(i) === 1).length;
  const paidCount = visibleItems.filter((i) => i.status === 'PAID').length;

  // Sắp theo thời gian: bấm tiêu đề cột "Ngày đủ điều kiện" hoặc "Trạng thái / ngày chuyển".
  const sortableColumn = (field: TimeSortField, tooltip: string) => ({
    sorter: true,
    sortOrder:
      timeSort.field === field ? (timeSort.dir === 'asc' ? ('ascend' as const) : ('descend' as const)) : null,
    sortDirections: ['ascend', 'descend', 'ascend'] as ('ascend' | 'descend')[],
    showSorterTooltip: { title: tooltip },
    onHeaderCell: () => ({
      onClick: () => {
        setTimeSort((cur) => nextTimeSort(cur, field));
        setPage(1);
      },
    }),
  });

  const columns: ColumnsType<DisbursementItem> = [
    {
      title: 'Đơn hàng',
      key: 'orderCode',
      render: (_, record) => (
        <div>
          {record.orderCode ? (
            <span className="font-bold text-[#6027D2] font-mono text-xs">#{record.orderCode}</span>
          ) : (
            <span className="font-semibold text-[#8B86A4] text-xs">Không gắn đơn</span>
          )}
          <div className="text-[11px] text-[#6E6A8A] mt-0.5">
            {TYPE_LABELS[record.type] ?? record.type}
          </div>
          {record.payoutCode && (
            <div className="text-[10px] font-mono text-[#4B4764] mt-0.5">
              Mã lệnh: <span className="font-semibold">{record.payoutCode}</span>
            </div>
          )}
        </div>
      ),
    },
    {
      title: 'Người nhận',
      key: 'recipient',
      render: (_, record) => {
        return (
          <div className="flex flex-col items-start gap-1">
            <span className="font-semibold text-[#1E1B2E] text-xs">{recipientNameOf(record)}</span>
            <Tag
              color={RECIPIENT_COLORS[recipientOf(record)]}
              className="!m-0 !rounded-md !text-[10px] !leading-4"
            >
              {RECIPIENT_LABELS[recipientOf(record)]}
            </Tag>
          </div>
        );
      },
    },
    {
      title: 'Số tiền giải ngân',
      dataIndex: 'amount',
      key: 'amount',
      render: (val: string | number) => (
        <span className="font-extrabold text-[#4E1BA8] text-sm">
          {Number(val || 0).toLocaleString('vi-VN')} VNĐ
        </span>
      ),
    },
    {
      title: 'Tài khoản ngân hàng',
      key: 'bank',
      render: (_, record) => {
        if (!record.bank) return renderMissingBank(record);
        const qr = resolveDisbursementQr(record, banks);
        return (
          <div className="text-xs leading-snug">
            <div className="font-semibold text-[#1E1B2E] flex items-center gap-1 flex-wrap">
              <BankOutlined className="text-[#6027D2]" />
              <span>{record.bank.bankName}</span>
              {qr.url && (
                <button
                  type="button"
                  onClick={() => handleOpenPayModal(record)}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#F3E8FF] text-[#6027D2] hover:bg-[#E9D5FF] text-[10px] font-bold cursor-pointer border-0 transition-colors"
                  title="Bấm để mở mã VietQR chuyển khoản"
                >
                  Xem VietQR
                </button>
              )}
              {qr.guessedBank && (
                <Tooltip title={`QR dùng ngân hàng ${qr.guessedBank.shortName} (BIN ${qr.guessedBank.bin}), đoán từ tên "${record.bank.bankName}"`}>
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-px rounded border border-[#F5D39A] bg-[#FFF7E6] text-[#8A4B08] text-[10px] font-bold">
                    <WarningOutlined /> Kiểm tra NH
                  </span>
                </Tooltip>
              )}
              {qr.missingReason && (
                <span className="inline-flex items-center gap-1 px-1.5 py-px rounded border border-dashed border-[#B9B4CC] bg-[#F1F0F5] text-[#4B4764] text-[10px] font-semibold">
                  <InfoCircleOutlined /> Chưa có VietQR
                </span>
              )}
            </div>
            <div className="font-mono text-[#4B4764]">{record.bank.bankAccount}</div>
            <div className="text-[11px] text-[#6E6A8A] uppercase">
              {record.bank.bankHolder}
            </div>
            {qr.guessedBank && (
              <div className="text-[11px] text-[#8A4B08] mt-0.5">
                QR tạo theo tên ngân hàng (lệnh cũ thiếu mã BIN) — xem kỹ ngân hàng trên QR trước khi chuyển.
              </div>
            )}
            {qr.missingReason && (
              <div className="text-[11px] text-[#8A4B08] mt-0.5">
                {qr.missingReason} Chuyển tay theo số tài khoản.
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: 'Ngày đủ điều kiện',
      dataIndex: 'eligibleAt',
      key: 'eligibleAt',
      ...sortableColumn('eligibleAt', 'Bấm để sắp theo ngày đủ điều kiện (bấm lại để đảo chiều)'),
      render: (val: string, record) => (
        <div className="text-xs">
          <div className="font-medium text-[#1E1B2E]">
            {dayjs(val).format('DD/MM/YYYY HH:mm')}
          </div>
          {record.status === 'PENDING' && (
            <Tag
              color={record.isEligible ? 'purple' : 'default'}
              className="!mt-1 !rounded-md text-[10px]"
            >
              {record.isEligible ? 'Đủ điều kiện chi' : 'Đang chờ khiếu nại'}
            </Tag>
          )}
        </div>
      ),
    },
    {
      title: 'Trạng thái / ngày chuyển',
      key: 'status',
      ...sortableColumn('paidAt', 'Bấm để sắp theo ngày chuyển (bấm lại để đảo chiều)'),
      render: (_, record) =>
        record.status === 'PAID' ? (
          <div className="text-xs">
            <div className="flex items-center gap-1 flex-wrap">
              <Tag color="success" icon={<CheckCircleOutlined />} className="!rounded-lg !m-0">
                Đã chuyển
              </Tag>
              {record.paidSource === 'BANK' && (
                <Tag color="cyan" className="!rounded-lg !m-0 !text-[10px]">
                  Ngân hàng tự xác nhận
                </Tag>
              )}
              {record.paidSource === 'ADMIN' && (
                <Tag color="default" className="!rounded-lg !m-0 !text-[10px]">
                  Xác nhận tay
                </Tag>
              )}
            </div>
            {record.transferCode && (
              <div className="text-[11px] font-mono text-[#4B4764] mt-1">
                Mã GD: {record.transferCode}
              </div>
            )}
            {record.paidAt && (
              <div className="text-[10px] text-[#8B86A4]">
                {dayjs(record.paidAt).format('DD/MM/YYYY HH:mm')}
              </div>
            )}
            {record.receiptUrl && (
              <div className="mt-1 flex items-center gap-1">
                <Image
                  src={record.receiptUrl}
                  alt="Biên lai"
                  width={28}
                  height={28}
                  className="rounded object-cover border border-emerald-300"
                />
                <span className="text-[10px] text-emerald-700 font-semibold">Biên lai</span>
              </div>
            )}
          </div>
        ) : (
          <Tag color="warning" icon={<ClockCircleOutlined />} className="!rounded-lg">
            Chờ chuyển khoản
          </Tag>
        ),
    },
    {
      title: 'Thao tác',
      key: 'action',
      align: 'right',
      render: (_, record) => {
        if (record.status === 'PAID') {
          return (
            <span className="text-xs text-[#8B86A4] italic">
              {record.note || 'Đã hoàn tất'}
            </span>
          );
        }

        // Chưa hết thời gian chờ khiếu nại (BE đặt, mặc định 3 ngày): hiện thời gian còn lại thay cho nút bị khoá.
        if (!record.isEligible) {
          return (
            <Tooltip title={`Chưa hết thời gian chờ khiếu nại · đủ điều kiện lúc ${dayjs(record.eligibleAt).format('DD/MM/YYYY HH:mm')}`}>
              <Tag icon={<ClockCircleOutlined />} className="!rounded-lg !m-0 !text-xs !bg-[#F3F2F7] !border-[#E2DFEC] !text-[#4B4764]">
                Còn {remainingLabel(record.eligibleAt)}
              </Tag>
            </Tooltip>
          );
        }

        if (!record.bank) {
          return (
            <Tooltip title={`${MISSING_BANK[recipientOf(record)].hint}, rồi mới chuyển khoản được.`}>
              <Button size="small" disabled icon={<SendOutlined />} className="!rounded-xl !text-xs whitespace-nowrap">
                Chuyển khoản
              </Button>
            </Tooltip>
          );
        }

        return (
          <Button
            type="primary"
            size="small"
            icon={<SendOutlined />}
            onClick={() => handleOpenPayModal(record)}
            className="!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold text-xs whitespace-nowrap"
          >
            Chuyển khoản
          </Button>
        );
      },
    },
  ];

  if (!mounted || !isAuthenticated || user?.role !== 'ADMIN') {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div className="h-screen overflow-hidden bg-[#F8F9FA] flex">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader />

        <main className="flex-1 p-6 space-y-6 overflow-y-auto">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold text-[#1E1B2E]">
                Quản lý giải ngân (Payout)
              </h1>
              <p className="text-xs text-[#6E6A8A] mt-1">
                Lệnh chi khi đơn hoàn tất: tiền cho khách chi ngay, tiền cho nhà vườn chi sau thời gian chờ khiếu nại
                (xem cột Ngày đủ điều kiện).
                Tiền chuyển dư và tiền chưa khớp được hoàn cũng hiện ở đây, chi ngay.
              </p>
            </div>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => fetchDisbursements(statusFilter)}
              className="!rounded-xl !border-[#ECE7FA] text-[#6027D2] font-semibold"
            >
              Làm mới
            </Button>
          </div>

          {/* Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-[#ECE7FA] flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-[#F3EFFF] text-[#6027D2] flex items-center justify-center text-xl">
                <DollarOutlined />
              </div>
              <div>
                <p className="text-xs text-[#6E6A8A]">Tổng lệnh chi (theo bộ lọc)</p>
                <p className="text-xl font-extrabold text-[#1E1B2E]">{visibleItems.length}</p>
              </div>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-[#ECE7FA] flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-[#FEF3C7] text-[#D97706] flex items-center justify-center text-xl">
                <ClockCircleOutlined />
              </div>
              <div>
                <p className="text-xs text-[#6E6A8A]">Chi được ngay (theo bộ lọc)</p>
                <p className="text-xl font-extrabold text-[#D97706]">{readyCount}</p>
              </div>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-[#ECE7FA] flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-[#ECFDF5] text-[#059669] flex items-center justify-center text-xl">
                <CheckCircleOutlined />
              </div>
              <div>
                <p className="text-xs text-[#6E6A8A]">Đã chuyển (theo bộ lọc)</p>
                <p className="text-xl font-extrabold text-[#059669]">{paidCount}</p>
              </div>
            </div>
          </div>

          {/* Tìm, lọc, sắp xếp & bảng */}
          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-5 shadow-xs flex flex-col gap-4">
            <AdminSearchBar
              query={query}
              onQueryChange={(v) => {
                setQuery(v);
                setPage(1);
              }}
              placeholder="Tìm theo mã đơn, mã lệnh chi, tên người nhận, số tài khoản"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Segmented
                value={statusFilter}
                onChange={(val) => {
                  setPage(1);
                  setStatusFilter(val as FilterStatus);
                }}
                options={[
                  { label: 'Tất cả', value: 'ALL' },
                  { label: 'Chờ chuyển khoản', value: 'PENDING' },
                  { label: 'Đã chuyển', value: 'PAID' },
                ]}
                className="!bg-[#F6F4FC] font-semibold text-xs"
              />
              {hasFilter && (
                <Button
                  onClick={resetFilters}
                  className="!rounded-xl !border-dashed !border-[#DDD6FE] !text-[#6027D2] !text-xs !font-semibold"
                >
                  Về mặc định
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-[#ECE7FA]">
              {(
                [
                  {
                    id: 'disb-recipient',
                    label: 'Người nhận',
                    value: recipientFilter,
                    options: RECIPIENT_FILTER_OPTIONS,
                    onChange: (v: string) => setRecipientFilter(v as '' | Recipient),
                  },
                  {
                    id: 'disb-stage',
                    label: 'Tình trạng',
                    value: stageFilter,
                    options: STAGE_FILTER_OPTIONS,
                    onChange: (v: string) => setStageFilter(v as StageFilter),
                  },
                  {
                    id: 'disb-type',
                    label: 'Loại lệnh',
                    value: typeFilter,
                    options: TYPE_FILTER_OPTIONS,
                    onChange: (v: string) => setTypeFilter(v as '' | DisbursementType),
                  },
                ] as const
              ).map((f) => (
                <div key={f.id} className="flex flex-col gap-1 min-w-0">
                  <label htmlFor={f.id} className="text-[11px] font-bold uppercase tracking-wide text-[#6E6A8A]">
                    {f.label}
                  </label>
                  <Select
                    id={f.id}
                    value={f.value}
                    options={[...f.options]}
                    onChange={(v) => {
                      f.onChange(v);
                      setPage(1);
                    }}
                    popupMatchSelectWidth={false}
                    className="w-full"
                  />
                </div>
              ))}
            </div>

            <Table
              rowKey="id"
              columns={columns}
              dataSource={visibleItems}
              loading={loading}
              scroll={{ x: 980 }}
              pagination={{
                current: page,
                pageSize: limit,
                total: visibleItems.length,
                onChange: (p) => setPage(p),
                showSizeChanger: false,
                showTotal: (t) => `${t} lệnh chi`,
              }}
              locale={{
                emptyText:
                  items.length && !visibleItems.length
                    ? 'Không có lệnh chi nào khớp điều kiện. Bấm “Về mặc định” để xem lại tất cả.'
                    : 'Chưa có lệnh giải ngân nào.',
              }}
            />
          </div>
        </main>
      </div>

      {/* Confirm Paid Modal */}
      <Modal
        title={
          <span className="font-bold text-[#1E1B2E]">
            Chuyển khoản — {selectedItem ? orderLabelOf(selectedItem) : ''}
          </span>
        }
        open={payModalOpen}
        onCancel={() => !submitting && setPayModalOpen(false)}
        onOk={handleConfirmPaid}
        okText="Xác nhận đã chuyển"
        cancelText="Hủy"
        confirmLoading={submitting}
        okButtonProps={{
          className: '!bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !rounded-xl',
        }}
        cancelButtonProps={{ className: '!rounded-xl' }}
        centered
      >
        {selectedItem && (
          <div className="flex flex-col gap-4 pt-2">
            <div className="p-3.5 rounded-xl bg-[#FAF8FE] border border-[#ECE7FA] text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-[#6E6A8A]">Loại lệnh chi:</span>
                <span className="font-semibold text-[#1E1B2E]">
                  {TYPE_LABELS[selectedItem.type] ?? selectedItem.type}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#6E6A8A]">
                  {RECIPIENT_LABELS[recipientOf(selectedItem)]} nhận:
                </span>
                <span className="font-bold text-[#1E1B2E]">{recipientNameOf(selectedItem)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#6E6A8A]">Số tiền:</span>
                <span className="font-extrabold text-[#6027D2]">
                  {Number(selectedItem.amount || 0).toLocaleString('vi-VN')} VNĐ
                </span>
              </div>
              {selectedItem.bank && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#6E6A8A] shrink-0">Tài khoản nhận:</span>
                  <span className="font-semibold text-[#1E1B2E] text-right">
                    {selectedItem.bank.bankName} · {selectedItem.bank.bankAccount} (
                    {selectedItem.bank.bankHolder})
                  </span>
                </div>
              )}
              {selectedItem.payoutCode && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#6E6A8A] shrink-0">Mã lệnh chi:</span>
                  <span className="font-mono font-bold text-[#6027D2] text-right">
                    {selectedItem.payoutCode}
                  </span>
                </div>
              )}
              {selectedItem.transferContent && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#ECE7FA]">
                  <span className="text-[#6E6A8A] shrink-0">Nội dung CK:</span>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-mono font-bold text-[#1E1B2E] truncate">
                      {selectedItem.transferContent}
                    </span>
                    <Button
                      size="small"
                      type="text"
                      icon={<CopyOutlined />}
                      onClick={() => {
                        navigator.clipboard?.writeText(selectedItem.transferContent || '');
                        message.success('Đã sao chép nội dung chuyển khoản');
                      }}
                      className="!px-1.5 !h-6 !text-[#6027D2]"
                    />
                  </div>
                </div>
              )}
            </div>
            {/* Chỉ hiện khi đang chờ SePay báo tiền ra cho lệnh này (trạng thái thật, không phải hướng dẫn). */}
            {selectedItem.transferContent && watchedId && (
              <div
                className="flex items-center gap-2 text-[11px] font-semibold text-emerald-800"
                role="status"
                aria-live="polite"
              >
                <Spin size="small" />
                Đang chờ ngân hàng xác nhận… Trang tự cập nhật, không cần tải lại.
              </div>
            )}

            {(() => {
              const qr = resolveDisbursementQr(selectedItem, banks);
              const bank = selectedItem.bank;
              if (qr.missingReason && bank) {
                return (
                  <div
                    role="note"
                    className="p-3.5 rounded-xl border border-dashed border-[#D9C7A6] bg-[#FFFBF2] text-[#5A3B06] text-xs leading-relaxed flex gap-2.5"
                  >
                    <InfoCircleOutlined className="text-[#B26A00] text-base mt-0.5 shrink-0" />
                    <div className="flex flex-col gap-1.5">
                      <b>Chưa tạo được mã VietQR cho lệnh này</b>
                      <span>{qr.missingReason} Vui lòng chuyển khoản tay theo số tài khoản ở trên.</span>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono bg-white border border-[#EAD9B8] rounded-md px-2 py-1">
                          {bank.bankAccount}
                        </span>
                        <Button
                          size="small"
                          icon={<CopyOutlined />}
                          onClick={() => handleCopyAccount(bank.bankAccount)}
                          className="!rounded-lg !text-xs !text-[#6027D2] !border-[#DDD6FE]"
                        >
                          Sao chép số TK
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              }
              if (!qr.url) return null;
              return (
                <div className="rounded-xl bg-white border border-[#DDD6FE] overflow-hidden">
                  {qr.guessedBank && bank && (
                    <div
                      role="note"
                      className="px-3.5 py-2.5 bg-[#FFF7E6] border-b border-[#F5D39A] text-[#5A3B06] text-xs leading-relaxed flex gap-2.5"
                    >
                      <WarningOutlined className="text-[#B26A00] text-base mt-0.5 shrink-0" />
                      <div>
                        <b>Mã QR này do hệ thống đoán ngân hàng theo tên.</b>
                        <br />
                        Lệnh chi cũ không lưu mã ngân hàng, nên &quot;{bank.bankName}&quot; được hiểu là{' '}
                        <b>
                          {qr.guessedBank.shortName} (BIN {qr.guessedBank.bin})
                        </b>
                        . Khi quét, kiểm tra app ngân hàng hiện đúng{' '}
                        <b>
                          {qr.guessedBank.shortName} · {bank.bankHolder}
                        </b>{' '}
                        rồi mới chuyển.
                      </div>
                    </div>
                  )}
                  <div className="p-3.5 flex flex-col items-center text-center gap-2">
                    <div className="text-xs font-semibold text-[#6027D2]">
                      Quét mã VietQR để chuyển khoản nhanh
                    </div>
                    <img
                      src={qr.url}
                      alt="Mã VietQR chuyển khoản lệnh chi"
                      className="w-56 max-w-full rounded-lg border border-gray-100"
                    />
                    <div className="text-[11px] text-[#6E6A8A]">
                      Đã điền sẵn số tài khoản, số tiền và nội dung chuyển khoản. Chuyển xong, ngân hàng tự xác nhận trong
                      khoảng 15 giây; chỉ nhập mã giao dịch bên dưới nếu chờ lâu mà không thấy.
                    </div>
                  </div>
                </div>
              );
            })()}

            <Form form={form} layout="vertical">
              <div className="text-xs text-[#6E6A8A] -mt-1 mb-3">
                <b className="text-[#1E1B2E]">Xác nhận tay (dự phòng)</b> — chỉ dùng khi đã chuyển mà ngân hàng chưa tự
                xác nhận, hoặc đã chuyển không theo nội dung ở trên.
              </div>
              <Form.Item
                name="transferCode"
                label="Mã giao dịch chuyển khoản ngân hàng"
                rules={[
                  { required: true, message: 'Vui lòng nhập mã giao dịch ngân hàng' },
                  { max: 100, message: 'Tối đa 100 ký tự' },
                ]}
              >
                <Input placeholder="Ví dụ: FT26317123456" className="!rounded-xl" />
              </Form.Item>
              <Form.Item
                name="note"
                label="Ghi chú (tuỳ chọn)"
                rules={[{ max: 1000, message: 'Tối đa 1000 ký tự' }]}
              >
                <Input.TextArea
                  rows={2}
                  placeholder="Ví dụ: Chuyển qua MBBank lúc 10:15"
                  className="!rounded-xl"
                />
              </Form.Item>

              {/* Tải ảnh biên lai */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-[#1E1B2E] block">
                  Ảnh biên lai ngân hàng (tuỳ chọn, tối đa 5 MB)
                </label>
                {receiptUrl ? (
                  <div className="relative inline-block">
                    <img
                      src={receiptUrl}
                      alt="Biên lai chuyển khoản"
                      className="w-24 h-24 rounded-xl object-cover border border-[#DDD6FE]"
                    />
                    <button
                      type="button"
                      onClick={() => setReceiptUrl(null)}
                      className="absolute -top-1.5 -right-1.5 bg-rose-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs shadow-sm hover:bg-rose-600"
                    >
                      ×
                    </button>
                  </div>
                ) : (
                  <label className="w-full h-16 rounded-xl border border-dashed border-[#DDD6FE] text-[#6027D2] bg-[#FAF8FE] hover:bg-[#F3EFFF] cursor-pointer flex items-center justify-center gap-2 text-xs font-semibold transition-colors">
                    <UploadOutlined className="text-base" />
                    <span>{uploadingReceipt ? 'Đang tải ảnh...' : 'Tải lên ảnh biên lai'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={handleUploadReceipt}
                      disabled={uploadingReceipt}
                    />
                  </label>
                )}
              </div>
            </Form>
          </div>
        )}
      </Modal>
    </div>
  );
}

