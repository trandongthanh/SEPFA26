import { createHmac } from 'node:crypto';
import {
  MONITORING_COMMITMENTS,
  MonitoringCommitment,
} from '../providers/care-plan';
import {
  findCommitmentGaps,
  findDuplicatePhotoKeys,
  parseCloudinaryPublicId,
  periodCode,
  photosUploadedBefore,
} from './monitoring.rules';

const CLOUD = 'lancare';
const SECRET = 'test-monitoring-secret-0123456789';

const PLANT_A = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Lan A' };
const PLANT_B = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Lan B' };

/** P(types) = cây có ảnh các loại đó. */
const P = (plant: { id: string }, ...types: string[]) => ({
  plantId: plant.id,
  photos: types.map((evidenceType) => ({ evidenceType })),
});

const gap = (
  item: MonitoringCommitment,
  plant: { id: string; name: string } | null,
) => ({
  item,
  plantId: plant?.id ?? null,
  plantName: plant?.name ?? null,
  source: 'PACKAGE',
});

const riskGap = (
  item: MonitoringCommitment,
  plant: { id: string; name: string },
) => ({ item, plantId: plant.id, plantName: plant.name, source: 'RISK_FLAG' });

describe('findCommitmentGaps', () => {
  it('cây gắn cờ [ROOT], gói không cam kết → thiếu ảnh rễ báo nguồn RISK_FLAG', () => {
    expect(
      findCommitmentGaps([], [{ ...PLANT_A, riskParts: ['ROOT'] }, PLANT_B], {
        plants: [P(PLANT_A, 'OVERVIEW'), P(PLANT_B, 'OVERVIEW')],
      }),
    ).toEqual([riskGap('ROOT_PHOTO', PLANT_A)]);
  });

  it('cây gắn cờ [LEAF, ROOT] có đủ ảnh cận → không thiếu', () => {
    expect(
      findCommitmentGaps([], [{ ...PLANT_A, riskParts: ['LEAF', 'ROOT'] }], {
        plants: [P(PLANT_A, 'OVERVIEW', 'LEAF', 'ROOT')],
      }),
    ).toEqual([]);
  });

  it('gói đã cam kết ảnh rễ + cây gắn cờ rễ → chỉ 1 dòng PACKAGE, không trùng', () => {
    expect(
      findCommitmentGaps(
        ['ROOT_PHOTO'],
        [{ ...PLANT_A, riskParts: ['ROOT'] }],
        {
          plants: [P(PLANT_A, 'OVERVIEW')],
        },
      ),
    ).toEqual([gap('ROOT_PHOTO', PLANT_A)]);
  });

  it('gói không tick mục nào → không thiếu gì, kể cả khi không có pH/EC', () => {
    expect(
      findCommitmentGaps([], [PLANT_A, PLANT_B], {
        plants: [P(PLANT_A, 'OVERVIEW'), P(PLANT_B, 'OVERVIEW')],
      }),
    ).toEqual([]);
  });

  it('ROOT_PHOTO: chỉ báo đúng cây thiếu ảnh rễ', () => {
    expect(
      findCommitmentGaps(['ROOT_PHOTO'], [PLANT_A, PLANT_B], {
        plants: [P(PLANT_A, 'OVERVIEW', 'ROOT'), P(PLANT_B, 'OVERVIEW')],
      }),
    ).toEqual([gap('ROOT_PHOTO', PLANT_B)]);
  });

  it('LEAF_PHOTO + SUBSTRATE_PHOTO, cây chỉ có ảnh toàn cảnh → 2 dòng, LEAF rồi SUBSTRATE', () => {
    expect(
      findCommitmentGaps(['LEAF_PHOTO', 'SUBSTRATE_PHOTO'], [PLANT_A], {
        plants: [P(PLANT_A, 'OVERVIEW')],
      }),
    ).toEqual([gap('LEAF_PHOTO', PLANT_A), gap('SUBSTRATE_PHOTO', PLANT_A)]);
  });

  it('WATER_QUALITY: có pH 6.2 nhưng thiếu EC → 1 dòng plantId null', () => {
    expect(
      findCommitmentGaps(['WATER_QUALITY'], [PLANT_A, PLANT_B], {
        waterPh: 6.2,
        plants: [P(PLANT_A, 'OVERVIEW'), P(PLANT_B, 'OVERVIEW')],
      }),
    ).toEqual([gap('WATER_QUALITY', null)]);
  });

  it('WATER_QUALITY: pH 0 và EC 0 là hợp lệ (nước RO)', () => {
    expect(
      findCommitmentGaps(['WATER_QUALITY'], [PLANT_A], {
        waterPh: 0,
        waterEc: 0,
        plants: [P(PLANT_A, 'OVERVIEW')],
      }),
    ).toEqual([]);
  });

  it.each([
    ['thiếu pH, có EC', { waterEc: 1.2 }],
    ['pH null, có EC', { waterPh: null, waterEc: 1.2 }],
    ['có pH, EC null', { waterPh: 6.2, waterEc: null }],
    ['thiếu cả hai', {}],
    ['cả hai null', { waterPh: null, waterEc: null }],
  ])('WATER_QUALITY: %s → vẫn chỉ đúng 1 dòng', (_ten, water) => {
    expect(
      findCommitmentGaps(['WATER_QUALITY'], [PLANT_A, PLANT_B], {
        ...water,
        plants: [P(PLANT_A, 'OVERVIEW'), P(PLANT_B, 'OVERVIEW')],
      }),
    ).toEqual([gap('WATER_QUALITY', null)]);
  });

  it('WATER_QUALITY + LEAF_PHOTO thiếu cả hai → LEAF từng cây trước, WATER sau (theo thứ tự hằng, không theo thứ tự truyền vào)', () => {
    expect(
      findCommitmentGaps(['WATER_QUALITY', 'LEAF_PHOTO'], [PLANT_A, PLANT_B], {
        plants: [P(PLANT_A, 'OVERVIEW'), P(PLANT_B, 'OVERVIEW')],
      }),
    ).toEqual([
      gap('LEAF_PHOTO', PLANT_A),
      gap('LEAF_PHOTO', PLANT_B),
      gap('WATER_QUALITY', null),
    ]);
  });

  it('tick đủ 5 mục theo thứ tự ngược, báo cáo trống → đúng thứ tự hằng, mỗi mục ảnh duyệt cây theo thứ tự inCarePlants', () => {
    const reversed = [...MONITORING_COMMITMENTS].reverse();
    expect(
      findCommitmentGaps(reversed, [PLANT_B, PLANT_A], {
        plants: [P(PLANT_A), P(PLANT_B)],
      }),
    ).toEqual([
      gap('LEAF_PHOTO', PLANT_B),
      gap('LEAF_PHOTO', PLANT_A),
      gap('STEM_PHOTO', PLANT_B),
      gap('STEM_PHOTO', PLANT_A),
      gap('ROOT_PHOTO', PLANT_B),
      gap('ROOT_PHOTO', PLANT_A),
      gap('SUBSTRATE_PHOTO', PLANT_B),
      gap('SUBSTRATE_PHOTO', PLANT_A),
      gap('WATER_QUALITY', null),
    ]);
  });

  it('mỗi mục ảnh cần đúng loại của nó: LEAF/STEM/ROOT/SUBSTRATE', () => {
    const all: MonitoringCommitment[] = [
      'LEAF_PHOTO',
      'STEM_PHOTO',
      'ROOT_PHOTO',
      'SUBSTRATE_PHOTO',
    ];
    const only = (type: string) =>
      findCommitmentGaps(all, [PLANT_A], {
        plants: [P(PLANT_A, 'OVERVIEW', type)],
      }).map((g) => g.item);

    expect(only('LEAF')).toEqual([
      'STEM_PHOTO',
      'ROOT_PHOTO',
      'SUBSTRATE_PHOTO',
    ]);
    expect(only('STEM')).toEqual([
      'LEAF_PHOTO',
      'ROOT_PHOTO',
      'SUBSTRATE_PHOTO',
    ]);
    expect(only('ROOT')).toEqual([
      'LEAF_PHOTO',
      'STEM_PHOTO',
      'SUBSTRATE_PHOTO',
    ]);
    expect(only('SUBSTRATE')).toEqual([
      'LEAF_PHOTO',
      'STEM_PHOTO',
      'ROOT_PHOTO',
    ]);
  });

  it('ảnh cận (CLOSE_UP) / toàn cảnh không thay được ảnh cam kết', () => {
    expect(
      findCommitmentGaps(['LEAF_PHOTO', 'SUBSTRATE_PHOTO'], [PLANT_A], {
        plants: [P(PLANT_A, 'OVERVIEW', 'CLOSE_UP')],
      }),
    ).toEqual([gap('LEAF_PHOTO', PLANT_A), gap('SUBSTRATE_PHOTO', PLANT_A)]);
  });

  it('đủ ảnh + đủ pH/EC → không thiếu; nhiều ảnh cùng loại vẫn chỉ cần ≥ 1', () => {
    expect(
      findCommitmentGaps([...MONITORING_COMMITMENTS], [PLANT_A, PLANT_B], {
        waterPh: 6.2,
        waterEc: 0.8,
        plants: [
          P(PLANT_A, 'OVERVIEW', 'LEAF', 'LEAF', 'STEM', 'ROOT', 'SUBSTRATE'),
          P(PLANT_B, 'SUBSTRATE', 'ROOT', 'STEM', 'LEAF', 'OVERVIEW'),
        ],
      }),
    ).toEqual([]);
  });

  it('cây đang chăm không có trong báo cáo → coi như không có ảnh', () => {
    expect(
      findCommitmentGaps(['ROOT_PHOTO'], [PLANT_A, PLANT_B], {
        plants: [P(PLANT_A, 'ROOT')],
      }),
    ).toEqual([gap('ROOT_PHOTO', PLANT_B)]);
  });

  it('cây trong báo cáo nhưng không thuộc cây đang chăm (bị từ chối lúc nhận) → bỏ qua, không đòi', () => {
    const rejected = {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      name: 'Lan C',
    };
    expect(
      findCommitmentGaps(['ROOT_PHOTO'], [PLANT_A], {
        plants: [P(PLANT_A, 'ROOT'), P(rejected, 'OVERVIEW')],
      }),
    ).toEqual([]);
  });

  it('ảnh rễ của cây khác không bù được cho cây thiếu', () => {
    expect(
      findCommitmentGaps(['ROOT_PHOTO'], [PLANT_A, PLANT_B], {
        plants: [P(PLANT_A, 'ROOT', 'ROOT'), P(PLANT_B, 'OVERVIEW')],
      }),
    ).toEqual([gap('ROOT_PHOTO', PLANT_B)]);
  });

  it('không còn cây đang chăm: mục ảnh không sinh dòng nào, WATER_QUALITY vẫn kiểm', () => {
    expect(
      findCommitmentGaps(['LEAF_PHOTO', 'WATER_QUALITY'], [], { plants: [] }),
    ).toEqual([gap('WATER_QUALITY', null)]);
  });
});

describe('parseCloudinaryPublicId', () => {
  const BASE = 'https://res.cloudinary.com/lancare/image/upload';
  const ID = 'lancare-hub/provider-documents/abc123';

  it('link chuẩn có version → publicId (bỏ version và đuôi)', () => {
    expect(
      parseCloudinaryPublicId(`${BASE}/v1765600000/${ID}.jpg`, CLOUD),
    ).toBe(ID);
  });

  it('version viết hoa `V…/` không phải version (CDN coi là thư mục, ảnh 404) → khoá khác, Cloudinary sẽ báo NOT_FOUND', () => {
    expect(
      parseCloudinaryPublicId(`${BASE}/V1765600000/${ID}.jpg`, CLOUD),
    ).toBe(`V1765600000/${ID}`);
  });

  it('host / đường dẫn phân biệt hoa thường: IMAGE/UPLOAD, cloud viết hoa → null', () => {
    expect(
      parseCloudinaryPublicId(
        `https://res.cloudinary.com/lancare/IMAGE/UPLOAD/${ID}.jpg`,
        CLOUD,
      ),
    ).toBeNull();
    expect(
      parseCloudinaryPublicId(
        `https://res.cloudinary.com/LANCARE/image/upload/${ID}.jpg`,
        CLOUD,
      ),
    ).toBeNull();
  });

  it('bỏ `v…/` → cùng publicId', () => {
    expect(parseCloudinaryPublicId(`${BASE}/${ID}.jpg`, CLOUD)).toBe(ID);
  });

  it.each(['jpg', 'jpeg', 'png', 'webp', 'PNG', 'JPG', 'JPEG', 'WebP', 'Jpg'])(
    'đuôi .%s (không phân biệt hoa thường) → cùng publicId',
    (ext) => {
      expect(
        parseCloudinaryPublicId(`${BASE}/v1765600000/${ID}.${ext}`, CLOUD),
      ).toBe(ID);
      expect(parseCloudinaryPublicId(`${BASE}/${ID}.${ext}`, CLOUD)).toBe(ID);
    },
  );

  it('publicId có gạch dưới, gạch ngang, chữ hoa, không thư mục', () => {
    expect(parseCloudinaryPublicId(`${BASE}/v1/Anh_Re-01.webp`, CLOUD)).toBe(
      'Anh_Re-01',
    );
    expect(parseCloudinaryPublicId(`${BASE}/a/b/c/d.png`, CLOUD)).toBe(
      'a/b/c/d',
    );
  });

  it('đổi version hoặc đổi đuôi không đổi được khoá (không lách được kiểm trùng)', () => {
    const keys = [
      `${BASE}/v1765600000/${ID}.jpg`,
      `${BASE}/v1765699999/${ID}.jpg`,
      `${BASE}/${ID}.png`,
      `${BASE}/v1/${ID}.WEBP`,
    ].map((url) => parseCloudinaryPublicId(url, CLOUD));
    expect(new Set(keys)).toEqual(new Set([ID]));
  });

  it.each([
    [
      'cloud khác',
      `https://res.cloudinary.com/other-cloud/image/upload/v1765600000/${ID}.jpg`,
    ],
    ['host example.com', `https://example.com/lancare/image/upload/${ID}.jpg`],
    [
      'host giả dạng (đuôi host khác)',
      `https://res.cloudinary.com.evil.io/lancare/image/upload/${ID}.jpg`,
    ],
    [
      'http://',
      `http://res.cloudinary.com/lancare/image/upload/v1765600000/${ID}.jpg`,
    ],
    [
      'video/upload',
      `https://res.cloudinary.com/lancare/video/upload/v1765600000/${ID}.jpg`,
    ],
    [
      'image/fetch',
      `https://res.cloudinary.com/lancare/image/fetch/v1765600000/${ID}.jpg`,
    ],
    ['query ?a=1', `${BASE}/v1765600000/${ID}.jpg?a=1`],
    ['fragment #x', `${BASE}/v1765600000/${ID}.jpg#x`],
    ['transformation c_scale,w_100/', `${BASE}/c_scale,w_100/${ID}.jpg`],
    [
      'transformation trước version',
      `${BASE}/c_scale,w_100/v1765600000/${ID}.jpg`,
    ],
    ['không đuôi', `${BASE}/v1765600000/${ID}`],
    ['.gif', `${BASE}/v1765600000/${ID}.gif`],
    ['.mp4', `${BASE}/v1765600000/${ID}.mp4`],
    ['hai đuôi .jpg.gif', `${BASE}/${ID}.jpg.gif`],
    ['dấu chấm trong publicId', `${BASE}/a.b.jpg`],
    ['ký tự mã hoá %20', `${BASE}/a%20b.jpg`],
    ['publicId rỗng', `${BASE}/.jpg`],
    ['có khoảng trắng đầu', ` ${BASE}/${ID}.jpg`],
    ['có khoảng trắng cuối', `${BASE}/${ID}.jpg `],
    ['có xuống dòng cuối', `${BASE}/${ID}.jpg\n`],
    ['link đúng nằm ở dòng 2', `x\n${BASE}/${ID}.jpg`],
    ['HTTPS viết hoa host khác', `https://RES.CLOUDINARY.COM.evil/${ID}.jpg`],
    ['chuỗi rỗng', ''],
    ['không phải link', 'abc123'],
  ])('%s → null', (_ten, url) => {
    expect(parseCloudinaryPublicId(url, CLOUD)).toBeNull();
  });

  it('cloud lấy theo tham số: cùng link, cloud khác tên → null', () => {
    const url = `${BASE}/v1765600000/${ID}.jpg`;
    expect(parseCloudinaryPublicId(url, 'lancare')).toBe(ID);
    expect(parseCloudinaryPublicId(url, 'lancare2')).toBeNull();
    expect(parseCloudinaryPublicId(url, 'lancar')).toBeNull();
  });

  // Tự chọn (đặc tả chỉ ghi `<cloud>`): tên cloud phải được escape khi ghép regex,
  // dấu chấm trong tên cloud không được khớp ký tự bất kỳ.
  it('tên cloud có ký tự đặc biệt của regex được so đúng nguyên văn', () => {
    expect(
      parseCloudinaryPublicId(
        'https://res.cloudinary.com/lanXcare/image/upload/abc.jpg',
        'lan.care',
      ),
    ).toBeNull();
    expect(
      parseCloudinaryPublicId(
        'https://res.cloudinary.com/lan.care/image/upload/abc.jpg',
        'lan.care',
      ),
    ).toBe('abc');
  });
});

describe('findDuplicatePhotoKeys', () => {
  it('trả các khoá xuất hiện ≥ 2 lần, theo thứ tự lần đầu xuất hiện, mỗi khoá 1 lần', () => {
    expect(findDuplicatePhotoKeys(['a', 'b', 'a', 'a', 'c', 'b'])).toEqual([
      'a',
      'b',
    ]);
  });

  it('thứ tự theo lần ĐẦU xuất hiện của khoá, không theo lúc phát hiện trùng', () => {
    // 'b' bị phát hiện trùng trước ('b' lần 2 ở vị trí 2) nhưng 'a' xuất hiện trước.
    expect(findDuplicatePhotoKeys(['a', 'b', 'b', 'a'])).toEqual(['a', 'b']);
  });

  it('mảng rỗng → []', () => {
    expect(findDuplicatePhotoKeys([])).toEqual([]);
  });

  it('không trùng → []', () => {
    expect(findDuplicatePhotoKeys(['a', 'b'])).toEqual([]);
  });

  it('so nguyên văn (phân biệt hoa thường) và không sửa mảng đầu vào', () => {
    const keys = ['a', 'A', 'a'];
    expect(findDuplicatePhotoKeys(keys)).toEqual(['a']);
    expect(keys).toEqual(['a', 'A', 'a']);
  });
});

describe('photosUploadedBefore', () => {
  const WINDOW_OPEN = new Date('2026-12-12T17:00:00Z');

  it('chỉ ảnh tải TRƯỚC mốc mở cửa sổ; đúng bằng mốc là hợp lệ (so nghiêm <)', () => {
    const uploadedAt = new Map<string, Date>([
      ['x', new Date('2026-12-12T16:59:59Z')],
      ['y', new Date('2026-12-12T17:00:00Z')],
      ['z', new Date('2026-12-12T17:00:01Z')],
    ]);
    expect(photosUploadedBefore(uploadedAt, WINDOW_OPEN)).toEqual(['x']);
  });

  it('sát mốc 1 mili giây: trước mốc bị bắt, bằng mốc thì không', () => {
    const uploadedAt = new Map<string, Date>([
      ['truoc-1ms', new Date('2026-12-12T16:59:59.999Z')],
      ['dung-moc', new Date('2026-12-12T17:00:00.000Z')],
      ['sau-1ms', new Date('2026-12-12T17:00:00.001Z')],
    ]);
    expect(photosUploadedBefore(uploadedAt, WINDOW_OPEN)).toEqual([
      'truoc-1ms',
    ]);
  });

  it('nhiều ảnh trước mốc → theo thứ tự của Map (không sắp theo giờ hay tên)', () => {
    const uploadedAt = new Map<string, Date>([
      ['z', new Date('2026-12-12T10:00:00Z')],
      ['ok', new Date('2026-12-12T18:00:00Z')],
      ['a', new Date('2026-12-01T00:00:00Z')],
      ['m', new Date('2026-12-12T16:00:00Z')],
    ]);
    expect(photosUploadedBefore(uploadedAt, WINDOW_OPEN)).toEqual([
      'z',
      'a',
      'm',
    ]);
  });

  it('Map rỗng → []; mọi ảnh sau mốc → []', () => {
    expect(photosUploadedBefore(new Map(), WINDOW_OPEN)).toEqual([]);
    expect(
      photosUploadedBefore(
        new Map([['a', new Date('2026-12-13T00:00:00Z')]]),
        WINDOW_OPEN,
      ),
    ).toEqual([]);
  });
});

describe('periodCode', () => {
  const ORDER_1 = '11111111-1111-4111-8111-111111111111';
  const ORDER_2 = '22222222-2222-4222-8222-222222222222';

  it('giá trị cố định (tính trước bằng node:crypto) — đổi công thức là đỏ', () => {
    expect(periodCode(SECRET, ORDER_1, 1)).toBe('2019');
    expect(periodCode(SECRET, ORDER_1, 2)).toBe('2759');
    expect(periodCode(SECRET, ORDER_1, 7)).toBe('0802');
    expect(periodCode(SECRET, ORDER_2, 1)).toBe('9746');
  });

  it('giữ số 0 đầu (padStart 4)', () => {
    expect(periodCode(SECRET, ORDER_1, 7)).toBe('0802');
    expect(periodCode(SECRET, ORDER_1, 7)).toHaveLength(4);
  });

  it('kỳ 1..200 luôn là chuỗi đúng 4 chữ số và khớp công thức HMAC của plan', () => {
    for (let i = 1; i <= 200; i += 1) {
      const code = periodCode(SECRET, ORDER_1, i);
      expect(code).toMatch(/^\d{4}$/);
      const expected = String(
        createHmac('sha256', SECRET)
          .update(`${ORDER_1}:${i}`)
          .digest()
          .readUInt32BE(0) % 10000,
      ).padStart(4, '0');
      expect(code).toBe(expected);
    }
  });

  it('cùng đầu vào → cùng mã (không ngẫu nhiên)', () => {
    expect(periodCode(SECRET, ORDER_2, 3)).toBe(periodCode(SECRET, ORDER_2, 3));
  });

  it('đổi secret → mã đổi (với bộ mẫu cố định)', () => {
    expect(periodCode('another-monitoring-secret-9876543210', ORDER_1, 1)).toBe(
      '8244',
    );
    expect(periodCode(SECRET, ORDER_1, 1)).not.toBe(
      periodCode('another-monitoring-secret-9876543210', ORDER_1, 1),
    );
  });
});
