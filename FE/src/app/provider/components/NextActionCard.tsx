'use client';

import React, { useEffect, useState } from 'react';
import { HourglassOutlined, ThunderboltFilled, WarningOutlined } from '@ant-design/icons';
import type { NextAction } from '@/lib/provider.api';

/**
 * Thẻ "Việc của bạn" đầu trang chi tiết đơn của vườn — đọc thẳng BE `nextAction` (order-next-action.ts):
 * câu `message` in to, ô đếm ngược theo `dueAt`, dòng `onTimeout` (quá hạn thì sao).
 * Câu chữ là của BE; FE chỉ thêm nhãn ai làm theo `actor` và giữ "HH:mm dd/MM" trên cùng 1 dòng.
 */

// Người xem là vườn: bên kia = khách.
const ACTOR: Record<NextAction['actor'], { label: string; fg: string; bg: string; border: string }> = {
  YOU: { label: 'Việc của bạn', fg: '#6027D2', bg: '#F1EBFD', border: '#D9C9FA' },
  OTHER_PARTY: { label: 'Việc của khách', fg: '#1D5FB8', bg: '#E8F1FC', border: '#CFE0F7' },
  ADMIN: { label: 'Việc của admin', fg: '#A35A00', bg: '#FFF4E0', border: '#F5DDB0' },
  SYSTEM: { label: 'Hệ thống', fg: '#6B6680', bg: '#F1F0F5', border: '#E4E2EC' },
};

// Giờ + ngày trong câu BE ("03:10 22/12") không bị tách 2 dòng.
const keepTime = (s: string) => s.replace(/(\d{2}:\d{2}) (\d{2}\/\d{2})/g, '$1 $2');

export default function NextActionCard({ na }: { na: NextAction }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!na.dueAt) return;
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [na.dueAt]);

  const a = ACTOR[na.actor] ?? ACTOR.SYSTEM;
  const mine = na.actor === 'YOU';
  const left = na.dueAt ? new Date(na.dueAt).getTime() - now : null;
  let big = '';
  let unit = '';
  if (left !== null && left > 0) {
    const min = Math.ceil(left / 60000);
    if (min >= 1440) {
      big = String(Math.floor(min / 1440));
      unit = 'ngày nữa';
    } else {
      big = `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
      unit = 'giờ : phút còn lại';
    }
  }

  return (
    <div
      className="flex flex-wrap sm:flex-nowrap items-stretch gap-4 sm:gap-5 rounded-2xl border bg-white p-5 shadow-xs"
      style={{ borderColor: mine ? a.border : '#ECE7FA', borderWidth: mine ? 2 : 1 }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold tracking-wider" style={{ color: a.fg }}>
          {mine ? <ThunderboltFilled /> : <HourglassOutlined />}
          <span className="whitespace-nowrap">{a.label.toUpperCase()}</span>
        </div>
        <div className="mt-1.5 text-[18px] font-bold leading-snug text-[#1E1B2E]">{keepTime(na.message)}</div>
        {na.onTimeout && (
          <div className="mt-2 flex items-center gap-1.5 text-[13px] text-[#A35A00]">
            <WarningOutlined />
            <span>{na.onTimeout}</span>
          </div>
        )}
      </div>
      {big && (
        <div
          className="flex w-full sm:w-[150px] shrink-0 flex-col items-center justify-center rounded-xl px-3 py-2 sm:py-0"
          style={{ background: mine ? a.bg : '#F6F4FC' }}
        >
          <div className="text-[30px] font-bold leading-none tabular-nums" style={{ color: mine ? a.fg : '#1E1B2E' }}>
            {big}
          </div>
          <div className="mt-1.5 whitespace-nowrap text-[12px] text-[#6B6680]">{unit}</div>
        </div>
      )}
    </div>
  );
}
