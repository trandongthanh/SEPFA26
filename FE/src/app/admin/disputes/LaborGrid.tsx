'use client';

import React from 'react';
import type { LaborGap, LaborView } from '@/lib/admin.api';
import { formatVnd } from './dispute-ui';

/**
 * Lịch ô công chăm (BE 0d061a8): mỗi cây × mỗi ngày một ô. Xanh = được trả công, đỏ = vườn bỏ báo cáo kỳ
 * (gạch mọi cây), cam = phản ánh báo cáo kỳ thành lỗi vườn (chỉ gạch đúng cây), xám = chưa tới / sau lúc dừng.
 */
const cellTone = (day: number, usedDays: number, gaps: LaborGap[]) => {
  if (day > usedDays) return 'bg-[#E4E7EC]';
  const g = gaps.find((x) => day >= x.fromDay && day <= x.toDay);
  if (!g) return 'bg-[#12B76A]';
  return g.reason === 'MISSED_REPORT' ? 'bg-[#D92D20]' : 'bg-[#F79009]';
};

const gapText = (g: LaborGap) =>
  `Ngày ${g.fromDay === g.toDay ? g.fromDay : `${g.fromDay}–${g.toDay}`}: ${
    g.reason === 'MISSED_REPORT' ? `bỏ báo cáo kỳ ${g.periodIndex}` : `phản ánh kỳ ${g.periodIndex} là lỗi vườn`
  }`;

const LEGEND: [string, string][] = [
  ['bg-[#12B76A]', 'Được trả'],
  ['bg-[#D92D20]', 'Bỏ báo cáo'],
  ['bg-[#F79009]', 'Lỗi vườn'],
  ['bg-[#E4E7EC]', 'Chưa tới'],
];

const LaborGrid: React.FC<{ labor: LaborView; names: Record<string, string>; pendingFeedback?: boolean; orderId?: string }> = ({
  labor,
  names,
  pendingFeedback,
  orderId,
}) => (
  <div className="mt-3 rounded-xl border border-[#ECE7FA] px-3 py-2.5 flex flex-col gap-2.5 text-xs">
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <span className="font-bold text-[#4E1BA8] whitespace-nowrap">Công chăm theo ngày</span>
      <span className="text-[#8B86A4] whitespace-nowrap">
        Đã chăm {labor.usedDays} / {labor.durationDays} ngày
      </span>
    </div>
    {labor.plants.map((p) => (
      <div key={p.plantId} className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <b className="text-[#1E1B2E]">{names[p.plantId] ?? 'Cây'}</b>
          <span className="tabular-nums whitespace-nowrap">
            <span className={p.unpaidDays ? 'text-[#B42318]' : 'text-[#4B4764]'}>
              {p.paidDays}/{labor.usedDays} ngày
            </span>{' '}
            · <b>{formatVnd(p.usedAmount)}</b>
          </span>
        </div>
        <div
          className="grid gap-[2px]"
          style={{ gridTemplateColumns: `repeat(${Math.min(labor.durationDays, 30)}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: labor.durationDays }, (_, i) => (
            <div
              key={i}
              title={`Ngày ${i + 1}`}
              className={`h-2.5 rounded-[2px] ${cellTone(i + 1, labor.usedDays, p.gaps)}`}
            />
          ))}
        </div>
        {p.gaps.map((g, i) => (
          <span key={i} className="text-[11px] text-[#6E6A8A]">
            {gapText(g)}
          </span>
        ))}
      </div>
    ))}
    <div className="flex items-center justify-between gap-3 flex-wrap border-t border-[#ECE7FA] pt-2">
      <span className="text-[#6E6A8A] whitespace-nowrap">
        Tiền công vườn ({labor.paidPlantDays}/{labor.totalPlantDays} ô)
      </span>
      <b className="text-[#1E1B2E] tabular-nums whitespace-nowrap">{formatVnd(labor.usedAmount)}</b>
    </div>
    <div className="flex gap-3 flex-wrap text-[11px] text-[#6E6A8A]">
      {LEGEND.map(([c, l]) => (
        <span key={l} className="flex items-center gap-1 whitespace-nowrap">
          <span className={`w-2.5 h-2.5 rounded-[2px] ${c}`} />
          {l}
        </span>
      ))}
    </div>
    {/* Còn phản ánh chờ phán → BE tính bảng như vườn lỗi và chặn phân xử (409 CARE_FEEDBACK_PENDING). */}
    {pendingFeedback && (
      <div className="flex items-center justify-between gap-2 flex-wrap rounded-lg bg-[#FFFAEB] px-2.5 py-2">
        <span className="text-[11px] font-semibold text-[#B54708] whitespace-nowrap">Còn phản ánh chờ phán</span>
        {orderId && (
          <a href={`/admin/care-feedbacks/${orderId}`} className="text-[11px] font-bold text-[#6027D2] whitespace-nowrap">
            Phán trước →
          </a>
        )}
      </div>
    )}
  </div>
);

export default LaborGrid;
