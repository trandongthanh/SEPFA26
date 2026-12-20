'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ReloadOutlined } from '@ant-design/icons';
import { getApiErrorMessage } from '@/lib/api';
import { App, Button, Spin, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import {
  careFeedbackApi,
  feedbackParts,
  FEEDBACK_OUTCOME,
  type AdminFeedbackFilter,
  type CareFeedback,
} from '@/lib/care-feedback.api';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';
import { judgeablePlants, nearestAdminDue } from './FeedbackJudge';

// Đúng 2 bộ lọc BE có (status=PENDING_ADMIN | SILENT); bỏ trống = mọi phản ánh. BE chưa nhận từ khoá → không có ô tìm.
const TABS: { key: AdminFeedbackFilter | ''; label: string }[] = [
  { key: 'PENDING_ADMIN', label: 'Chờ phán' },
  { key: 'SILENT', label: 'Vườn im lặng' },
  { key: '', label: 'Tất cả' },
];
const LIMIT = 20;

export default function AdminCareFeedbacksPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [mounted, setMounted] = useState(false);
  const [tab, setTab] = useState<AdminFeedbackFilter | ''>('PENDING_ADMIN');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<CareFeedback[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated || user?.role !== 'ADMIN') router.replace('/auth/login');
  }, [mounted, isAuthenticated, user, router]);
  const isAdmin = mounted && isAuthenticated && user?.role === 'ADMIN';

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await careFeedbackApi.adminList({ status: tab || undefined, page, limit: LIMIT });
      setRows(res.data ?? []);
      setTotal(res.total ?? 0);
    } catch (err) {
      message.error(getApiErrorMessage(err) || 'Không thể tải danh sách phản ánh.');
    } finally {
      setLoading(false);
    }
  }, [tab, page, message]);

  const fetchCounts = useCallback(() => {
    Promise.all(
      TABS.map((t) =>
        careFeedbackApi
          .adminList({ status: t.key || undefined, page: 1, limit: 1 })
          .then((r) => [t.key, r.total ?? 0] as const)
          .catch(() => [t.key, undefined] as const)
      )
    ).then((x) => setCounts(Object.fromEntries(x.filter(([, n]) => n !== undefined)) as Record<string, number>));
  }, []);

  useEffect(() => {
    if (isAdmin) fetchList();
  }, [isAdmin, fetchList]);
  useEffect(() => {
    if (isAdmin) fetchCounts();
  }, [isAdmin, fetchCounts]);

  const openDetail = (r: CareFeedback) =>
    router.push(`/admin/care-feedbacks/${r.serviceOrderId}${r.orderCode ? `?code=${encodeURIComponent(r.orderCode)}` : ''}`);

  const columns: ColumnsType<CareFeedback> = [
    {
      title: 'Mã đơn',
      key: 'code',
      render: (_, r) => <span className="font-bold text-[#6027D2] font-mono text-xs whitespace-nowrap">#{r.orderCode}</span>,
    },
    {
      title: 'Kỳ',
      key: 'period',
      render: (_, r) => (
        <Tag color="purple" className="!font-bold !m-0">
          Kỳ {r.periodIndex}
        </Tag>
      ),
    },
    {
      title: 'Cây bị phản ánh',
      key: 'plants',
      render: (_, r) => (
        <div className="flex flex-col gap-1 text-xs">
          {r.plants.map((p) => (
            <div key={p.plantId} className="flex items-center gap-2 whitespace-nowrap">
              <span>
                <b>{p.plantName ?? 'Cây'}</b> · {feedbackParts(p.parts)}
              </span>
              <Tag color={FEEDBACK_OUTCOME[p.outcome].color} className="!m-0 !rounded-md !text-[10px]">
                {FEEDBACK_OUTCOME[p.outcome].label}
              </Tag>
            </div>
          ))}
        </div>
      ),
    },
    {
      title: 'Khách gửi',
      key: 'createdAt',
      render: (_, r) => <span className="text-xs whitespace-nowrap">{dayjs(r.createdAt).format('HH:mm DD/MM')}</span>,
    },
    {
      title: 'Vườn trả lời',
      key: 'reply',
      render: (_, r) =>
        r.silent ? (
          <span className="text-xs font-semibold text-[#B42318] whitespace-nowrap">Im lặng quá hạn</span>
        ) : r.awaitingReply ? (
          <span className="text-xs text-[#B54708] whitespace-nowrap">Đang chờ vườn</span>
        ) : (
          <span className="text-xs whitespace-nowrap">{r.repliedAt ? dayjs(r.repliedAt).format('HH:mm DD/MM') : '—'}</span>
        ),
    },
    {
      title: 'Hạn Admin',
      key: 'due',
      render: (_, r) => {
        const due = nearestAdminDue(r);
        if (!due) return <span className="text-xs text-[#8B86A4]">—</span>;
        const h = Math.ceil((new Date(due).getTime() - Date.now()) / 3600e3);
        if (h <= 0) return <span className="text-xs font-semibold text-[#B42318] whitespace-nowrap">Quá hạn</span>;
        return (
          <span className={`text-xs font-semibold whitespace-nowrap ${h <= 24 ? 'text-[#B42318]' : 'text-[#B54708]'}`}>
            còn {h} giờ
          </span>
        );
      },
    },
    {
      title: 'Thao tác',
      key: 'action',
      align: 'right',
      render: (_, r) => (
        <Button
          size="small"
          type="primary"
          onClick={(e) => {
            e.stopPropagation();
            openDetail(r);
          }}
          className="!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold text-xs"
        >
          {judgeablePlants(r).length > 0 ? 'Phán' : 'Xem'}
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
            <h1 className="text-2xl font-bold text-[#1E1B2E]">Phản ánh báo cáo kỳ</h1>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => {
                fetchList();
                fetchCounts();
              }}
              className="!rounded-xl !border-[#ECE7FA] text-[#6027D2] font-semibold"
            >
              Làm mới
            </Button>
          </div>

          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-5 shadow-xs flex flex-col gap-4">
            <div className="flex gap-2 flex-wrap">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setTab(t.key);
                    setPage(1);
                  }}
                  className={`px-3.5 h-9 rounded-xl text-sm font-semibold whitespace-nowrap border ${tab === t.key ? 'bg-[#6027D2] text-white border-[#6027D2]' : 'bg-white text-[#4B4764] border-[#ECE7FA]'}`}
                >
                  {t.label}
                  {counts[t.key] !== undefined && <span className="ml-1.5 opacity-80">{counts[t.key]}</span>}
                </button>
              ))}
            </div>
            <Table
              rowKey="id"
              columns={columns}
              dataSource={rows}
              loading={loading}
              scroll={{ x: 900 }}
              rowClassName={() => 'cursor-pointer'}
              onRow={(r) => ({ onClick: () => openDetail(r) })}
              pagination={{
                current: page,
                pageSize: LIMIT,
                total,
                onChange: (p) => setPage(p),
                showSizeChanger: false,
                showTotal: (t) => `${t} phản ánh`,
              }}
              locale={{
                emptyText:
                  tab === 'PENDING_ADMIN'
                    ? 'Không có phản ánh nào chờ phán.'
                    : tab === 'SILENT'
                      ? 'Không có phản ánh nào vườn im lặng.'
                      : 'Chưa có phản ánh nào.',
              }}
            />
          </div>
        </main>
      </div>
    </div>
  );
}
