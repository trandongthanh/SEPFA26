import {
  allPlantsRejected,
  AssessmentInput,
  checkAssessment,
  everyRejectHasEvidence,
  type RejectReason,
} from './handover-assessment.rules';

const base: AssessmentInput = {
  decision: 'ACCEPT',
  isHighRisk: false,
  leafCondition: 'GOOD',
  stemCondition: 'GOOD',
  rootCondition: 'GOOD',
  photos: [{ evidenceType: 'OVERVIEW' }],
};

describe('checkAssessment', () => {
  it.each<[string, Partial<AssessmentInput>, string | null]>([
    ['cây khoẻ, chỉ ảnh toàn cảnh → hợp lệ', {}, null],
    [
      'quyết định ACCEPT_HIGH_RISK mà cờ false → lệch',
      { decision: 'ACCEPT_HIGH_RISK' },
      'HIGH_RISK_FLAG_MISMATCH',
    ],
    [
      'cờ true mà quyết định ACCEPT → lệch',
      { isHighRisk: true },
      'HIGH_RISK_FLAG_MISMATCH',
    ],
    [
      'rễ Xấu mà không có ảnh rễ → thiếu ảnh cận',
      { rootCondition: 'POOR' },
      'PART_PHOTO_REQUIRED',
    ],
    [
      'rễ Xấu có ảnh lá (sai loại) → thiếu ảnh cận',
      { rootCondition: 'POOR', photos: [{ evidenceType: 'LEAF' }] },
      'PART_PHOTO_REQUIRED',
    ],
    [
      'rễ Xấu có ảnh rễ, nhận thường → hợp lệ',
      { rootCondition: 'POOR', photos: [{ evidenceType: 'ROOT' }] },
      null,
    ],
    [
      'Bình thường không đòi ảnh cận',
      { leafCondition: 'NORMAL', stemCondition: 'NORMAL' },
      null,
    ],
    [
      'gắn cờ không ghi bộ phận → thiếu',
      {
        decision: 'ACCEPT_HIGH_RISK',
        isHighRisk: true,
        leafCondition: 'POOR',
        photos: [{ evidenceType: 'LEAF' }],
      },
      'RISK_PARTS_REQUIRED',
    ],
    [
      'gắn cờ ghi bộ phận đang Tốt → không được',
      {
        decision: 'ACCEPT_HIGH_RISK',
        isHighRisk: true,
        leafCondition: 'POOR',
        photos: [{ evidenceType: 'LEAF' }],
        riskParts: ['ROOT'],
      },
      'RISK_PART_NOT_POOR',
    ],
    [
      'gắn cờ cả 3 bộ phận → quá 2 (nên Từ chối)',
      {
        decision: 'ACCEPT_HIGH_RISK',
        isHighRisk: true,
        leafCondition: 'POOR',
        stemCondition: 'POOR',
        rootCondition: 'POOR',
        photos: [
          { evidenceType: 'LEAF' },
          { evidenceType: 'STEM' },
          { evidenceType: 'ROOT' },
        ],
        riskParts: ['LEAF', 'STEM', 'ROOT'],
      },
      'RISK_PARTS_TOO_MANY',
    ],
    [
      'gắn cờ Lá + Rễ đều Xấu có ảnh → hợp lệ',
      {
        decision: 'ACCEPT_HIGH_RISK',
        isHighRisk: true,
        leafCondition: 'POOR',
        rootCondition: 'POOR',
        photos: [{ evidenceType: 'LEAF' }, { evidenceType: 'ROOT' }],
        riskParts: ['LEAF', 'ROOT'],
      },
      null,
    ],
    [
      'không gắn cờ mà vẫn gửi bộ phận → không được',
      { riskParts: ['LEAF'] },
      'RISK_PARTS_NOT_ALLOWED',
    ],
    [
      'từ chối cây Xấu vẫn phải có ảnh cận (bằng chứng)',
      { decision: 'REJECT', stemCondition: 'POOR' },
      'PART_PHOTO_REQUIRED',
    ],
    [
      'không từ chối mà gửi lý do từ chối → không được',
      { rejectReason: 'WRONG_PLANT' },
      'REJECT_REASON_NOT_ALLOWED',
    ],
    [
      'từ chối vì "cây xấu" mà 3 bộ phận đều Tốt → lệch',
      { decision: 'REJECT', rejectReason: 'POOR_CONDITION' },
      'REJECT_REASON_NOT_POOR',
    ],
    [
      'từ chối vì không đúng cây: không cần bộ phận Xấu',
      { decision: 'REJECT', rejectReason: 'WRONG_PLANT' },
      null,
    ],
    [
      'từ chối không gửi lý do (app cũ) → vẫn lưu được',
      { decision: 'REJECT' },
      null,
    ],
  ])('%s', (_label, patch, expected) => {
    expect(checkAssessment({ ...base, ...patch })).toBe(expected);
  });
});

describe('vườn từ chối hết cây', () => {
  const decided = (...decisions: (string | null)[]) =>
    decisions.map((handoverDecision) => ({ handoverDecision }));
  const reasons = (...list: (RejectReason | null)[]) =>
    list.map((rejectReason) => ({ rejectReason }));

  it('allPlantsRejected: mọi cây REJECT; còn cây chưa chấm hoặc đơn không cây → false', () => {
    expect(allPlantsRejected(decided('REJECT', 'REJECT'))).toBe(true);
    expect(allPlantsRejected(decided('REJECT', null))).toBe(false);
    expect(allPlantsRejected(decided('REJECT', 'ACCEPT'))).toBe(false);
    expect(allPlantsRejected([])).toBe(false);
  });

  it('everyRejectHasEvidence: chỉ lý do do cây; thiếu lý do hoặc "không chăm được" → false', () => {
    expect(
      everyRejectHasEvidence(reasons('POOR_CONDITION', 'WRONG_PLANT')),
    ).toBe(true);
    expect(everyRejectHasEvidence(reasons('WRONG_PLANT', null))).toBe(false);
    expect(
      everyRejectHasEvidence(reasons('POOR_CONDITION', 'CANNOT_CARE')),
    ).toBe(false);
  });
});
