'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ClockCircleOutlined,
  ReloadOutlined,
  RollbackOutlined,
  UserDeleteOutlined,
} from '@ant-design/icons';
import { App, Button, Spin, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useAuthStore } from '@/lib/auth.store';
import { AbandonReviewItem, adminApi } from '@/lib/admin.api';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';
import AdminSearchBar from '../components/AdminSearchBar';
import { fetchAllPages, matchesQuery } from '@/lib/admin-list';
import {
  AbsentCountTag,
  EarlyReturnTag,
  fmtDateTime,
  toAbandonError,
  waitedText,
  waitedTone,
} from './abandon-ui';

export default function AdminAbandonReviewsPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<AbandonReviewItem[]>([]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [limit] = useState(10);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated || user?.role !== 'ADMIN') {
      router.replace('/auth/login');
    }
  }, [mounted, isAuthenticated, user, router]);

  const isAdmin = mounted && isAuthenticated && user?.role === 'ADMIN';

  // BE chưa nhận từ khoá tìm kiếm → tải hết đơn chờ xét (giữ thứ tự BE: chờ lâu nhất lên đầu)
  // rồi tìm, chia trang trên trình duyệt.
  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await fetchAllPages(
        (p, l) => adminApi.listAbandonReviews({ page: p, limit: l }),
        (row) => row.orderId,
      );
      setItems(rows);
    } catch (err: any) {
      message.error(toAbandonError(err, 'Không thể tải danh sách đơn chờ xét.'));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    if (isAdmin) fetchList();
  }, [isAdmin, fetchList]);

  const visibleItems = useMemo(
    () =>
      items.filter((r) =>
        matchesQuery(query, [r.orderCode, r.customer.fullName, r.customer.phone, r.provider.displayName]),
      ),
    [items, query]
  );
  const lastPage = Math.max(1, Math.ceil(visibleItems.length / limit));
  useEffect(() => {
    if (page > lastPage) setPage(lastPage);
  }, [page, lastPage]);

  const openDetail = (orderId: string) => router.push(`/admin/abandon-reviews/${orderId}`);

  const columns: ColumnsType<AbandonReviewItem> = [
    {
      title: 'Mã đơn',
      key: 'orderCode',
      render: (_, record) => (
        <div className="flex flex-col items-start gap-1">
          <span className="font-bold text-[#6027D2] font-mono text-xs">#{record.orderCode}</span>
          {record.isEarlyReturn && <EarlyReturnTag />}
        </div>
      ),
    },
    {
      title: 'Khách hàng',
      key: 'customer',
      render: (_, record) => (
        <div className="text-xs">
          <div className="font-semibold text-[#1E1B2E]">{record.customer.fullName || '—'}</div>
          {record.customer.phone ? (
            <a
              href={`tel:${record.customer.phone}`}
              onClick={(e) => e.stopPropagation()}
              className="text-[#6027D2]"
            >
              {record.customer.phone}
            </a>
          ) : (
            <span className="text-[#6E6A8A]">Chưa có SĐT</span>
          )}
        </div>
      ),
    },
    {
      title: 'Nhà vườn',
      key: 'provider',
      render: (_, record) => (
        <span className="text-xs text-[#1E1B2E]">{record.provider.displayName || '—'}</span>
      ),
    },
    {
      title: 'Số lần vắng',
      key: 'absentCount',
      render: (_, record) => <AbsentCountTag count={record.absentCount} />,
    },
    {
      title: 'Báo vắng gần nhất',
      key: 'absentReportedAt',
      render: (_, record) => (
        <span className="text-xs whitespace-nowrap">{fmtDateTime(record.absentReportedAt)}</span>
      ),
    },
    {
      title: 'Giờ giao lại khách chọn',
      key: 'redeliveryAt',
      render: (_, record) =>
        record.redeliveryAt ? (
          <span className="text-xs whitespace-nowrap">{fmtDateTime(record.redeliveryAt)}</span>
        ) : (
          <span className="text-xs text-[#6E6A8A]">Không chọn (quá 48 giờ)</span>
        ),
    },
    {
      title: 'Chờ xét',
      key: 'waited',
      render: (_, record) => (
        <div className="text-xs whitespace-nowrap">
          <div className={`font-semibold ${waitedTone(record.abandonReviewAt)}`}>
            {waitedText(record.abandonReviewAt)}
          </div>
          <div className="text-[11px] text-[#6E6A8A]">từ {fmtDateTime(record.abandonReviewAt)}</div>
        </div>
      ),
    },
    {
      title: 'Thao tác',
      key: 'action',
      align: 'right',
      render: (_, record) => (
        <Button
          size="small"
          type="primary"
          onClick={(e) => {
            e.stopPropagation();
            openDetail(record.orderId);
          }}
          className="!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold text-xs"
        >
          Xem hồ sơ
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

  // BE xếp đơn vào danh sách lâu nhất lên đầu → dòng đầu là đơn chờ lâu nhất.
  const oldest = items[0]?.abandonReviewAt;
  const statCards = [
    {
      label: 'Đơn chờ xét',
      value: loading ? '—' : String(items.length),
      icon: <UserDeleteOutlined />,
      tone: 'bg-[#FDECEC] text-[#C0262D]',
      valueTone: 'text-[#1E1B2E]',
    },
    {
      label: 'Chờ lâu nhất',
      value: oldest ? waitedText(oldest) : '—',
      icon: <ClockCircleOutlined />,
      tone: 'bg-[#FEF3C7] text-[#D97706]',
      valueTone: oldest ? waitedTone(oldest) : 'text-[#1E1B2E]',
    },
    {
      label: 'Đơn khách lấy cây về sớm',
      value: loading ? '—' : String(items.filter((i) => i.isEarlyReturn).length),
      icon: <RollbackOutlined />,
      tone: 'bg-[#F1EBFF] text-[#6027D2]',
      valueTone: 'text-[#1E1B2E]',
    },
  ];

  return (
    <div className="h-screen overflow-hidden bg-[#F8F9FA] flex">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader />

        <main className="flex-1 p-6 space-y-6 overflow-y-auto">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold text-[#1E1B2E]">Xét khách bỏ cây</h1>
              <p className="text-xs text-[#6E6A8A] mt-1 max-w-3xl">
                Đơn đang ở chặng trả cây mà khách vắng 2 lần, hoặc vắng 1 lần và quá 48 giờ không chọn giờ
                giao lại. Gọi khách trước, nếu vẫn không liên lạc được thì chốt bỏ cây.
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {statCards.map((card) => (
              <div
                key={card.label}
                className="bg-white p-4 rounded-2xl border border-[#ECE7FA] flex items-center gap-3"
              >
                <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-xl ${card.tone}`}>
                  {card.icon}
                </div>
                <div>
                  <p className="text-xs text-[#6E6A8A]">{card.label}</p>
                  <p className={`text-xl font-extrabold ${card.valueTone}`}>{card.value}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-5 shadow-xs flex flex-col gap-4">
            <AdminSearchBar
              query={query}
              onQueryChange={(v) => {
                setQuery(v);
                setPage(1);
              }}
              placeholder="Tìm theo mã đơn, tên hoặc số điện thoại khách, tên nhà vườn"
            />
            <Table
              rowKey="orderId"
              columns={columns}
              dataSource={visibleItems}
              loading={loading}
              scroll={{ x: 980 }}
              rowClassName={() => 'cursor-pointer'}
              onRow={(record) => ({ onClick: () => openDetail(record.orderId) })}
              pagination={{
                current: page,
                pageSize: limit,
                total: visibleItems.length,
                onChange: (p) => setPage(p),
                showSizeChanger: false,
                showTotal: (t) => `${t} đơn`,
              }}
              locale={{
                emptyText: query
                  ? `Không có đơn nào khớp “${query.trim()}”.`
                  : 'Không có đơn nào chờ xét bỏ cây. Đơn sẽ tự vào đây khi khách vắng 2 lần, hoặc vắng 1 lần mà quá 48 giờ chưa chọn giờ giao lại.',
              }}
            />
          </div>
        </main>
      </div>
    </div>
  );
}
