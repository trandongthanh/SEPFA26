import { api } from './api';

/**
 * Phản ánh báo cáo kỳ (BE 76b5603): khách phản ánh cây + bộ phận trong 48 giờ sau lúc vườn nộp báo cáo,
 * vườn trả lời 1 lần trong 48 giờ (giải trình + 1–5 ảnh, tuỳ chọn kháng một số cây lên Admin),
 * Admin phán cây vườn kháng hoặc lật cây bị tính lỗi vì vườn im lặng.
 */
export type FeedbackPart = 'LEAF' | 'STEM' | 'ROOT';
export type FeedbackOutcome = 'PENDING_REPLY' | 'NO_DEDUCTION' | 'FAULT' | 'PENDING_ADMIN' | 'NOT_FAULT';
export type FeedbackEvidenceType = 'OVERVIEW' | 'LEAF' | 'STEM' | 'ROOT' | 'SUBSTRATE';

export interface CareFeedbackPhoto {
  id: string;
  evidenceType: FeedbackEvidenceType;
  photoUrl: string;
  caption: string | null;
}

export interface CareFeedbackPlant {
  plantId: string;
  plantName: string | null;
  parts: FeedbackPart[];
  // Mọi bộ phận phản ánh nằm trong cờ rủi ro lúc nhận cây → không trừ.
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
}

export interface CareFeedback {
  id: string;
  serviceOrderId: string;
  // Chỉ có ở danh sách / kết quả phán của Admin.
  orderCode?: string;
  careReportId: string;
  periodIndex: number;
  note: string | null;
  createdAt: string;
  replyDueAt: string;
  repliedAt: string | null;
  replyNote: string | null;
  awaitingReply: boolean;
  silent: boolean;
  photos: CareFeedbackPhoto[];
  plants: CareFeedbackPlant[];
}

export interface ReplyCareFeedbackPayload {
  note: string;
  photos: { evidenceType: FeedbackEvidenceType; photoUrl: string; caption?: string }[];
  appealPlantIds?: string[];
}

export interface ResolveCareFeedbackPayload {
  plants: { plantId: string; fault: boolean }[];
  note: string;
}

export type AdminFeedbackFilter = 'PENDING_ADMIN' | 'SILENT';

export interface AdminFeedbackPage {
  data: CareFeedback[];
  total: number;
  page: number;
  limit: number;
}

export const FEEDBACK_PART_LABEL: Record<FeedbackPart, string> = { LEAF: 'Lá', STEM: 'Thân', ROOT: 'Rễ' };
export const FEEDBACK_EVIDENCE_LABEL: Record<FeedbackEvidenceType, string> = {
  OVERVIEW: 'Toàn cảnh',
  LEAF: 'Lá',
  STEM: 'Thân',
  ROOT: 'Rễ',
  SUBSTRATE: 'Giá thể',
};
export const FEEDBACK_OUTCOME: Record<FeedbackOutcome, { label: string; color: string }> = {
  PENDING_REPLY: { label: 'Chờ vườn trả lời', color: 'gold' },
  NO_DEDUCTION: { label: 'Không trừ', color: 'default' },
  FAULT: { label: 'Lỗi vườn', color: 'error' },
  PENDING_ADMIN: { label: 'Chờ Admin phán', color: 'warning' },
  NOT_FAULT: { label: 'Không lỗi', color: 'success' },
};
// BE giới hạn cả phản ánh 1–5 ảnh; giải trình / ghi chú phán ít nhất 10 ký tự.
export const FEEDBACK_REPLY_MAX_PHOTOS = 5;
export const FEEDBACK_NOTE_MIN = 10;

export const feedbackParts = (parts: FeedbackPart[]) => parts.map((p) => FEEDBACK_PART_LABEL[p]).join(', ');

/**
 * Quy ước riêng của FE (BE chưa có plantId cho ảnh): chú thích ảnh = "Tên cây · Bộ phận".
 * Mọi màn đọc chú thích này để xếp ảnh vườn trả lời về đúng cây; ảnh không khớp cây nào → nhóm "Ảnh khác".
 */
export const replyPhotoCaption = (plantName: string, evidenceType: FeedbackEvidenceType) =>
  `${plantName} · ${FEEDBACK_EVIDENCE_LABEL[evidenceType]}`;

export function groupReplyPhotos(fb: Pick<CareFeedback, 'photos' | 'plants'>) {
  const used = new Set<string>();
  const groups = fb.plants.map((row) => {
    const name = row.plantName ?? '';
    const list = name ? fb.photos.filter((p) => p.caption?.startsWith(`${name} ·`)) : [];
    list.forEach((p) => used.add(p.id));
    return { key: row.plantId, name, list };
  });
  const rest = fb.photos.filter((p) => !used.has(p.id));
  return [...groups, { key: '__rest', name: 'Ảnh khác', list: rest }].filter((g) => g.list.length > 0);
}

export const careFeedbackApi = {
  listForOrder: async (orderId: string) => {
    const res = await api.get<CareFeedback[]>(`/api/v1/orders/${orderId}/care-report-feedbacks`);
    return Array.isArray(res.data) ? res.data : [];
  },
  reply: async (feedbackId: string, payload: ReplyCareFeedbackPayload) => {
    const res = await api.post<CareFeedback>(`/api/v1/care-report-feedbacks/${feedbackId}/reply`, payload);
    return res.data;
  },
  adminList: async (query: { status?: AdminFeedbackFilter; page?: number; limit?: number }) => {
    const res = await api.get<AdminFeedbackPage>('/api/v1/admin/care-report-feedbacks', { params: query });
    return res.data;
  },
  adminResolve: async (feedbackId: string, payload: ResolveCareFeedbackPayload) => {
    const res = await api.post<CareFeedback>(`/api/v1/admin/care-report-feedbacks/${feedbackId}/resolve`, payload);
    return res.data;
  },
};
