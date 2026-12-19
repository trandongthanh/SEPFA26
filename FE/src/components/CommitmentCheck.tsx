'use client';

import React from 'react';
import { CheckCircleFilled, CheckOutlined, CloseOutlined, ExclamationCircleFilled } from '@ant-design/icons';
import { MONITORING_COMMITMENT_SHORT, MonitoringCommitment } from '@/lib/care-plan';
import type { CommitmentCheckRow } from '@/lib/provider.api';

/**
 * Đối chiếu cam kết của gói trong 1 báo cáo kỳ (BE commitmentCheck) — dùng chung web vườn (Báo cáo) và admin (tranh chấp),
 * cùng kiểu app khách (MOBILE CommitmentCheckBox): mỗi cây một nhóm, tên cây một dòng riêng, mỗi mục một chip
 * ✓ xanh / ✗ đỏ; nhóm "Nước tưới" (plantId = null, pH + EC) xếp cuối; góc phải tổng "Đạt n/n" hoặc "Thiếu n".
 * RISK_FLAG = ảnh cận bộ phận vườn ghi trên cờ rủi ro lúc nhận cây (BE c123795) → chip ghi thêm "· rủi ro".
 * highlightPlantIds: tô đỏ tên cây (admin: cây bị khiếu nại).
 */
export default function CommitmentCheck({
  rows,
  highlightPlantIds,
  className = '',
}: {
  rows: CommitmentCheckRow[];
  highlightPlantIds?: Set<string>;
  className?: string;
}) {
  const label = (r: CommitmentCheckRow) =>
    `${MONITORING_COMMITMENT_SHORT[r.code as MonitoringCommitment] ?? r.code}${r.source === 'RISK_FLAG' ? ' · rủi ro' : ''}`;
  const groups = [...new Map(rows.map((r) => [r.plantId, r.plantName])).entries()]
    .map(([plantId, plantName]) => ({ plantId, name: plantName ?? 'Nước tưới', items: rows.filter((r) => r.plantId === plantId) }))
    .sort((a, b) => Number(a.plantId === null) - Number(b.plantId === null));
  const missed = rows.filter((r) => !r.met).length;

  return (
    <div className={`rounded-xl border border-[#ECE7FA] bg-[#FAF9FE] p-3 ${className}`}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs font-bold text-[#1E1B2E] whitespace-nowrap truncate">Đối chiếu cam kết của gói</span>
        <span
          className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${
            missed === 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
          }`}
        >
          {missed === 0 ? <CheckCircleFilled /> : <ExclamationCircleFilled />}
          {missed === 0 ? `Đạt ${rows.length}/${rows.length}` : `Thiếu ${missed}`}
        </span>
      </div>
      <div className="divide-y divide-[#EEEAF7]">
        {groups.map((g) => (
          <div key={g.plantId ?? 'water'} className="py-2 first:pt-0 last:pb-0">
            <div
              className={`text-xs truncate mb-1.5 ${
                g.plantId && highlightPlantIds?.has(g.plantId) ? 'text-[#C0262D] font-bold' : 'text-[#4B4764] font-semibold'
              }`}
            >
              {g.name}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {g.items.map((r) => (
                <span
                  key={`${r.code}-${r.source ?? 'PACKAGE'}`}
                  title={r.source === 'RISK_FLAG' ? 'Ảnh cận bộ phận ghi trên cờ rủi ro lúc nhận cây' : undefined}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${
                    r.met ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {r.met ? <CheckOutlined className="text-[10px]" /> : <CloseOutlined className="text-[10px]" />}
                  {label(r)}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
