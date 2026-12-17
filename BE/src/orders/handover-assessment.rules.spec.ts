import { AssessmentInput, checkAssessment } from './handover-assessment.rules';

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
  ])('%s', (_label, patch, expected) => {
    expect(checkAssessment({ ...base, ...patch })).toBe(expected);
  });
});
