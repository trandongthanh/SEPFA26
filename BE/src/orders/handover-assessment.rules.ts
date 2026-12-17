import type { PartCondition } from '../care-reports/care-report.constants';

// Phiếu chấm lúc nhận cây (chốt 17/12/2026, góp ý hội đồng "đánh giá chất lượng cây trước khi giao vườn"):
// vườn chấm Lá / Thân–giả hành / Rễ theo thang Tốt / Bình thường / Xấu (cùng thang với báo cáo kỳ),
// bộ phận Xấu phải có ảnh cận; cờ "nhận kèm rủi ro" phải ghi bộ phận (1–2, chỉ bộ phận đã chấm Xấu).

/** Bộ phận chấm lúc nhận cây + bộ phận ghi trên cờ rủi ro — trùng loại ảnh cận cùng tên. */
export const RISK_PARTS = ['LEAF', 'STEM', 'ROOT'] as const;
export type RiskPart = (typeof RISK_PARTS)[number];

/** Loại ảnh thẩm định lúc nhận / trả cây: ảnh toàn cảnh + ảnh cận từng bộ phận. */
export const ASSESSMENT_EVIDENCE_TYPES = [
  'OVERVIEW',
  'LEAF',
  'STEM',
  'ROOT',
] as const;
export type AssessmentEvidenceType = (typeof ASSESSMENT_EVIDENCE_TYPES)[number];

/** Cờ ghi tối đa 2 bộ phận: cả 3 bộ phận đều Xấu thì cây không nên nhận (vườn Từ chối). */
export const MAX_RISK_PARTS = 2;

export interface AssessmentInput {
  decision: 'ACCEPT' | 'ACCEPT_HIGH_RISK' | 'REJECT';
  isHighRisk: boolean;
  leafCondition: PartCondition;
  stemCondition: PartCondition;
  rootCondition: PartCondition;
  riskParts?: RiskPart[];
  photos: { evidenceType?: string | null }[];
}

export type AssessmentError =
  | 'HIGH_RISK_FLAG_MISMATCH'
  | 'PART_PHOTO_REQUIRED'
  | 'RISK_PARTS_REQUIRED'
  | 'RISK_PARTS_TOO_MANY'
  | 'RISK_PART_NOT_POOR'
  | 'RISK_PARTS_NOT_ALLOWED';

/** Mức chấm của từng bộ phận trong phiếu. */
export function partConditions(
  input: Pick<
    AssessmentInput,
    'leafCondition' | 'stemCondition' | 'rootCondition'
  >,
): Record<RiskPart, PartCondition> {
  return {
    LEAF: input.leafCondition,
    STEM: input.stemCondition,
    ROOT: input.rootCondition,
  };
}

/**
 * Kiểm phiếu chấm của 1 cây, trả mã lỗi đầu tiên hoặc null. Thứ tự kiểm:
 *   1. cờ khớp quyết định (ACCEPT_HIGH_RISK ⇔ isHighRisk);
 *   2. bộ phận chấm Xấu phải có ≥ 1 ảnh cận đúng loại (Rễ Xấu → ảnh ROOT);
 *   3. gắn cờ → ghi 1–2 bộ phận, mỗi bộ phận đã chấm Xấu; không gắn cờ → không được ghi bộ phận.
 * Vd chấm Lá Xấu + ảnh LEAF, cờ [LEAF] → null; cờ [ROOT] khi Rễ Bình thường → RISK_PART_NOT_POOR.
 */
export function checkAssessment(
  input: AssessmentInput,
): AssessmentError | null {
  if ((input.decision === 'ACCEPT_HIGH_RISK') !== input.isHighRisk) {
    return 'HIGH_RISK_FLAG_MISMATCH';
  }
  const conditions = partConditions(input);
  const photoTypes = new Set(input.photos.map((photo) => photo.evidenceType));
  for (const part of RISK_PARTS) {
    if (conditions[part] === 'POOR' && !photoTypes.has(part)) {
      return 'PART_PHOTO_REQUIRED';
    }
  }
  const riskParts = input.riskParts ?? [];
  if (!input.isHighRisk) {
    return riskParts.length > 0 ? 'RISK_PARTS_NOT_ALLOWED' : null;
  }
  if (riskParts.length === 0) {
    return 'RISK_PARTS_REQUIRED';
  }
  if (riskParts.length > MAX_RISK_PARTS) {
    return 'RISK_PARTS_TOO_MANY';
  }
  if (riskParts.some((part) => conditions[part] !== 'POOR')) {
    return 'RISK_PART_NOT_POOR';
  }
  return null;
}

/**
 * Mọi cây vườn nhận (không REJECT) đều gắn cờ rủi ro — và có ít nhất 1 cây như vậy.
 * Khách không giao cây (bấm hoặc im lặng quá 2 giờ) trong trường hợp này = vườn thực chất không nhận (BR-191).
 */
export function allAcceptedPlantsFlagged(
  plants: { handoverDecision: string | null }[],
): boolean {
  const accepted = plants.filter(
    (plant) =>
      plant.handoverDecision !== null && plant.handoverDecision !== 'REJECT',
  );
  return (
    accepted.length > 0 &&
    accepted.every((plant) => plant.handoverDecision === 'ACCEPT_HIGH_RISK')
  );
}
