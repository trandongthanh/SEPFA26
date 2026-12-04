import React from 'react';
import { Tag } from 'antd';
import dayjs from 'dayjs';
import { getApiErrorCode } from '@/lib/api';

export const fmtDateTime = (value: string | null | undefined) =>
  value ? dayjs(value).format('DD/MM/YYYY HH:mm') : '—';

// Khoảng cách ảnh báo vắng được tính là "ở nhà khách" — khớp BE (ít nhất 1 ảnh ≤ 500 m).
export const ABSENCE_MAX_DISTANCE_M = 500;
export const ABANDON_NOTE_MIN = 10;
export const ABANDON_NOTE_MAX = 500;

// "2 ngày 6 giờ" / "18 giờ" / "35 phút" kể từ mốc `from` tới bây giờ.
export function waitedText(from: string | null | undefined): string {
  if (!from) return '—';
  const minutes = Math.max(0, dayjs().diff(dayjs(from), 'minute'));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`;
  if (hours > 0) return `${hours} giờ`;
  return `${minutes} phút`;
}

// Chờ quá 48 giờ → đỏ, quá 24 giờ → cam.
export function waitedTone(from: string | null | undefined): string {
  if (!from) return 'text-[#1E1B2E]';
  const hours = dayjs().diff(dayjs(from), 'hour');
  if (hours >= 48) return 'text-[#C0262D]';
  if (hours >= 24) return 'text-[#B45309]';
  return 'text-[#1E1B2E]';
}

export function AbsentCountTag({ count }: { count: number }) {
  return (
    <Tag
      color={count >= 2 ? 'error' : 'warning'}
      className="!rounded-md !text-[11px] !font-bold !m-0"
    >
      Vắng {count} lần
    </Tag>
  );
}

export function EarlyReturnTag() {
  return (
    <Tag color="purple" className="!rounded-md !text-[10px] !m-0">
      Lấy cây về sớm
    </Tag>
  );
}

// Mã lỗi BE (order-abandon.service) → câu dễ hiểu cho admin.
const ABANDON_ERROR_MESSAGES: Record<string, string> = {
  ORDER_NOT_FOUND: 'Không tìm thấy đơn này.',
  INVALID_STATE_TRANSITION:
    'Đơn không còn ở trạng thái đang chăm (có thể vườn vừa trả cây xong). Hãy tải lại trang.',
  ABANDON_NOT_ALLOWED:
    'Đơn không còn đủ điều kiện chốt bỏ cây (có thể khách vừa chọn giờ giao lại, hoặc đơn đã được chốt). Hãy tải lại trang.',
  ESCROW_BALANCE_INSUFFICIENT:
    'Số dư ký quỹ của đơn không đủ để chia tiền. Hãy báo đội kỹ thuật kiểm tra.',
};

export const toAbandonError = (err: any, fallback: string) => {
  const code = getApiErrorCode(err);
  return (code && ABANDON_ERROR_MESSAGES[code]) || err?.response?.data?.message || fallback;
};

// Các mã này nghĩa là đơn đã đổi ở nơi khác → đóng hộp xác nhận, tải lại hồ sơ.
export const isStaleAbandonError = (err: any) => {
  const code = getApiErrorCode(err);
  return code === 'ABANDON_NOT_ALLOWED' || code === 'INVALID_STATE_TRANSITION';
};
