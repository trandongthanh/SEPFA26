'use client';

import React from 'react';
import { CARE_TASK_LABELS, CareCalendarDay } from '@/lib/care-plan';

// Màu theo nhóm việc (BE: FE gắn icon/màu theo nhóm)
export const TASK_COLORS: Record<string, string> = {
  WATERING: 'bg-sky-50 text-sky-700 border-sky-200',
  FERTILIZING: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  SPRAYING: 'bg-amber-50 text-amber-700 border-amber-200',
  INSPECTION: 'bg-slate-50 text-slate-700 border-slate-200',
  REPOTTING: 'bg-orange-50 text-orange-700 border-orange-200',
  PRUNING: 'bg-rose-50 text-rose-700 border-rose-200',
  OTHER: 'bg-violet-50 text-violet-700 border-violet-200',
};

export function TaskChip({ category }: { category: string }) {
  return (
    <span className={`inline-block whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full border ${TASK_COLORS[category] ?? TASK_COLORS.OTHER}`}>
      {CARE_TASK_LABELS[category as keyof typeof CARE_TASK_LABELS] ?? category}
    </span>
  );
}

/**
 * Lịch dự kiến của GÓI (chưa có ngày thật): đủ từ ngày 1 tới ngày cuối gói — ngày không có việc vẫn hiện
 * (ghi mờ) để thấy rõ nhịp lặp, ví dụ tưới cách ngày. Dữ liệu từng ngày y như BE trả.
 */
export default function CareCalendarView({
  days: taskDays,
  durationDays,
  note,
  maxHeight = 320,
}: {
  days: CareCalendarDay[];
  durationDays: number;
  note?: string;
  maxHeight?: number;
}) {
  if (taskDays.length === 0) {
    return <div className="text-xs text-[#8B86A4] py-4 text-center">Chưa có việc nào trong lộ trình.</div>;
  }
  const byDay = new Map(taskDays.map((d) => [d.day, d]));
  const days: CareCalendarDay[] = Array.from(
    { length: Math.max(durationDays, 1) },
    (_, i) => byDay.get(i + 1) ?? { day: i + 1, isReportDay: false, tasks: [] },
  );
  return (
    <div className="space-y-2">
      <div className="overflow-y-auto rounded-xl border border-[#ECE7FA] divide-y divide-[#F3F0FA]" style={{ maxHeight }}>
        {days.map((d) => {
          const empty = d.tasks.length === 0 && !d.isReportDay;
          return (
          <div key={d.day} className="flex items-start gap-3 px-3 py-2 bg-white">
            <div className={`w-16 shrink-0 text-xs pt-0.5 whitespace-nowrap ${empty ? 'font-semibold text-[#B4AFC8]' : 'font-bold text-[#1E1B2E]'}`}>Ngày {d.day}</div>
            <div className="flex-1 min-w-0 flex flex-wrap gap-1.5 items-center">
              {empty && <span className="text-[11.5px] text-[#B4AFC8] pt-0.5">Không có việc</span>}
              {d.tasks.map((t, i) => (
                <span key={i} className="inline-flex items-center gap-1.5 min-w-0" title={t.detail}>
                  <TaskChip category={t.category} />
                </span>
              ))}
              {d.isReportDay && (
                <span className="inline-block whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#6027D2] text-white">
                  Báo cáo kỳ
                </span>
              )}
            </div>
          </div>
          );
        })}
      </div>
      {note && <p className="m-0 text-[11px] text-[#8B86A4]">{note}</p>}
    </div>
  );
}
