'use client';

import React from 'react';
import { Image, Tag } from 'antd';
import dayjs from 'dayjs';
import {
  FEEDBACK_EVIDENCE_LABEL,
  FEEDBACK_OUTCOME,
  feedbackParts,
  groupReplyPhotos,
  type CareFeedback,
} from '@/lib/care-feedback.api';

export const fmtFeedbackTime = (iso: string | null | undefined) => (iso ? dayjs(iso).format('HH:mm DD/MM/YYYY') : '—');

/** "còn N giờ" tới mốc `iso` (đã qua → 0). */
export const hoursLeftText = (iso: string) =>
  `còn ${Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 3600e3))} giờ`;

/** Từng cây bị phản ánh: tên · bộ phận · nhãn kết quả. */
export const FeedbackPlantRows: React.FC<{ fb: CareFeedback }> = ({ fb }) => (
  <div className="flex flex-col gap-1.5">
    {fb.plants.map((r) => (
      <div key={r.plantId} className="flex items-center justify-between gap-3 text-xs">
        <span className="text-[#1E1B2E] min-w-0">
          <b>{r.plantName ?? 'Cây'}</b> · {feedbackParts(r.parts)}
          {r.inScope && <span className="text-[#8B86A4]"> · có trong cờ lúc nhận</span>}
        </span>
        <Tag color={FEEDBACK_OUTCOME[r.outcome].color} className="!m-0 !rounded-md !font-semibold shrink-0">
          {FEEDBACK_OUTCOME[r.outcome].label}
        </Tag>
      </div>
    ))}
  </div>
);

/** Ảnh vườn trả lời, xếp theo cây (đọc chú thích "Tên cây · Bộ phận" — quy ước FE). */
export const FeedbackReplyPhotos: React.FC<{ fb: CareFeedback }> = ({ fb }) => {
  const groups = groupReplyPhotos(fb);
  if (groups.length === 0) return null;
  return (
    <Image.PreviewGroup>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {groups.map((g) => (
          <div key={g.key} className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-[#4B4764] whitespace-nowrap">{g.name}</span>
            <div className="flex flex-wrap gap-2">
              {g.list.map((p) => (
                <div key={p.id} className="flex flex-col items-center gap-0.5">
                  <Image src={p.photoUrl} alt="" width={64} height={64} className="!rounded-lg object-cover border border-[#ECE7FA]" />
                  <span className="text-[10px] text-[#8B86A4]">{FEEDBACK_EVIDENCE_LABEL[p.evidenceType] ?? p.evidenceType}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Image.PreviewGroup>
  );
};
