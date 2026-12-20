'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { getApiErrorMessage } from '@/lib/api';
import { App, Empty, Spin } from 'antd';
import { useAuthStore } from '@/lib/auth.store';
import { careFeedbackApi, type CareFeedback } from '@/lib/care-feedback.api';
import { providerApi, type CareReportItem } from '@/lib/provider.api';
import AdminSidebar from '../../components/AdminSidebar';
import AdminHeader from '../../components/AdminHeader';
import FeedbackJudge from '../FeedbackJudge';

/**
 * Mọi phản ánh của một đơn (GET /orders/:orderId/care-report-feedbacks — Admin được gọi), kèm ảnh báo cáo kỳ
 * (GET /care-reports/:id) để Admin so với ảnh vườn chụp lại. BE chưa có API lấy 1 phản ánh theo id nên mở theo đơn.
 * Danh sách theo đơn không có mã đơn → mã truyền qua ?code= từ trang danh sách.
 */
function Detail() {
  const { orderId } = useParams<{ orderId: string }>();
  const code = useSearchParams()?.get('code') ?? '';
  const router = useRouter();
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [mounted, setMounted] = useState(false);
  const [list, setList] = useState<CareFeedback[] | null>(null);
  const [reports, setReports] = useState<Record<string, CareReportItem | null>>({});

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated || user?.role !== 'ADMIN') router.replace('/auth/login');
  }, [mounted, isAuthenticated, user, router]);
  const isAdmin = mounted && isAuthenticated && user?.role === 'ADMIN';

  const load = useCallback(async () => {
    try {
      const rows = await careFeedbackApi.listForOrder(orderId);
      setList(rows);
      const ids = Array.from(new Set(rows.map((f) => f.careReportId)));
      const entries = await Promise.all(
        ids.map((id) =>
          providerApi
            .getCareReport(id)
            .then((r) => [id, r] as const)
            .catch(() => [id, null] as const)
        )
      );
      setReports(Object.fromEntries(entries));
    } catch (err) {
      setList([]);
      message.error(getApiErrorMessage(err) || 'Không thể tải phản ánh của đơn.');
    }
  }, [orderId, message]);

  useEffect(() => {
    if (isAdmin && orderId) load();
  }, [isAdmin, orderId, load]);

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
        <main className="flex-1 p-6 space-y-5 overflow-y-auto">
          <button
            type="button"
            onClick={() => router.push('/admin/care-feedbacks')}
            className="text-sm text-[#6027D2] font-semibold flex items-center gap-1.5"
          >
            <ArrowLeftOutlined /> Phản ánh báo cáo kỳ
          </button>
          <h1 className="text-2xl font-bold text-[#1E1B2E]">
            {code ? (
              <>
                Đơn <span className="font-mono text-[#6027D2]">#{code}</span>
              </>
            ) : (
              'Phản ánh của đơn'
            )}
          </h1>
          {list === null ? (
            <div className="py-16 flex justify-center">
              <Spin />
            </div>
          ) : list.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#ECE7FA] p-10">
              <Empty description="Đơn này chưa có phản ánh nào." />
            </div>
          ) : (
            list.map((fb) => (
              <div key={fb.id} className="bg-white rounded-2xl border border-[#ECE7FA] p-5 shadow-xs flex flex-col gap-3">
                <h3 className="text-base font-bold text-[#1E1B2E] m-0">Phản ánh kỳ {fb.periodIndex}</h3>
                <FeedbackJudge fb={fb} report={reports[fb.careReportId]} onResolved={load} />
              </div>
            ))
          )}
        </main>
      </div>
    </div>
  );
}

export default function AdminCareFeedbackDetailPage() {
  return (
    <Suspense>
      <Detail />
    </Suspense>
  );
}
