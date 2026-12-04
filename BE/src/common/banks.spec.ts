import { BANKS, BANK_BINS, isKnownBankBin } from './banks';

describe('BANKS — danh sách ngân hàng tĩnh', () => {
  it('mọi bin là 6 chữ số và không trùng', () => {
    for (const bank of BANKS) {
      expect(bank.bin).toMatch(/^\d{6}$/);
    }
    expect(new Set(BANK_BINS).size).toBe(BANKS.length);
  });

  it('mỗi ngân hàng có đủ code, shortName, name, logo', () => {
    for (const bank of BANKS) {
      expect(bank.code).toBeTruthy();
      expect(bank.shortName).toBeTruthy();
      expect(bank.name).toBeTruthy();
      expect(bank.logo).toMatch(/^https:\/\//);
    }
  });

  it('sắp theo shortName (đúng như Swagger GET /banks mô tả)', () => {
    const sorted = [...BANKS].sort((a, b) =>
      a.shortName.localeCompare(b.shortName),
    );
    expect(BANKS.map((bank) => bank.bin)).toEqual(
      sorted.map((bank) => bank.bin),
    );
  });

  it('name/shortName đã chuẩn hoá NFC và không thừa khoảng trắng', () => {
    for (const bank of BANKS) {
      for (const text of [bank.name, bank.shortName]) {
        expect(text).toBe(text.trim().normalize('NFC'));
        expect(text).not.toMatch(/\s{2,}/);
      }
    }
  });

  it('mỗi ngân hàng có transferSupported kiểu boolean', () => {
    for (const bank of BANKS) {
      expect(typeof bank.transferSupported).toBe('boolean');
    }
  });

  it('có MBBank 970422 và Vietcombank 970436 (đang dùng trong test)', () => {
    expect(isKnownBankBin('970422')).toBe(true);
    expect(isKnownBankBin('970436')).toBe(true);
  });

  it('BIN ngoài danh sách / rỗng → false', () => {
    expect(isKnownBankBin('999999')).toBe(false);
    expect(isKnownBankBin('')).toBe(false);
  });
});
