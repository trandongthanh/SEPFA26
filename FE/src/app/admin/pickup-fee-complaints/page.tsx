'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ReloadOutlined } from '@ant-design/icons';
import { App, Button, Segmented, Spin, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import { fetchAllPages, matchesQuery } from '@/lib/admin-list';
import {
  CANCEL_CODE_LABEL,
  COMPLAINT_STATUS,
  pickupFeeComplaintApi,
  type PickupFeeComplaintListItem,
  type PickupFeeComplaintStatus,
} from '@/lib/pickup-fee-complaint.api';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';
import AdminSearchBar from '../components/AdminSearchBar';

type Filter = PickupFeeComplaintStatus | 'ALL';
const vnd = (v: string | number) => `${Number(v || 0).toLocaleString('vi-VN')} VNĐ`;
const at = (iso: string | null) => (iso ? dayjs(iso).format('HH:mm DD/MM/YYYY') : '—');

/** GET /admin/pickup-fee-complaints — BE xếp cũ nhất lên đầu, lọc theo trạng thái. */
export default function AdminPickupFeeComplaintsPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<PickupFeeComplaintListItem[]>([]);
  const [filter, setFilter] = useState<Filter>('OPEN');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted && (!isAuthenticated || user?.role !== 'ADMIN')) router.replace('/auth/login');
  }, [mounted, isAuthenticated, user, router]);
  const isAdmin = mounted && isAuthenticated && user?.role === 'ADMIN';

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await fetchAllPages(
        (p, l) => pickupFeeComplaintApi.list({ status: filter === 'ALL' ? undefined : filter, page: p, limit: l }),
        (row) => row.id,
      );
      setItems(rows);
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không tải được danh sách khiếu nại.');
    } finally {
      setLoading(false);
    }
  }, [filter, message]);

  useEffect(() => {
    if (isAdmin) fetchList();
  }, [isAdmin, fetchList]);

  const visible = useMemo(
    () => items.filter((r) => matchesQuery(query, [r.orderCode, r.customerName, r.providerName])),
    [items, query],
  );

  const columns: ColumnsType<PickupFeeComplaintListItem> = [
    {
      title: 'Mã đơn',
      key: 'orderCode',
      render: (_, r) => <span className="font-bold text-[#6027D2] font-mono text-xs">#{r.orderCode}</span>,
    },
    {
      title: 'Lý do huỷ',
      key: 'cancelCode',
      render: (_, r) => (
        <span className="text-xs whitespace-nowrap">{CANCEL_CODE_LABEL[r.cancelCode ?? ''] ?? r.cancelCode}</span>
      ),
    },
    { title: 'Khách hàng', key: 'customer', render: (_, r) => <span className="text-xs font-semibold">{r.customerName || '—'}</span> },
    { title: 'Nhà vườn', key: 'provider', render: (_, r) => <span className="text-xs">{r.providerName || '—'}</span> },
    {
      title: 'Phí lấy cây',
      key: 'fee',
      align: 'right',
      render: (_, r) => <span className="text-xs font-bold whitespace-nowrap">{vnd(r.pickupFee)}</span>,
    },
    {
      title: 'Khách gửi lúc',
      key: 'createdAt',
      render: (_, r) => <span className="text-xs whitespace-nowrap">{at(r.createdAt)}</span>,
    },
    {
      title: 'Trạng thái',
      key: 'status',
      render: (_, r) => (
        <div className="flex flex-col items-start gap-1">
          <Tag color={COMPLAINT_STATUS[r.status].color} className="!m-0 whitespace-nowrap">
            {COMPLAINT_STATUS[r.status].label}
          </Tag>
          {r.needsManualRefund && (
            <Tag color="volcano" className="!m-0 whitespace-nowrap">
              Hoàn tay cho khách
            </Tag>
          )}
        </div>
      ),
    },
    {
      title: 'Thao tác',
      key: 'action',
      align: 'right',
      render: (_, r) => (
        <Button
          size="small"
          type={r.status === 'OPEN' ? 'primary' : 'default'}
          onClick={(e) => {
            e.stopPropagation();
            router.push(`/admin/pickup-fee-complaints/${r.id}`);
          }}
          className={`!rounded-xl !font-semibold text-xs whitespace-nowrap ${
            r.status === 'OPEN' ? '!bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none' : ''
          }`}
        >
          {r.status === 'OPEN' ? 'So ảnh & phán' : 'Xem'}
        </Button>
      ),
    },
  ];

  if (!isAdmin) {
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
              <h1 className="text-2xl font-bold text-[#1E1B2E]">Khiếu nại phí lấy cây</h1>
              <p className="text-xs text-[#6E6A8A] mt-1 max-w-3xl">
                Khách không đồng ý việc vườn giữ phí lấy cây ở đơn đã huỷ. Tiền được giữ tới khi Admin phán.
              </p>
            </div>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => fetchList()}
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
              placeholder="Tìm theo mã đơn, tên khách, tên nhà vườn"
            />
            <Segmented
              value={filter}
              onChange={(v) => {
                setPage(1);
                setFilter(v as Filter);
              }}
              options={[
                { label: 'Chờ phán', value: 'OPEN' },
                { label: 'Khách đúng', value: 'UPHELD' },
                { label: 'Vườn đúng', value: 'REJECTED' },
                { label: 'Tất cả', value: 'ALL' },
              ]}
              className="!bg-[#F6F4FC] font-semibold text-xs self-start"
            />
            <Table
              rowKey="id"
              columns={columns}
              dataSource={visible}
              loading={loading}
              scroll={{ x: 980 }}
              rowClassName={() => 'cursor-pointer'}
              onRow={(r) => ({ onClick: () => router.push(`/admin/pickup-fee-complaints/${r.id}`) })}
              pagination={{
                current: page,
                pageSize: 10,
                total: visible.length,
                onChange: setPage,
                showSizeChanger: false,
                showTotal: (t) => `${t} khiếu nại`,
              }}
              locale={{ emptyText: 'Không có khiếu nại nào.' }}
            />
          </div>
        </main>
      </div>
    </div>
  );
}
