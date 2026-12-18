// Dạng trả về của phản ánh báo cáo kỳ — kết quả từng cây luôn là kết quả CÓ HIỆU LỰC tại `now`
// (feedback.rules.ts effectiveOutcome), nên bộ quét chưa chạy thì vườn im lặng vẫn hiện FAULT.
// Không spread entity Plant / Account (chỉ id + tên cây).
import type { CareReportFeedback } from './entities/care-report-feedback.entity';
import { effectiveOutcome, isAwaitingReply, isSilent } from './feedback.rules';

function sortedRows(feedback: CareReportFeedback) {
  return [...(feedback.plants ?? [])].sort(
    (a, b) =>
      (a.plant?.name ?? '').localeCompare(b.plant?.name ?? '') ||
      a.plantId.localeCompare(b.plantId),
  );
}

/** Phản ánh đầy đủ: cây (kết quả có hiệu lực + các hạn), ảnh vườn giải trình. */
export function toFeedbackView(
  feedback: CareReportFeedback,
  now: Date,
  orderCode?: string,
) {
  return {
    id: feedback.id,
    serviceOrderId: feedback.serviceOrderId,
    ...(orderCode !== undefined ? { orderCode } : {}),
    careReportId: feedback.careReportId,
    periodIndex: feedback.periodIndex,
    note: feedback.note,
    createdAt: feedback.createdAt,
    replyDueAt: feedback.replyDueAt,
    repliedAt: feedback.repliedAt,
    replyNote: feedback.replyNote,
    // Còn chờ vườn trả lời (chặn vườn chốt phiếu trả cây + chặn khách gửi phản ánh mới).
    awaitingReply: isAwaitingReply(feedback, now),
    // Vườn im lặng quá hạn → mọi cây thành lỗi vườn.
    silent: isSilent(feedback, now),
    photos: [...(feedback.photos ?? [])]
      .sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() ||
          a.id.localeCompare(b.id),
      )
      .map((photo) => ({
        id: photo.id,
        evidenceType: photo.evidenceType,
        photoUrl: photo.photoUrl,
        caption: photo.caption,
      })),
    plants: sortedRows(feedback).map((row) => {
      const effective = effectiveOutcome(row, feedback, now);
      return {
        plantId: row.plantId,
        plantName: row.plant?.name ?? null,
        parts: row.parts,
        inScope: row.inScope,
        appealed: row.appealed,
        outcome: effective.outcome,
        faultAt: effective.faultAt,
        periodFromDay: row.periodFromDay,
        periodToDay: row.periodToDay,
        adminDueAt: row.adminDueAt,
        resolvedAt: row.resolvedAt,
        adminNote: row.adminNote,
      };
    }),
  };
}

/** Tóm tắt gắn vào chi tiết báo cáo kỳ (GET /care-reports/:id → feedback). */
export function toFeedbackSummary(feedback: CareReportFeedback, now: Date) {
  return {
    id: feedback.id,
    createdAt: feedback.createdAt,
    replyDueAt: feedback.replyDueAt,
    repliedAt: feedback.repliedAt,
    awaitingReply: isAwaitingReply(feedback, now),
    silent: isSilent(feedback, now),
    plants: sortedRows(feedback).map((row) => {
      const effective = effectiveOutcome(row, feedback, now);
      return {
        plantId: row.plantId,
        parts: row.parts,
        outcome: effective.outcome,
        faultAt: effective.faultAt,
      };
    }),
  };
}
