// Dạng trả về của phản ánh báo cáo kỳ — kết quả từng cây luôn là kết quả CÓ HIỆU LỰC tại `now`
// (feedback.rules.ts effectiveOutcome), nên bộ quét chưa chạy thì vườn im lặng vẫn hiện FAULT.
// Không spread entity Plant / Account (chỉ id + tên cây).
import type { CareReportFeedback } from './entities/care-report-feedback.entity';
import type { CareReportFeedbackPlant } from './entities/care-report-feedback-plant.entity';
import {
  effectiveOutcome,
  FEEDBACK_EXIT_RIGHT_MS,
  isAwaitingReply,
  isSilent,
} from './feedback.rules';

/**
 * Kết quả có hiệu lực của 1 dòng cho FE: `faultAt` chỉ có khi đang là FAULT (dòng im lặng bị Admin lật vẫn giữ mốc
 * trong DB); `exitRightUntil` = F + 48 giờ, không quá hạn chăm (không nạp đơn → chỉ F + 48 giờ); F từ hạn chăm trở đi
 * → null. Đây là hạn của quyền theo dòng — khách có dùng được hay không còn tuỳ đơn (đã bấm, vắng…), xem khối xem
 * trước của đơn.
 */
function rowOutcome(
  row: CareReportFeedbackPlant,
  feedback: CareReportFeedback,
  now: Date,
) {
  const effective = effectiveOutcome(row, feedback, now);
  const faultAt = effective.outcome === 'FAULT' ? effective.faultAt : null;
  const careDueAt = feedback.serviceOrder?.careDueAt ?? null;
  // Vườn thành lỗi ĐÚNG lúc / SAU hạn chăm → cửa vì phản ánh đã đóng (chỉ mở trước hạn chăm), không còn quyền nào
  // → null (trước đây trả hạn chăm — một mốc đã qua, FE hiểu nhầm là còn quyền).
  // Vd hạn chăm 08:00 31/12: F = 07:00 31/12 → 08:00 31/12 · F = 08:00 31/12 hoặc 10:00 31/12 → null.
  const rightEnd =
    faultAt && (!careDueAt || faultAt.getTime() < careDueAt.getTime())
      ? Math.min(
          faultAt.getTime() + FEEDBACK_EXIT_RIGHT_MS,
          careDueAt ? careDueAt.getTime() : Number.POSITIVE_INFINITY,
        )
      : null;
  return {
    outcome: effective.outcome,
    faultAt,
    exitRightUntil: rightEnd === null ? null : new Date(rightEnd),
  };
}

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
      const effective = rowOutcome(row, feedback, now);
      return {
        plantId: row.plantId,
        plantName: row.plant?.name ?? null,
        parts: row.parts,
        inScope: row.inScope,
        appealed: row.appealed,
        outcome: effective.outcome,
        faultAt: effective.faultAt,
        exitRightUntil: effective.exitRightUntil,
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
      const effective = rowOutcome(row, feedback, now);
      return {
        plantId: row.plantId,
        parts: row.parts,
        outcome: effective.outcome,
        faultAt: effective.faultAt,
        exitRightUntil: effective.exitRightUntil,
      };
    }),
  };
}
