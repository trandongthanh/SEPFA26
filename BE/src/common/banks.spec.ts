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

  it('có MBBank 970422 và Vietcombank 970436 (đang dùng trong test)', () => {
    expect(isKnownBankBin('970422')).toBe(true);
    expect(isKnownBankBin('970436')).toBe(true);
  });

  it('BIN ngoài danh sách / rỗng → false', () => {
    expect(isKnownBankBin('999999')).toBe(false);
    expect(isKnownBankBin('')).toBe(false);
  });
});
