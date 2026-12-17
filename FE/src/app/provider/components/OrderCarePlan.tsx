'use client';

import React, { useEffect, useState } from 'react';
import { Button, Spin } from 'antd';
import { getOrderCareCalendar, OrderCareCalendar, ddmm, reportStatusView } from '@/lib/order-care-calendar';
import { TaskChip } from './CareCalendarView';

/**
 * Lịch chăm của ĐƠN (GET /orders/:id/care-calendar): hàng kỳ báo cáo + việc sắp tới theo ngày thật.
 * Đơn cũ không có bản chụp gói: BE trả configured=false → chỉ còn hàng kỳ báo cáo.
 */
export default function OrderCarePlan({
  orderId,
  refreshKey,
  fault = false,
}: {
  orderId: string;
  refreshKey?: unknown;
  // Khách chấm dứt do vườn vi phạm → kỳ sau lúc chấm dứt ghi "Do khách chấm dứt" thay "Do khách lấy sớm".
  fault?: boolean;
}) {
  const [cal, setCal] = useState<OrderCareCalendar | null>(null);
  const [error, setError] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    getOrderCareCalendar(orderId)
      .then((c) => alive && setCal(c))
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [orderId, refreshKey]);

  if (error) return null;
  if (!cal) return <div className="py-6 flex justify-center"><Spin size="small" /></div>;

  const periods = cal.days.filter((d) => d.report);
  const todayDay = cal.today?.day ?? null;
  // Ngày có việc, bỏ các ngày sau mốc khách lấy sớm (isCancelled).
  const taskDays = cal.days.filter((d) => d.tasks.length > 0 && !d.isCancelled);
  const upcoming = todayDay === null ? taskDays.slice(0, 5) : taskDays.filter((d) => d.day >= todayDay).slice(0, 5);
  const shown = showAll ? taskDays : upcoming;

  return (
    <div className="space-y-4">
      {/* Kỳ báo cáo */}
      <div>
        <div className="text-xs font-bold text-[#1E1B2E] mb-2">Kỳ báo cáo</div>
        {/* Mỗi kỳ phải nộp gì (BE reportRequirements) — chỉ khi gói có mục cam kết thêm */}
        {cal.reportRequirements?.some((q) => q.source === 'PACKAGE') && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[#6E6A8A] whitespace-nowrap">Mỗi kỳ nộp:</span>
            {cal.reportRequirements.map((q) => (
              <span key={q.code} className={`whitespace-nowrap text-[11px] px-2 py-0.5 rounded-full border ${q.source === 'PACKAGE' ? 'border-[#D9CCF7] bg-[#F7F3FF] text-[#6027D2] font-semibold' : 'border-[#ECE7FA] bg-white text-[#6E6A8A]'}`}>{q.label}</span>
            ))}
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {periods.map((d) => {
            const r = d.report!;
            const v = reportStatusView(r, fault);
            return (
              <div key={d.day} className={`rounded-xl border px-3 py-2 ${r.status === 'OPEN' ? 'border-[#6027D2] bg-[#F7F3FF]' : 'border-[#ECE7FA] bg-white'}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1E1B2E] whitespace-nowrap">Kỳ {r.periodIndex}</span>
                  <span className="text-[11px] text-[#8B86A4] whitespace-nowrap">Ngày {d.day}</span>
                </div>
                <div className="text-[11px] text-[#6E6A8A] whitespace-nowrap">
                  Nộp {r.openDate === r.closeDate ? ddmm(r.openDate) : `${ddmm(r.openDate)} – ${ddmm(r.closeDate)}`}
                </div>
                {r.periodCode && (
                  <div className="text-[11px] text-[#6E6A8A] whitespace-nowrap">
                    Mã kỳ <span className={`font-bold tracking-wider ${r.status === 'OPEN' ? 'text-[#6027D2] text-sm' : 'text-[#1E1B2E]'}`}>{r.periodCode}</span>
                  </div>
                )}
                <div className="mt-1.5 flex items-center gap-1.5 min-w-0" title={v.title}>
                  <span className={`inline-block whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full border ${v.cls}`}>{v.label}</span>
                  {v.note && <span className="text-[11px] text-[#8B86A4] whitespace-nowrap">{v.note}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Việc chăm theo lộ trình (bản chụp gói trong đơn) */}
      {cal.configured ? (
        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-bold text-[#1E1B2E]">
              {showAll ? `Lộ trình ${cal.durationDays} ngày` : todayDay ? `Hôm nay là ngày ${todayDay} · việc sắp tới` : 'Việc những ngày đầu'}
            </div>
            <Button type="link" size="small" onClick={() => setShowAll((v) => !v)} className="!px-0 !text-[#6027D2] !font-semibold !text-xs">
              {showAll ? 'Thu gọn' : 'Xem cả lộ trình'}
            </Button>
          </div>
          <div className={`rounded-xl border border-[#ECE7FA] divide-y divide-[#F3F0FA] ${showAll ? 'max-h-[360px] overflow-y-auto' : ''}`}>
            {shown.map((d) => (
              <div key={d.day} className={`flex items-start gap-3 px-3 py-2 ${d.isToday ? 'bg-[#F7F3FF]' : 'bg-white'} ${d.isPast ? 'opacity-60' : ''}`}>
                <div className="w-24 shrink-0">
                  <div className="text-xs font-bold text-[#1E1B2E] whitespace-nowrap">{d.isToday ? 'Hôm nay' : `Ngày ${d.day}`}</div>
                  <div className="text-[11px] text-[#8B86A4]">{ddmm(d.date)}</div>
                </div>
                <div className="flex-1 min-w-0 space-y-1">
                  {d.tasks.map((t, i) => (
                    <div key={i} className="flex items-start gap-2 min-w-0">
                      <TaskChip category={t.category} />
                      <span className="text-xs text-[#4B4764] min-w-0">{t.detail}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {shown.length === 0 && <div className="px-3 py-3 text-xs text-[#8B86A4]">Không còn việc nào sắp tới.</div>}
          </div>
          {/* BE: câu này phải in kèm lịch (CARE_CALENDAR_NOTE) */}
          <p className="m-0 mt-1.5 text-[11px] text-[#8B86A4]">{cal.note}</p>
        </div>
      ) : (
        <p className="m-0 text-xs text-[#8B86A4]">Đơn đặt trước khi gói có lộ trình chi tiết, nên chỉ có lịch báo cáo.</p>
      )}
    </div>
  );
}
