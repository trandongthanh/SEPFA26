// GET /orders/:id/care-calendar — khớp BE/src/orders/order-care-calendar.ts (PR #108).
import { api } from './api';
import type { CareTaskCategory } from './care-plan';

export type CalendarReportStatus = 'SUBMITTED' | 'OPEN' | 'MISSED' | 'OVERDUE' | 'UPCOMING' | 'CANCELLED';

export interface OrderCareCalendarDay {
  day: number;
  /** YYYY-MM-DD giờ VN; null khi chưa nhận cây. */
  date: string | null;
  isToday: boolean;
  isPast: boolean;
  /** Ngày sau mốc khách lấy cây về sớm. */
  isCancelled: boolean;
  tasks: Array<{ category: CareTaskCategory; detail: string }>;
  report: {
    periodIndex: number;
    status: CalendarReportStatus;
    openDate: string | null;
    closeDate: string | null;
    cancelReason: 'EARLY_RETURN' | 'ORDER_ENDED' | null;
    reportId: string | null;
    submittedAt: string | null;
    isLate: boolean | null;
    /** Mã kỳ 4 số — chỉ kỳ OPEN / SUBMITTED của đơn có luật giám sát. */
    periodCode: string | null;
  } | null;
}

export interface OrderCareCalendar {
  configured: boolean;
  durationDays: number;
  reportFrequencyDays: number;
  note: string;
  startDate: string | null;
  today: { day: number; date: string } | null;
  serviceEndDay: number | null;
  days: OrderCareCalendarDay[];
  /** Mỗi báo cáo kỳ phải nộp gì (BE buildReportRequirements: bộ tối thiểu → mục cam kết → số đo). */
  reportRequirements: ReportRequirement[];
}

export interface ReportRequirement {
  code: string;
  label: string;
  scope: 'PLANT' | 'REPORT';
  source: 'SYSTEM' | 'PACKAGE';
}

export async function getOrderCareCalendar(orderId: string): Promise<OrderCareCalendar> {
  const res = await api.get<OrderCareCalendar>(`/api/v1/orders/${orderId}/care-calendar`);
  return res.data;
}

export const ddmm = (date: string | null) => (date ? `${date.slice(8, 10)}/${date.slice(5, 7)}` : '—');

/** Nhãn + màu trạng thái kỳ báo cáo (câu EARLY_RETURN theo đúng gợi ý của BE). */
// fault = khách chấm dứt do vườn bỏ báo cáo kỳ (earlyReturn.reason PROVIDER_FAULT): BE vẫn trả cancelReason EARLY_RETURN.
export function reportStatusView(
  r: NonNullable<OrderCareCalendarDay['report']>,
  fault = false,
): { label: string; cls: string; note?: string; title?: string } {
  switch (r.status) {
    case 'SUBMITTED':
      return { label: r.isLate ? 'Đã nộp (trễ)' : 'Đã nộp', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    case 'OPEN':
      return { label: 'Đang mở nộp', cls: 'bg-[#6027D2] text-white border-[#6027D2]' };
    case 'MISSED':
      return { label: 'Bỏ lỡ', cls: 'bg-rose-50 text-rose-700 border-rose-200' };
    case 'OVERDUE':
      return { label: 'Quá hạn', cls: 'bg-rose-50 text-rose-700 border-rose-200' };
    case 'CANCELLED':
      // Nhãn ngắn cho vừa ô; câu đầy đủ theo gợi ý BE nằm ở title.
      if (r.cancelReason === 'EARLY_RETURN' && fault)
        return { label: 'Không tính', note: 'Do khách chấm dứt', title: 'Chưa nộp – không tính do khách chấm dứt đơn vì vườn bỏ báo cáo', cls: 'bg-slate-50 text-slate-500 border-slate-200' };
      return r.cancelReason === 'EARLY_RETURN'
        ? { label: 'Không tính', note: 'Do khách lấy sớm', title: 'Chưa nộp – không tính do khách lấy sớm', cls: 'bg-slate-50 text-slate-500 border-slate-200' }
        : { label: 'Không tính', note: 'Đơn đã kết thúc', title: 'Không tính – đơn đã kết thúc trước khi hết hạn nộp', cls: 'bg-slate-50 text-slate-500 border-slate-200' };
    default:
      return { label: 'Sắp tới', cls: 'bg-white text-[#6E6A8A] border-[#E4E0F0]' };
  }
}
