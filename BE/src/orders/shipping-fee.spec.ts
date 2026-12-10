import {
  computeShippingFee,
  haversineKm,
  maxPickupKm,
  pickTier,
  ROAD_FACTOR,
  ShippingTier,
  validateShippingTiers,
} from './shipping-fee';
import { NEW_DEFAULT_SHIPPING_TIERS } from '../seeds/shipping-rate-defaults';

// Bộ bậc giá mẫu để thử toán (không phải bảng seed hiện tại): 3 bậc, bậc 2→3 khớp phí tại 15 km.
const TIERS: ShippingTier[] = [
  { minKm: '0.00', maxKm: '5.00', baseFee: '20000', perKmFee: '0' },
  { minKm: '5.00', maxKm: '15.00', baseFee: '20000', perKmFee: '3000' },
  { minKm: '15.00', maxKm: null, baseFee: '50000', perKmFee: '2500' },
];

describe('pickTier', () => {
  it('0 km → bậc đầu', () => {
    expect(pickTier(TIERS, 0)).toBe(TIERS[0]);
  });

  it('4.99 km → bậc 1; đúng ranh 5 km → bậc 2 (nửa khoảng [min, max))', () => {
    expect(pickTier(TIERS, 4.99)).toBe(TIERS[0]);
    expect(pickTier(TIERS, 5)).toBe(TIERS[1]);
  });

  it('bậc cuối maxKm=null nhận mọi km lớn', () => {
    expect(pickTier(TIERS, 15)).toBe(TIERS[2]);
    expect(pickTier(TIERS, 999)).toBe(TIERS[2]);
  });

  it('danh sách rỗng / km âm → undefined (service sẽ báo lỗi cấu hình)', () => {
    expect(pickTier([], 3)).toBeUndefined();
    expect(pickTier(TIERS, -1)).toBeUndefined();
  });

  it('bậc cuối có maxKm (trần) → km ≥ trần trả undefined', () => {
    const capped: ShippingTier[] = [
      { minKm: '0', maxKm: '5', baseFee: '10000', perKmFee: '0' },
      { minKm: '5', maxKm: '20', baseFee: '30000', perKmFee: '0' },
    ];
    expect(pickTier(capped, 19.99)).toBe(capped[1]);
    expect(pickTier(capped, 20)).toBeUndefined();
    expect(pickTier(capped, 25)).toBeUndefined();
  });
});

describe('computeShippingFee', () => {
  it('trong bậc phẳng: 3 km → 20.000đ', () => {
    expect(computeShippingFee(TIERS[0], 3)).toBe(20000);
  });

  it('ví dụ chuẩn trong sơ đồ: 12 km → 20.000 + 7×3.000 = 41.000đ', () => {
    expect(computeShippingFee(TIERS[1], 12)).toBe(41000);
  });

  it('bộ mẫu này khớp phí tại ranh 15 km: bậc 2 và bậc 3 cùng ra 50.000đ', () => {
    expect(computeShippingFee(TIERS[1], 15)).toBe(50000);
    expect(computeShippingFee(TIERS[2], 15)).toBe(50000);
  });

  it('làm tròn HALF_UP về đồng nguyên: 5.5005 km lẻ → số nguyên', () => {
    // 20.000 + 0,5005 × 3.000 = 21.501,5 → 21.502 (số cứng, không tính lại bằng công thức).
    const fee = computeShippingFee(TIERS[1], 5.5005);
    expect(Number.isInteger(fee)).toBe(true);
    expect(fee).toBe(21502);
  });

  it('block km lẻ thập phân không dính sai số float: vượt đúng 0,60 km = 3 block 0,20 km → 25.000đ', () => {
    const tier: ShippingTier = {
      minKm: '0.50',
      maxKm: null,
      baseFee: '10000',
      perKmFee: '5000',
      billingUnitKm: '0.20',
    };
    // Float thuần: (1.1 − 0.5) / 0.2 = 3.0000000000000004 → ceil ra 4 block (30.000đ, thu dư).
    expect(computeShippingFee(tier, 1.1)).toBe(25000);
    // Vượt 0,61 km → sang block thứ 4.
    expect(computeShippingFee(tier, 1.11)).toBe(30000);
  });

  it('block 0,30 km, minKm 0,03, km 0,33 → đúng 1 block', () => {
    const tier: ShippingTier = {
      minKm: '0.03',
      maxKm: null,
      baseFee: '0',
      perKmFee: '1000',
      billingUnitKm: '0.30',
    };
    expect(computeShippingFee(tier, 0.33)).toBe(1000);
  });
});

describe('bảng giá cũ trước đợt giảm 10 lần (100k / 300k / 1tr / +500k mỗi 5 km)', () => {
  const pricing: ShippingTier[] = [
    { minKm: '0', maxKm: '1', baseFee: '100000', perKmFee: '0' },
    { minKm: '1', maxKm: '5', baseFee: '300000', perKmFee: '0' },
    { minKm: '5', maxKm: '10', baseFee: '1000000', perKmFee: '0' },
    {
      minKm: '10',
      maxKm: null,
      baseFee: '1000000',
      perKmFee: '500000',
      billingUnitKm: '5',
    },
  ];

  it('phí tính 1 lần cho cả đơn: 4 km → 300.000đ dù đơn 1 hay 3 cây (hàm không nhận số cây)', () => {
    expect(computeShippingFee(pickTier(pricing, 4)!, 4)).toBe(300000);
    expect(computeShippingFee.length).toBe(2);
  });

  it('trên 10 km cộng 500.000đ cho mỗi block 5 km (không nhân số cây)', () => {
    expect(computeShippingFee(pickTier(pricing, 10)!, 10)).toBe(1000000);
    expect(computeShippingFee(pickTier(pricing, 10.1)!, 10.1)).toBe(1500000);
    expect(computeShippingFee(pickTier(pricing, 16)!, 16)).toBe(2000000);
  });
});

describe('bảng giá seed hiện tại (10k / 30k / 100k / 100k + 50k mỗi 5 km)', () => {
  // Dùng CHUNG hằng với seed-shipping-rates.ts: sửa nhầm bảng seed thì test này đỏ.
  const pricing: ShippingTier[] = [...NEW_DEFAULT_SHIPPING_TIERS];
  const fee = (km: number) => computeShippingFee(pickTier(pricing, km)!, km);

  it.each([
    [0, 10000],
    [0.99, 10000],
    [1, 30000],
    [4.99, 30000],
    [5, 100000],
    [10, 100000],
    [10.01, 150000],
    [12, 150000],
    // Đúng bội số 5 km vượt (10 + 5): tròn 1 block, không nhảy sang 200.000đ.
    [15, 150000],
    [15.01, 200000],
  ])(
    '%s km → %sđ (nhảy bậc tại ranh, km đúng ranh thuộc bậc trên)',
    (km, expected) => {
      expect(fee(km)).toBe(expected);
    },
  );

  it('bậc cuối không trần', () => {
    expect(maxPickupKm(pricing)).toBeNull();
  });
});

describe('validateShippingTiers', () => {
  const code = (fn: () => void) => {
    try {
      fn();
    } catch (err) {
      return (err as Error).message;
    }
    return 'OK';
  };

  it('hợp lệ: bảng seed (bậc cuối không trần) không ném lỗi', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 5, maxKm: 10 },
          { minKm: 0, maxKm: 1 },
          { minKm: 1, maxKm: 5 },
          { minKm: 10, maxKm: null },
        ]),
      ),
    ).toBe('OK');
  });

  it('hợp lệ: bậc cuối có maxKm (= trần khoảng cách)', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 5 },
          { minKm: 5, maxKm: 30 },
        ]),
      ),
    ).toBe('OK');
  });

  it('không có bậc bật → SHIPPING_RATE_NO_ACTIVE_TIER', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 5, isActive: false },
          { minKm: 5, maxKm: null, isActive: false },
        ]),
      ),
    ).toBe('SHIPPING_RATE_NO_ACTIVE_TIER');
    expect(code(() => validateShippingTiers([]))).toBe(
      'SHIPPING_RATE_NO_ACTIVE_TIER',
    );
  });

  it('bậc bật đầu không bắt đầu từ 0 → SHIPPING_RATE_MUST_START_AT_ZERO (kể cả do tắt bậc 0)', () => {
    expect(code(() => validateShippingTiers([{ minKm: 1, maxKm: null }]))).toBe(
      'SHIPPING_RATE_MUST_START_AT_ZERO',
    );
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 1, isActive: false },
          { minKm: 1, maxKm: null },
        ]),
      ),
    ).toBe('SHIPPING_RATE_MUST_START_AT_ZERO');
  });

  it('tắt bậc giữa làm hở → SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 1 },
          { minKm: 1, maxKm: 5, isActive: false },
          { minKm: 5, maxKm: null },
        ]),
      ),
    ).toBe('SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS');
  });

  it('chồng lấn, hoặc bậc bật chưa phải cuối mà maxKm rỗng → SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 6 },
          { minKm: 5, maxKm: null },
        ]),
      ),
    ).toBe('SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS');
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: null },
          { minKm: 5, maxKm: null },
        ]),
      ),
    ).toBe('SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS');
  });

  it('bậc tắt được bỏ qua khi kiểm liền nhau / bắt đầu từ 0', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 5 },
          { minKm: 5, maxKm: null },
          // Bậc tắt chồng lên, lệch ranh — không ảnh hưởng.
          { minKm: 3, maxKm: 40, isActive: false },
        ]),
      ),
    ).toBe('OK');
  });

  it('hai bậc bật trùng minKm → SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 5 },
          { minKm: 0, maxKm: 10 },
        ]),
      ),
    ).toBe('SHIPPING_RATE_RANGES_MUST_BE_CONTIGUOUS');
  });

  it('ranh lẻ thập phân so theo centi-km: 0,1 + 0,2 vẫn nối liền với 0,3', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 0.1 + 0.2 },
          { minKm: 0.3, maxKm: null },
        ]),
      ),
    ).toBe('OK');
  });

  it('minKm âm (kể cả bậc tắt) → SHIPPING_RATE_RANGE_INVALID', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: null },
          { minKm: -1, maxKm: 3, isActive: false },
        ]),
      ),
    ).toBe('SHIPPING_RATE_RANGE_INVALID');
  });

  it('maxKm ≤ minKm → SHIPPING_RATE_RANGE_INVALID (cả bậc tắt)', () => {
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: 5 },
          { minKm: 5, maxKm: 5 },
        ]),
      ),
    ).toBe('SHIPPING_RATE_RANGE_INVALID');
    expect(
      code(() =>
        validateShippingTiers([
          { minKm: 0, maxKm: null },
          { minKm: 8, maxKm: 3, isActive: false },
        ]),
      ),
    ).toBe('SHIPPING_RATE_RANGE_INVALID');
  });
});

describe('maxPickupKm', () => {
  it('bậc cuối maxKm null → null (không trần)', () => {
    expect(maxPickupKm(TIERS)).toBeNull();
  });

  it('bậc cuối có maxKm → trả số đó, không phụ thuộc thứ tự truyền vào', () => {
    expect(
      maxPickupKm([
        { minKm: '5.00', maxKm: '20.00' },
        { minKm: '0.00', maxKm: '5.00' },
      ]),
    ).toBe(20);
  });

  it('danh sách rỗng → null', () => {
    expect(maxPickupKm([])).toBeNull();
  });

  it('DB lệch luật: có bậc bật không trần ở bất kỳ đâu → null (không chặn 25 km oan)', () => {
    expect(
      maxPickupKm([
        { minKm: '0.00', maxKm: null },
        { minKm: '5.00', maxKm: '20.00' },
      ]),
    ).toBeNull();
    // Trùng minKm, thứ tự dòng nào cũng ra cùng kết quả.
    const dup = [
      { minKm: '5.00', maxKm: null },
      { minKm: '5.00', maxKm: '20.00' },
    ];
    expect(maxPickupKm(dup)).toBeNull();
    expect(maxPickupKm([...dup].reverse())).toBeNull();
  });

  it('DB lệch luật: các bậc chồng lấn đều có trần → lấy maxKm lớn nhất', () => {
    expect(
      maxPickupKm([
        { minKm: '0.00', maxKm: '30.00' },
        { minKm: '5.00', maxKm: '20.00' },
      ]),
    ).toBe(30);
  });
});

describe('haversineKm (fallback đường chim bay khi thiếu Google key)', () => {
  it('cùng 1 điểm → 0 km', () => {
    const p = { lat: 10.7769, lng: 106.7009 };
    expect(haversineKm(p, p)).toBe(0);
  });

  it('Bến Thành → Củ Chi ~ 35–45 km chim bay (sanity check thực địa)', () => {
    const benThanh = { lat: 10.7723, lng: 106.698 };
    const cuChi = { lat: 11.0123, lng: 106.4921 };
    const km = haversineKm(benThanh, cuChi);
    expect(km).toBeGreaterThan(30);
    expect(km).toBeLessThan(45);
  });

  it('đối xứng: A→B = B→A', () => {
    const a = { lat: 10.5, lng: 106.5 };
    const b = { lat: 11.2, lng: 107.1 };
    expect(haversineKm(a, b)).toBeCloseTo(haversineKm(b, a), 10);
  });

  it('hệ số bù đường thực tế là 1.3 (SPEC_MASTER)', () => {
    expect(ROAD_FACTOR).toBe(1.3);
  });
});
