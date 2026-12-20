import { apiClient } from '../config/api';

/**
 * Phản ánh báo cáo kỳ (BE 76b5603) — phía khách:
 *  - POST /care-reports/:reportId/feedback: chỉ báo cáo MỚI NHẤT, trong 48 giờ sau lúc vườn nộp, đơn đang chăm, chưa
 *    bấm lấy về; mỗi báo cáo 1 phản ánh, mỗi đơn tối đa 3; còn phản ánh chờ vườn trả lời thì chưa gửi cái mới.
 *  - GET /orders/:orderId/care-report-feedbacks: mọi phản ánh của đơn (cũ trước).
 */
export type FeedbackPart = 'LEAF' | 'STEM' | 'ROOT';
export type FeedbackOutcome = 'PENDING_REPLY' | 'NO_DEDUCTION' | 'FAULT' | 'PENDING_ADMIN' | 'NOT_FAULT';

export interface CareFeedback {
  id: string;
  serviceOrderId: string;
  careReportId: string;
  periodIndex: number;
  note: string | null;
  createdAt: string;
  replyDueAt: string;
  repliedAt: string | null;
  replyNote: string | null;
  awaitingReply: boolean;
  silent: boolean;
  photos: { id: string; evidenceType: string; photoUrl: string; caption: string | null }[];
  plants: {
    plantId: string;
    plantName: string | null;
    parts: FeedbackPart[];
    inScope: boolean;
    appealed: boolean;
    outcome: FeedbackOutcome;
    faultAt: string | null;
    exitRightUntil: string | null;
    periodFromDay: number;
    periodToDay: number;
    adminDueAt: string | null;
    resolvedAt: string | null;
    adminNote: string | null;
  }[];
}

// BE feedback.rules: khách có 48 giờ sau lúc vườn nộp; mỗi đơn tối đa 3 phản ánh.
export const FEEDBACK_WINDOW_MS = 48 * 3600_000;
export const FEEDBACK_MAX_PER_ORDER = 3;

export const careFeedbackService = {
  listForOrder: async (orderId: string): Promise<CareFeedback[]> => {
    const res = await apiClient.get<CareFeedback[]>(`/orders/${orderId}/care-report-feedbacks`);
    return Array.isArray(res.data) ? res.data : [];
  },
  create: async (reportId: string, body: { plants: { plantId: string; parts: FeedbackPart[] }[]; note?: string }) => {
    const res = await apiClient.post<CareFeedback>(`/care-reports/${reportId}/feedback`, body);
    return res.data;
  },
};
