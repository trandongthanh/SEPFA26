import {
  buildReportRequirements,
  CareEnvironment,
  CareTask,
  COMMITTED_METRICS,
  CommittedMetric,
  hasMonitoringRules,
  MONITORING_COMMITMENTS,
  MonitoringCommitment,
  snapshotCarePlan,
} from './care-plan';

const ENV: CareEnvironment = {
  tempMinC: 22,
  tempMaxC: 32,
  humidityMinPct: 65,
  humidityMaxPct: 80,
  lightMinLux: 10000,
  lightMaxLux: 20000,
};

const WATER: CareTask = {
  category: 'WATERING',
  everyDays: 2,
  startDay: 1,
  detail: 'Tưới đẫm giá thể buổi sáng',
};

const SYSTEM_ROWS = [
  { code: 'OVERVIEW_PHOTO', scope: 'PLANT', source: 'SYSTEM' },
  { code: 'PLANT_CONDITION', scope: 'PLANT', source: 'SYSTEM' },
  { code: 'ENVIRONMENT', scope: 'REPORT', source: 'SYSTEM' },
];

/** Bỏ label (không khoá câu chữ), chỉ so code/scope/source + thứ tự. */
const shape = (rows: ReturnType<typeof buildReportRequirements>) =>
  rows.map(({ code, scope, source }) => ({ code, scope, source }));

describe('MONITORING_COMMITMENTS', () => {
  it('đúng 5 mục, đúng thứ tự đã chốt', () => {
    expect([...MONITORING_COMMITMENTS]).toEqual([
      'LEAF_PHOTO',
      'STEM_PHOTO',
      'ROOT_PHOTO',
      'SUBSTRATE_PHOTO',
      'WATER_QUALITY',
    ]);
  });
});

describe('hasMonitoringRules', () => {
  it('bản chụp có khoá monitoringCommitments là mảng → true, kể cả mảng rỗng', () => {
    expect(hasMonitoringRules({ monitoringCommitments: [] })).toBe(true);
    expect(hasMonitoringRules({ monitoringCommitments: ['ROOT_PHOTO'] })).toBe(
      true,
    );
  });

  it('không có bản chụp (null/undefined) → false', () => {
    expect(hasMonitoringRules(null)).toBe(false);
    expect(hasMonitoringRules(undefined)).toBe(false);
  });

  it('bản chụp cũ thiếu khoá → false', () => {
    expect(hasMonitoringRules({})).toBe(false);
    expect(hasMonitoringRules({ monitoringCommitments: undefined })).toBe(
      false,
    );
  });

  it('khoá có nhưng không phải mảng (null, chuỗi, object, số) → false', () => {
    expect(hasMonitoringRules({ monitoringCommitments: null })).toBe(false);
    expect(hasMonitoringRules({ monitoringCommitments: 'ROOT_PHOTO' })).toBe(
      false,
    );
    expect(hasMonitoringRules({ monitoringCommitments: {} })).toBe(false);
    expect(hasMonitoringRules({ monitoringCommitments: 0 })).toBe(false);
  });
});

describe('buildReportRequirements', () => {
  it('gói không tick gì, không cam kết số đo → chỉ 3 dòng SYSTEM đúng thứ tự', () => {
    expect(shape(buildReportRequirements([], []))).toEqual(SYSTEM_ROWS);
  });

  it('thứ tự SYSTEM → mục cam kết → số đo cam kết', () => {
    expect(
      shape(
        buildReportRequirements(
          ['ROOT_PHOTO', 'WATER_QUALITY'],
          ['leafCount', 'flowerCount'],
        ),
      ),
    ).toEqual([
      ...SYSTEM_ROWS,
      { code: 'ROOT_PHOTO', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'WATER_QUALITY', scope: 'REPORT', source: 'PACKAGE' },
      { code: 'leafCount', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'flowerCount', scope: 'PLANT', source: 'PACKAGE' },
    ]);
  });

  it('mục cam kết xếp theo thứ tự hằng, không theo thứ tự truyền vào', () => {
    const reversed = [...MONITORING_COMMITMENTS].reverse();

    expect(shape(buildReportRequirements(reversed, []))).toEqual([
      ...SYSTEM_ROWS,
      { code: 'LEAF_PHOTO', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'STEM_PHOTO', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'ROOT_PHOTO', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'SUBSTRATE_PHOTO', scope: 'PLANT', source: 'PACKAGE' },
      { code: 'WATER_QUALITY', scope: 'REPORT', source: 'PACKAGE' },
    ]);
  });

  it('số đo cam kết xếp theo thứ tự hằng COMMITTED_METRICS, code = tên field, scope PLANT', () => {
    const reversed = [...COMMITTED_METRICS].reverse();

    expect(shape(buildReportRequirements([], reversed))).toEqual([
      ...SYSTEM_ROWS,
      ...COMMITTED_METRICS.map((code) => ({
        code,
        scope: 'PLANT',
        source: 'PACKAGE',
      })),
    ]);
  });

  it('chỉ WATER_QUALITY có scope REPORT trong các mục cam kết', () => {
    const rows = buildReportRequirements([...MONITORING_COMMITMENTS], []);
    const packageRows = rows.filter((row) => row.source === 'PACKAGE');

    expect(
      packageRows.filter((row) => row.scope === 'REPORT').map((r) => r.code),
    ).toEqual(['WATER_QUALITY']);
  });

  it('tick đủ 5 mục + đủ 7 số đo → 3 + 5 + 7 = 15 dòng, không trùng code', () => {
    const rows = buildReportRequirements(
      [...MONITORING_COMMITMENTS],
      [...COMMITTED_METRICS],
    );

    expect(rows).toHaveLength(15);
    expect(new Set(rows.map((row) => row.code)).size).toBe(15);
    expect(rows.slice(0, 3).every((row) => row.source === 'SYSTEM')).toBe(true);
    expect(rows.slice(3).every((row) => row.source === 'PACKAGE')).toBe(true);
  });

  it('mọi dòng có label là chuỗi khác rỗng', () => {
    const rows = buildReportRequirements(
      [...MONITORING_COMMITMENTS],
      [...COMMITTED_METRICS],
    );

    for (const row of rows) {
      expect(typeof row.label).toBe('string');
      expect(row.label.trim().length).toBeGreaterThan(0);
    }
  });

  it('không sửa mảng đầu vào', () => {
    const commitments: MonitoringCommitment[] = ['WATER_QUALITY', 'LEAF_PHOTO'];
    const metrics: CommittedMetric[] = ['flowerCount', 'leafCount'];

    buildReportRequirements(commitments, metrics);

    expect(commitments).toEqual(['WATER_QUALITY', 'LEAF_PHOTO']);
    expect(metrics).toEqual(['flowerCount', 'leafCount']);
  });
});

describe('snapshotCarePlan — monitoringCommitments', () => {
  const BASE = {
    careSchedule: [WATER],
    inclusions: ['Tưới'],
    exclusions: null,
    acceptanceConditions: ['Cây khoẻ'],
    careEnvironment: ENV,
    committedMetrics: ['leafCount'] as CommittedMetric[],
    suitableSpecies: null,
  };
  const snap = (extra: Partial<Parameters<typeof snapshotCarePlan>[0]>) =>
    snapshotCarePlan({ ...BASE, ...extra });

  it('gói cũ chưa có cột (undefined) → bản chụp ghi []', () => {
    expect(snap({})?.monitoringCommitments).toEqual([]);
  });

  it('cột null (gói lưu trước đợt này) → bản chụp ghi []', () => {
    expect(
      snap({ monitoringCommitments: null })?.monitoringCommitments,
    ).toEqual([]);
  });

  it('gói có tick → bản chụp giữ nguyên danh sách', () => {
    expect(
      snap({ monitoringCommitments: ['ROOT_PHOTO', 'WATER_QUALITY'] })
        ?.monitoringCommitments,
    ).toEqual(['ROOT_PHOTO', 'WATER_QUALITY']);
  });

  it('bản chụp mới luôn nằm trong phạm vi kiểm (hasMonitoringRules = true)', () => {
    expect(hasMonitoringRules(snap({}))).toBe(true);
    expect(hasMonitoringRules(snap({ monitoringCommitments: null }))).toBe(
      true,
    );
  });

  it('gói chưa khai lộ trình vẫn trả null như cũ → ngoài phạm vi kiểm', () => {
    const plan = snap({
      careSchedule: [],
      monitoringCommitments: ['ROOT_PHOTO'],
    });

    expect(plan).toBeNull();
    expect(hasMonitoringRules(plan)).toBe(false);
  });

  it('các khoá cũ của bản chụp không đổi', () => {
    expect(snap({ monitoringCommitments: ['LEAF_PHOTO'] })).toEqual({
      careSchedule: [WATER],
      inclusions: ['Tưới'],
      exclusions: null,
      acceptanceConditions: ['Cây khoẻ'],
      careEnvironment: ENV,
      committedMetrics: ['leafCount'],
      suitableSpecies: null,
      monitoringCommitments: ['LEAF_PHOTO'],
    });
  });
});
