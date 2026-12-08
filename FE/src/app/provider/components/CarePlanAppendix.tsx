'use client';

import React from 'react';
import { FileProtectOutlined } from '@ant-design/icons';
import { CARE_CALENDAR_NOTE, CARE_TASK_LABELS, COMMITTED_METRIC_LABELS, PackageCarePlan } from '@/lib/care-plan';

/**
 * "PHỤ LỤC – LỘ TRÌNH CHĂM SÓC" — vẽ từ contract.carePlan (GET /orders/:id/agreement/contract).
 * Chép đúng thứ tự, tiêu đề và cách ghi của renderCarePlanAppendix trong BE (contract-template.service.ts),
 * để bản FE và bản HTML/PDF của BE giống nhau. Hợp đồng cũ (carePlan = null) → không hiện.
 */
export default function CarePlanAppendix({
  plan,
  title = 'PHỤ LỤC – LỘ TRÌNH CHĂM SÓC',
}: {
  plan: PackageCarePlan | null | undefined;
  title?: string;
}) {
  if (!plan) return null;
  const env = plan.careEnvironment;
  const H = ({ children }: { children: React.ReactNode }) => (
    <div className="font-bold text-[#1E1B2E] mt-3 mb-1.5">{children}</div>
  );
  // BE: danh sách rỗng vẫn hiện mục, ghi "Không có".
  const List = ({ items }: { items: string[] | null | undefined }) =>
    items && items.length ? (
      <ul className="m-0 pl-5 space-y-1 list-disc">
        {items.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    ) : (
      <p className="m-0 italic text-gray-500">Không có</p>
    );
  const cell = 'border border-gray-200 px-3 py-1.5 align-top';

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-bold text-[#6027D2] flex items-center gap-2 m-0">
        <FileProtectOutlined /> {title}
      </h3>
      <div className="p-4 rounded-xl bg-[#FAFAFC] border border-gray-100 text-xs leading-relaxed text-[#2D2A40]">
        <p className="m-0 italic text-gray-500">{CARE_CALENDAR_NOTE}</p>

        <H>1. Lộ trình (ngày 1 = ngày nhận cây; nhận cây từ 12:00 trở đi thì ngày 1 là ngày kế tiếp)</H>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse bg-white">
            <thead>
              <tr className="bg-[#F9F9F9]">
                <th className={`${cell} text-left whitespace-nowrap`}>Việc</th>
                <th className={`${cell} text-left whitespace-nowrap`}>Lặp lại</th>
                <th className={`${cell} text-left`}>Chi tiết</th>
              </tr>
            </thead>
            <tbody>
              {plan.careSchedule.map((t, i) => (
                <tr key={i}>
                  <td className={`${cell} whitespace-nowrap`}>{CARE_TASK_LABELS[t.category] ?? t.category}</td>
                  <td className={`${cell} whitespace-nowrap`}>
                    {t.everyDays === null ? `1 lần – ngày ${t.startDay}` : `Mỗi ${t.everyDays} ngày, từ ngày ${t.startDay}`}
                  </td>
                  <td className={cell}>{t.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <H>2. Gói gồm</H>
        <List items={plan.inclusions} />
        <H>3. Không gồm</H>
        <List items={plan.exclusions} />
        <H>4. Điều kiện nhận cây</H>
        <List items={plan.acceptanceConditions} />

        <H>5. Môi trường cam kết</H>
        <table className="border-collapse bg-white">
          <tbody>
            <tr>
              <td className={`${cell} font-semibold whitespace-nowrap`}>Nhiệt độ</td>
              <td className={`${cell} whitespace-nowrap`}>{env.tempMinC} – {env.tempMaxC} °C</td>
            </tr>
            <tr>
              <td className={`${cell} font-semibold whitespace-nowrap`}>Độ ẩm</td>
              <td className={`${cell} whitespace-nowrap`}>{env.humidityMinPct} – {env.humidityMaxPct} %</td>
            </tr>
            <tr>
              <td className={`${cell} font-semibold whitespace-nowrap`}>Ánh sáng</td>
              <td className={`${cell} whitespace-nowrap`}>
                {env.lightMinLux.toLocaleString('vi-VN')} – {env.lightMaxLux.toLocaleString('vi-VN')} lux
              </td>
            </tr>
          </tbody>
        </table>

        <H>6. Chỉ số sinh trưởng đo trong mỗi báo cáo kỳ</H>
        <List items={plan.committedMetrics.map((m) => COMMITTED_METRIC_LABELS[m] ?? m)} />
        <H>7. Loại lan phù hợp (tham khảo)</H>
        <List items={(plan.suitableSpecies ?? []).map((s) => s.name)} />
      </div>
    </div>
  );
}
