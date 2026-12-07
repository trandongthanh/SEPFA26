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

/** Lịch dự kiến của GÓI (chưa có ngày thật): mỗi dòng = 1 ngày có việc / ngày báo cáo. */
export default function CareCalendarView({ days, note, maxHeight = 320 }: { days: CareCalendarDay[]; note?: string; maxHeight?: number }) {
  if (days.length === 0) {
    return <div className="text-xs text-[#8B86A4] py-4 text-center">Chưa có việc nào trong lộ trình.</div>;
  }
  return (
    <div className="space-y-2">
      <div className="overflow-y-auto rounded-xl border border-[#ECE7FA] divide-y divide-[#F3F0FA]" style={{ maxHeight }}>
        {days.map((d) => (
          <div key={d.day} className="flex items-start gap-3 px-3 py-2 bg-white">
            <div className="w-16 shrink-0 text-xs font-bold text-[#1E1B2E] pt-0.5">Ngày {d.day}</div>
            <div className="flex-1 min-w-0 flex flex-wrap gap-1.5 items-center">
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
        ))}
      </div>
      {note && <p className="m-0 text-[11px] text-[#8B86A4]">{note}</p>}
    </div>
  );
}
