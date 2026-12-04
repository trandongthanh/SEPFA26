import {
  decideShippingRateSeed,
  LEGACY_DEFAULT_SHIPPING_TIERS,
  NEW_DEFAULT_SHIPPING_TIERS,
  sameTiers,
  type ShippingTierRow,
} from './shipping-rate-defaults';

const copy = (tiers: readonly ShippingTierRow[]): ShippingTierRow[] =>
  tiers.map((tier) => ({ ...tier }));

describe('decideShippingRateSeed — seed không ghi đè cấu hình admin', () => {
  it('bảng trống → INSERT', () => {
    expect(decideShippingRateSeed([])).toBe('INSERT');
  });

  it('đang đúng bảng mặc định mới → ALREADY_CURRENT (không xoá/ghi lại)', () => {
    expect(decideShippingRateSeed(copy(NEW_DEFAULT_SHIPPING_TIERS))).toBe(
      'ALREADY_CURRENT',
    );
  });

  it.each([0, 1])(
    'đúng bảng mặc định cũ #%s (đủ 6 cột) → REPLACE_LEGACY',
    (index) => {
      expect(
        decideShippingRateSeed(copy(LEGACY_DEFAULT_SHIPPING_TIERS[index])),
      ).toBe('REPLACE_LEGACY');
    },
  );

  it('thứ tự dòng đọc từ DB không ảnh hưởng', () => {
    const reversed = copy(LEGACY_DEFAULT_SHIPPING_TIERS[1]).reverse();
    expect(decideShippingRateSeed(reversed)).toBe('REPLACE_LEGACY');
  });

  it('bộ 100k admin chỉ đổi billingUnitKm bậc cuối 5 → 1 km → CUSTOM (không thay)', () => {
    const tiers = copy(LEGACY_DEFAULT_SHIPPING_TIERS[1]);
    tiers[3].billingUnitKm = '1.00';
    expect(decideShippingRateSeed(tiers)).toBe('CUSTOM');
  });

  it('bộ cũ admin tắt một bậc → CUSTOM', () => {
    const tiers = copy(LEGACY_DEFAULT_SHIPPING_TIERS[1]);
    tiers[2].isActive = false;
    expect(decideShippingRateSeed(tiers)).toBe('CUSTOM');
  });

  it('bộ cũ nhất admin đổi perKmFee bậc 2 → CUSTOM', () => {
    const tiers = copy(LEGACY_DEFAULT_SHIPPING_TIERS[0]);
    tiers[1].perKmFee = '4000';
    expect(decideShippingRateSeed(tiers)).toBe('CUSTOM');
  });

  it('bảng mới nhưng thêm một bậc tắt → CUSTOM', () => {
    const tiers = [
      ...copy(NEW_DEFAULT_SHIPPING_TIERS),
      {
        minKm: '3.00',
        maxKm: '40.00',
        baseFee: '99999',
        perKmFee: '0',
        billingUnitKm: null,
        isActive: false,
      },
    ];
    expect(decideShippingRateSeed(tiers)).toBe('CUSTOM');
  });
});

describe('sameTiers', () => {
  it('khác số dòng → false', () => {
    expect(
      sameTiers(
        copy(NEW_DEFAULT_SHIPPING_TIERS).slice(1),
        NEW_DEFAULT_SHIPPING_TIERS,
      ),
    ).toBe(false);
  });
});
