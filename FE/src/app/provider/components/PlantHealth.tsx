'use client';

import React from 'react';

/** Tình trạng cây sau khi làm dịch vụ thêm — đúng giá trị BE (addon donePlantHealth). */
export type PlantHealth = 'GOOD' | 'AVERAGE' | 'POOR';

const HEALTH: Record<PlantHealth, { label: string; dot: string; tag: string }> = {
  GOOD: { label: 'Tốt', dot: 'bg-[#16A34A]', tag: 'bg-[#ECFDF3] text-[#15803D] border-[#BBF7D0]' },
  AVERAGE: { label: 'Trung bình', dot: 'bg-[#D97706]', tag: 'bg-[#FFF7E6] text-[#B45309] border-[#FDE68A]' },
  POOR: { label: 'Kém', dot: 'bg-[#DC2626]', tag: 'bg-[#FDECEC] text-[#B91C1C] border-[#FECACA]' },
};
const ORDER: PlantHealth[] = ['GOOD', 'AVERAGE', 'POOR'];

/** 3 ô chọn rộng bằng nhau, chữ căn giữa, chấm màu thay emoji. */
export function PlantHealthPicker({
  value,
  onChange,
}: {
  value: PlantHealth | null | undefined;
  onChange: (value: PlantHealth) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Tình trạng cây" className="grid grid-cols-3 gap-2">
      {ORDER.map((key) => {
        const active = value === key;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(key)}
            className={`h-9 flex items-center justify-center gap-2 rounded-xl border text-[13px] font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6027D2] ${
              active
                ? 'border-[#6027D2] bg-[#F3EFFF] text-[#4E1BA8] shadow-[inset_0_0_0_1px_#6027D2]'
                : 'border-[#DDD6FE] bg-white text-[#1E1B2E] hover:border-[#A78BFA]'
            }`}
          >
            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${HEALTH[key].dot}`} aria-hidden />
            {HEALTH[key].label}
          </button>
        );
      })}
    </div>
  );
}

/** Nhãn tình trạng cây đã ghi (danh sách dịch vụ thêm). */
export function PlantHealthTag({ value }: { value: PlantHealth | string | null | undefined }) {
  const cfg = HEALTH[(value as PlantHealth) ?? 'POOR'] ?? HEALTH.POOR;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold ${cfg.tag}`}>
      <span className={`w-2 h-2 rounded-full ${cfg.dot}`} aria-hidden />
      {cfg.label}
    </span>
  );
}
