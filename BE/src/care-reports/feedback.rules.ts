// Khách phản ánh báo cáo kỳ → vườn giải trình / kháng → Admin phán (PR1, anh chốt 18/12/2026) — luật thuần,
// không đọc DB. PR1 ghi sự việc (kết quả từng cây + mốc "thành lỗi vườn"); PR2 đổi sự việc thành ô không trả công
// (`feedbackGap`) và quyền lấy cây về vì vườn có lỗi (48 giờ sau mốc lỗi).
// Đơn mẫu: 2 cây A, B; gói 30 ngày, báo cáo 3 ngày/lần (kỳ 2 = ngày 4–6). Vườn nộp kỳ 2 lúc 08:30 06/12,
// khách phản ánh 09:00 06/12 → vườn phải trả lời trước 09:00 08/12; kháng thì Admin có 72 giờ để phán.
import { countUsedDays } from '../orders/early-return';
import { RISK_PARTS, type RiskPart } from '../orders/handover-assessment.rules';

const HOUR_MS = 60 * 60 * 1000;

/** Khách phản ánh trong 48 giờ sau lúc vườn nộp báo cáo (đúng 48:00:00 vẫn được, quá 1 ms là hết). */
export const FEEDBACK_WINDOW_MS = 48 * HOUR_MS;
/** Vườn trả lời trong 48 giờ sau lúc khách gửi (đúng hạn vẫn được; quá 1 ms → im lặng = lỗi vườn). */
export const FEEDBACK_REPLY_WINDOW_MS = 48 * HOUR_MS;
/** Hạn Admin phán dòng vườn kháng (PR2 dùng làm trần số ngày mất công khi Admin phán trễ). */
export const FEEDBACK_ADMIN_WINDOW_MS = 72 * HOUR_MS;
/** Bộ quét nhắc vườn khi còn 12 giờ tới hạn trả lời. */
export const FEEDBACK_REPLY_REMIND_BEFORE_MS = 12 * HOUR_MS;
/** Bộ quét nhắc Admin khi còn 24 giờ tới hạn phán. */
export const FEEDBACK_ADMIN_REMIND_BEFORE_MS = 24 * HOUR_MS;
/** Khách có quyền lấy cây về vì vườn có lỗi trong 48 giờ sau mốc lỗi F (đúng F + 48:00:00.000 vẫn được). */
export const FEEDBACK_EXIT_RIGHT_MS = 48 * HOUR_MS;
/** Bộ quét nhắc khách khi quyền lấy cây về còn 12 giờ (F + 36 giờ). */
export const FEEDBACK_EXIT_REMIND_BEFORE_MS = 12 * HOUR_MS;
/** Tối đa 3 phản ánh mỗi đơn. */
export const MAX_FEEDBACKS_PER_ORDER = 3;

/** Bộ phận khách phản ánh — dùng lại bộ phận của phiếu chấm / cờ rủi ro lúc nhận cây. */
export const FEEDBACK_PARTS = RISK_PARTS;
export type FeedbackPart = RiskPart;

/** Nhãn tiếng Việt cho câu thông báo. */
export const FEEDBACK_PART_LABELS: Record<FeedbackPart, string> = {
  LEAF: 'Lá',
  STEM: 'Thân',
  ROOT: 'Rễ',
};

/**
 * Kết quả từng dòng cây:
 *  PENDING_REPLY = chờ vườn trả lời · NO_DEDUCTION = mọi bộ phận phản ánh nằm trong cờ rủi ro (không trừ) ·
 *  FAULT = lỗi vườn · PENDING_ADMIN = vườn kháng, chờ Admin · NOT_FAULT = Admin phán vườn không lỗi.
 */
export const FEEDBACK_OUTCOMES = [
  'PENDING_REPLY',
  'NO_DEDUCTION',
  'FAULT',
  'PENDING_ADMIN',
  'NOT_FAULT',
] as const;
export type FeedbackOutcome = (typeof FEEDBACK_OUTCOMES)[number];

export type FeedbackCreateError =
  | 'CARE_FEEDBACK_ORDER_NOT_IN_CARE'
  | 'CARE_FEEDBACK_NOT_SUPPORTED'
  | 'CARE_FEEDBACK_NOT_LATEST_REPORT'
  | 'CARE_FEEDBACK_WINDOW_CLOSED'
  | 'CARE_FEEDBACK_ALREADY_EXISTS'
  | 'CARE_FEEDBACK_AWAITING_REPLY'
  | 'CARE_FEEDBACK_LIMIT_REACHED';

export interface FeedbackCreateFacts {
  orderStatus: string;
  serviceEndAt: Date | null;
  // Đơn có luật giám sát (hasMonitoringRules, cùng cổng PR #124).
  monitored: boolean;
  reportPeriodIndex: number;
  // Kỳ lớn nhất vườn đã nộp của đơn.
  latestPeriodIndex: number;
  reportSubmittedAt: Date;
  // Báo cáo này đã có phản ánh chưa.
  reportHasFeedback: boolean;
  // Còn phản ánh nào CHỜ VƯỜN TRẢ LỜI (tính theo giờ, isAwaitingReply). Dòng chờ Admin KHÔNG tính.
  awaitingReply: boolean;
  feedbackCount: number;
  now: Date;
}

/** Điều kiện gửi phản ánh, xét đúng thứ tự (lỗi đầu tiên thắng). Đủ điều kiện → null. */
export function checkFeedbackCreate(
  facts: FeedbackCreateFacts,
): FeedbackCreateError | null {
  if (facts.orderStatus !== 'IN_CARE' || facts.serviceEndAt !== null) {
    return 'CARE_FEEDBACK_ORDER_NOT_IN_CARE';
  }
  if (!facts.monitored) {
    return 'CARE_FEEDBACK_NOT_SUPPORTED';
  }
  if (facts.reportPeriodIndex !== facts.latestPeriodIndex) {
    return 'CARE_FEEDBACK_NOT_LATEST_REPORT';
  }
  if (
    facts.now.getTime() - facts.reportSubmittedAt.getTime() >
    FEEDBACK_WINDOW_MS
  ) {
    return 'CARE_FEEDBACK_WINDOW_CLOSED';
  }
  if (facts.reportHasFeedback) {
    return 'CARE_FEEDBACK_ALREADY_EXISTS';
  }
  if (facts.awaitingReply) {
    return 'CARE_FEEDBACK_AWAITING_REPLY';
  }
  if (facts.feedbackCount >= MAX_FEEDBACKS_PER_ORDER) {
    return 'CARE_FEEDBACK_LIMIT_REACHED';
  }
  return null;
}

/**
 * Nội dung cây: ≥ 1 cây, không trùng, cây phải đang được chăm (không bị từ chối / khách giữ lại lúc nhận);
 * mỗi cây 1–3 bộ phận không trùng trong LEAF / STEM / ROOT. Sai → CARE_FEEDBACK_PLANT_INVALID.
 */
export function checkFeedbackPlants(
  plants: readonly { plantId: string; parts: readonly string[] }[],
  caredPlantIds: readonly string[],
): 'CARE_FEEDBACK_PLANT_INVALID' | null {
  const cared = new Set(caredPlantIds);
  const seen = new Set<string>();
  if (plants.length === 0) {
    return 'CARE_FEEDBACK_PLANT_INVALID';
  }
  for (const plant of plants) {
    if (seen.has(plant.plantId) || !cared.has(plant.plantId)) {
      return 'CARE_FEEDBACK_PLANT_INVALID';
    }
    seen.add(plant.plantId);
    const parts = new Set(plant.parts);
    if (
      plant.parts.length < 1 ||
      plant.parts.length > FEEDBACK_PARTS.length ||
      parts.size !== plant.parts.length ||
      plant.parts.some(
        (part) => !(FEEDBACK_PARTS as readonly string[]).includes(part),
      )
    ) {
      return 'CARE_FEEDBACK_PLANT_INVALID';
    }
  }
  return null;
}

export interface FeedbackTiming {
  replyDueAt: Date;
  repliedAt: Date | null;
}

/** Hạn vườn trả lời = lúc khách gửi + 48 giờ. */
export function replyDueAtOf(createdAt: Date): Date {
  return new Date(createdAt.getTime() + FEEDBACK_REPLY_WINDOW_MS);
}

/** Đang chờ vườn trả lời: chưa trả lời và chưa quá hạn (đúng hạn vẫn còn chờ). */
export function isAwaitingReply(feedback: FeedbackTiming, now: Date): boolean {
  return (
    feedback.repliedAt === null &&
    now.getTime() <= feedback.replyDueAt.getTime()
  );
}

/** Vườn im lặng: quá hạn trả lời (từ 1 ms sau hạn) mà chưa trả lời — không phụ thuộc bộ quét đã chạy chưa. */
export function isSilent(feedback: FeedbackTiming, now: Date): boolean {
  return (
    feedback.repliedAt === null && now.getTime() > feedback.replyDueAt.getTime()
  );
}

export type FeedbackReplyError =
  'CARE_FEEDBACK_ALREADY_REPLIED' | 'CARE_FEEDBACK_REPLY_CLOSED';

/** Vườn trả lời được: chưa trả lời lần nào, và now ≤ hạn trả lời. */
export function checkFeedbackReply(
  feedback: FeedbackTiming,
  now: Date,
): FeedbackReplyError | null {
  if (feedback.repliedAt !== null) {
    return 'CARE_FEEDBACK_ALREADY_REPLIED';
  }
  if (now.getTime() > feedback.replyDueAt.getTime()) {
    return 'CARE_FEEDBACK_REPLY_CLOSED';
  }
  return null;
}

/**
 * "Bộ phận bị phản ánh nằm trong phạm vi vườn không chịu" — PR1: mọi bộ phận đều có trên cờ rủi ro lúc nhận.
 * PR3 thay ruột hàm này bằng "phạm vi cam kết" (giữ chữ ký).
 */
export function isInScope(
  plant: { riskParts: readonly string[] },
  parts: readonly string[],
): boolean {
  const flagged = new Set(plant.riskParts);
  return parts.length > 0 && parts.every((part) => flagged.has(part));
}

export interface ReplyClassification {
  outcome: Extract<FeedbackOutcome, 'NO_DEDUCTION' | 'PENDING_ADMIN' | 'FAULT'>;
  inScope: boolean;
  faultAt: Date | null;
  adminDueAt: Date | null;
}

/**
 * Phân loại một dòng cây lúc vườn trả lời — thứ tự viết cứng:
 *  1. mọi bộ phận bị phản ánh nằm trong cờ rủi ro → NO_DEDUCTION (kháng hay không cũng vậy);
 *  2. vườn kháng cây này → PENDING_ADMIN, hạn Admin = now + 72 giờ;
 *  3. còn lại → FAULT, mốc lỗi = now.
 */
export function classifyOnReply(
  row: { parts: readonly string[]; riskParts: readonly string[] },
  appealed: boolean,
  now: Date,
): ReplyClassification {
  if (isInScope({ riskParts: row.riskParts }, row.parts)) {
    return {
      outcome: 'NO_DEDUCTION',
      inScope: true,
      faultAt: null,
      adminDueAt: null,
    };
  }
  if (appealed) {
    return {
      outcome: 'PENDING_ADMIN',
      inScope: false,
      faultAt: null,
      adminDueAt: new Date(now.getTime() + FEEDBACK_ADMIN_WINDOW_MS),
    };
  }
  return { outcome: 'FAULT', inScope: false, faultAt: now, adminDueAt: null };
}

export interface FeedbackRowState {
  outcome: FeedbackOutcome;
  faultAt: Date | null;
}

/**
 * Kết quả ĐANG CÓ HIỆU LỰC của một dòng cây tại `now` — mọi chỗ đọc đi qua hàm này, nên dù bộ quét chưa ghi,
 * dòng của phản ánh im lặng vẫn ra FAULT với mốc lỗi = hạn trả lời (kể cả cây có bộ phận nằm trong cờ).
 * Mốc lỗi đã ghi thì giữ nguyên (đặt một lần, không ghi đè).
 */
export function effectiveOutcome(
  row: FeedbackRowState,
  feedback: FeedbackTiming,
  now: Date,
): FeedbackRowState {
  if (row.outcome === 'PENDING_REPLY' && isSilent(feedback, now)) {
    return { outcome: 'FAULT', faultAt: row.faultAt ?? feedback.replyDueAt };
  }
  return { outcome: row.outcome, faultAt: row.faultAt };
}

export type FeedbackResolveError =
  | 'CARE_FEEDBACK_AWAITING_REPLY'
  | 'CARE_FEEDBACK_SILENCE_LOCKED'
  | 'CARE_FEEDBACK_LINE_FINAL';

export type FeedbackResolveAction =
  | { error: FeedbackResolveError }
  | {
      error: null;
      // APPEAL = dòng vườn kháng; SILENCE = dòng lỗi do vườn im lặng.
      kind: 'APPEAL' | 'SILENCE';
      outcome: Extract<FeedbackOutcome, 'FAULT' | 'NOT_FAULT'>;
      // Mốc lỗi phải GHI (chỉ khi dòng chưa có mốc); null = giữ nguyên.
      setFaultAt: Date | null;
    };

/**
 * Admin phán một dòng cây (`fault` = vườn lỗi?).
 *  - Dòng đã được Admin phán → LINE_FINAL (mỗi dòng phán 1 lần).
 *  - Còn chờ vườn trả lời → AWAITING_REPLY.
 *  - PENDING_ADMIN: lỗi → FAULT, mốc lỗi = now; không lỗi → NOT_FAULT. Phán sau hạn 72 giờ vẫn được.
 *  - FAULT do im lặng: lật NOT_FAULT chỉ khi đơn còn IN_CARE và khách chưa bấm lấy về (khác → SILENCE_LOCKED);
 *    phán "lỗi" thì giữ FAULT, mốc lỗi không đổi.
 *  - FAULT do vườn trả lời không kháng, NO_DEDUCTION, NOT_FAULT → LINE_FINAL.
 */
export function resolveAction(input: {
  row: FeedbackRowState & { resolvedAt: Date | null };
  feedback: FeedbackTiming;
  order: { status: string; serviceEndAt: Date | null };
  fault: boolean;
  now: Date;
}): FeedbackResolveAction {
  const { row, feedback, order, fault, now } = input;
  if (row.resolvedAt !== null) {
    return { error: 'CARE_FEEDBACK_LINE_FINAL' };
  }
  const effective = effectiveOutcome(row, feedback, now);
  if (effective.outcome === 'PENDING_REPLY') {
    return { error: 'CARE_FEEDBACK_AWAITING_REPLY' };
  }
  if (effective.outcome === 'PENDING_ADMIN') {
    return {
      error: null,
      kind: 'APPEAL',
      outcome: fault ? 'FAULT' : 'NOT_FAULT',
      setFaultAt: fault && row.faultAt === null ? now : null,
    };
  }
  if (effective.outcome === 'FAULT' && feedback.repliedAt === null) {
    // Mốc lỗi của dòng im lặng = hạn trả lời, do bước ghi im lặng (bộ quét / ngay trước khi phán) ghi — ở đây
    // không ghi gì thêm. Phán "lỗi" → giữ nguyên.
    if (fault) {
      return {
        error: null,
        kind: 'SILENCE',
        outcome: 'FAULT',
        setFaultAt: null,
      };
    }
    if (order.status !== 'IN_CARE' || order.serviceEndAt !== null) {
      return { error: 'CARE_FEEDBACK_SILENCE_LOCKED' };
    }
    return {
      error: null,
      kind: 'SILENCE',
      outcome: 'NOT_FAULT',
      setFaultAt: null,
    };
  }
  return { error: 'CARE_FEEDBACK_LINE_FINAL' };
}

export interface FeedbackGapInput {
  // s, e — kỳ bị phản ánh (care_report_feedback_plants.period_from_day / period_to_day).
  periodFromDay: number;
  periodToDay: number;
  // F — lúc dòng thành lỗi vườn (từ `effectiveOutcome`); null = dòng còn chờ được coi là lỗi (F ở vô cùng).
  faultAt: Date | null;
  // Vườn kháng dòng này (feedback.appealed_plant_ids có cây) — chỉ dòng kháng mới có hạn Admin.
  appealed: boolean;
  adminDueAt: Date | null;
  resolvedAt: Date | null;
  careStartedAt: Date;
  careDueAt: Date;
  durationDays: number;
  // T — lúc khách bấm lấy về (thật hoặc giả định khi xem trước); null = chăm đủ gói.
  serviceEndAt: Date | null;
  // Chỉ dùng cho dòng còn chờ Admin: đã quá hạn Admin chưa.
  now: Date;
}

export interface FeedbackGap {
  fromDay: number;
  // null = tới hết ngày đã chăm (gạch dài).
  toDay: number | null;
  // Lần lấy về (T) nằm trong quyền 48 giờ của dòng này → đơn được tính là lấy về qua cửa "vườn có lỗi".
  withinRight: boolean;
}

/**
 * MỘT dòng cây đang là lỗi vườn → khoảng ngày không trả công của RIÊNG cây đó (chỉ gọi cho dòng có
 * `effectiveOutcome(...).outcome === 'FAULT'`, hoặc dòng còn chờ khi xem "nếu là lỗi" với `faultAt` null).
 *  - còn quyền: có T, T < hạn chăm, và T ≤ F + 48 giờ (T trước F cũng tính — khách bấm trước, vườn thành lỗi sau)
 *    → gạch dài s..U; riêng dòng kháng mà Admin phán trễ (resolvedAt > adminDueAt, hoặc còn chờ mà now > adminDueAt)
 *    → gạch tới max(e, ngày chứa hạn Admin) — vườn không chịu phần ngày Admin để trễ;
 *  - không → gạch ngắn s..e.
 * Đơn mẫu (nhận 08:00 01/12, kỳ 2 = ngày 4–6), F = 20:00 06/12:
 *   T = 20:00 08/12 (đúng F + 48 giờ) → 4..null, còn quyền · T = 20:00:00.001 08/12 → 4..6
 *   kháng, hạn Admin 20:00 09/12, Admin phán 10:00 13/12, T = 09:00 12/12 → 4..9 (ngày 9 chứa hạn Admin)
 */
export function feedbackGap(input: FeedbackGapInput): FeedbackGap {
  const { serviceEndAt: end, faultAt } = input;
  const withinRight =
    end !== null &&
    end.getTime() < input.careDueAt.getTime() &&
    (faultAt === null ||
      end.getTime() <= faultAt.getTime() + FEEDBACK_EXIT_RIGHT_MS);
  if (!withinRight) {
    return {
      fromDay: input.periodFromDay,
      toDay: input.periodToDay,
      withinRight: false,
    };
  }
  const adminDueAt = input.adminDueAt;
  const ruledLate =
    input.appealed &&
    adminDueAt !== null &&
    (input.resolvedAt !== null
      ? input.resolvedAt.getTime() > adminDueAt.getTime()
      : input.now.getTime() > adminDueAt.getTime());
  if (ruledLate) {
    return {
      fromDay: input.periodFromDay,
      toDay: Math.max(
        input.periodToDay,
        countUsedDays(input.careStartedAt, adminDueAt, input.durationDays),
      ),
      withinRight: true,
    };
  }
  return { fromDay: input.periodFromDay, toDay: null, withinRight: true };
}
