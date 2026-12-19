import type { CareReportFeedback } from './entities/care-report-feedback.entity';
import type { CareReportFeedbackPlant } from './entities/care-report-feedback-plant.entity';
import { toFeedbackSummary, toFeedbackView } from './care-report-feedback.view';

// Đơn mẫu: hạn chăm 08:00 31/12 (giờ Việt Nam); 1 phản ánh kỳ 10, 1 cây.
const CARE_DUE = new Date('2026-12-31T01:00:00.000Z');
const NOW = new Date('2026-12-31T05:00:00.000Z');

function feedback(
  row: Partial<CareReportFeedbackPlant>,
  careDueAt: Date | null = CARE_DUE,
): CareReportFeedback {
  return {
    id: 'fb-1',
    serviceOrderId: 'order-1',
    careReportId: 'report-10',
    periodIndex: 10,
    note: null,
    createdAt: new Date('2026-12-29T01:00:00.000Z'),
    replyDueAt: new Date('2026-12-30T01:00:00.000Z'),
    repliedAt: new Date('2026-12-29T05:00:00.000Z'),
    replyNote: 'nhận lỗi',
    photos: [],
    serviceOrder: careDueAt === null ? undefined : { careDueAt },
    plants: [
      {
        plantId: 'plant-a',
        plant: { name: 'Cây A' },
        parts: ['ROOT'],
        inScope: true,
        appealed: false,
        outcome: 'FAULT',
        faultAt: null,
        periodFromDay: 28,
        periodToDay: 30,
        adminDueAt: null,
        resolvedAt: null,
        adminNote: null,
        ...row,
      },
    ],
  } as unknown as CareReportFeedback;
}

const rightOf = (fb: CareReportFeedback) => ({
  view: toFeedbackView(fb, NOW).plants[0].exitRightUntil,
  summary: toFeedbackSummary(fb, NOW).plants[0].exitRightUntil,
});

describe('care-report-feedback.view — hạn quyền lấy cây về theo dòng (exitRightUntil)', () => {
  it.each([
    // [lúc vườn thành lỗi, hạn quyền mong đợi]
    [
      '10:00 29/12 → F + 48 giờ = 10:00 31/12 quá hạn chăm → chặn ở 08:00 31/12',
      '2026-12-29T03:00:00.000Z',
      '2026-12-31T01:00:00.000Z',
    ],
    [
      '09:00 28/12 → 09:00 30/12 (trước hạn chăm)',
      '2026-12-28T02:00:00.000Z',
      '2026-12-30T02:00:00.000Z',
    ],
    [
      '07:59:59.999 31/12 (1 ms trước hạn chăm) → 08:00 31/12',
      '2026-12-31T00:59:59.999Z',
      '2026-12-31T01:00:00.000Z',
    ],
    [
      'đúng 08:00 31/12 → null (cửa vì phản ánh chỉ mở trước hạn chăm)',
      '2026-12-31T01:00:00.000Z',
      null,
    ],
    [
      '10:00 31/12 (sau hạn chăm) → null, không trả mốc đã qua',
      '2026-12-31T03:00:00.000Z',
      null,
    ],
  ] as const)('%s', (_name, faultAt, expected) => {
    const result = rightOf(feedback({ faultAt: new Date(faultAt) }));
    const want = expected === null ? null : new Date(expected);
    expect(result).toEqual({ view: want, summary: want });
  });

  it('dòng không phải lỗi → null; không nạp đơn → chỉ F + 48 giờ', () => {
    expect(
      rightOf(feedback({ outcome: 'NOT_FAULT', faultAt: null })).view,
    ).toBeNull();
    expect(
      rightOf(feedback({ faultAt: new Date('2026-12-31T03:00:00.000Z') }, null))
        .view,
    ).toEqual(new Date('2027-01-02T03:00:00.000Z'));
  });
});
