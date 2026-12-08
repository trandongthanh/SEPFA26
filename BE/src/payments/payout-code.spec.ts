import type { EntityManager } from 'typeorm';
import {
  extractPayoutCode,
  generatePayoutCode,
  newPayoutCode,
} from './payout-code';

describe('payout-code', () => {
  it('sinh mã GIAINGAN + 8 hex hoa', () => {
    expect(generatePayoutCode()).toMatch(/^GIAINGAN[0-9A-F]{8}$/);
  });

  it('bóc mã từ nội dung MB thật (thêm đuôi "- Ma giao dich/ Trace …")', () => {
    expect(
      extractPayoutCode(
        'GIAINGAN5E6F7A8B TIEN CONG - Ma giao dich/ Trace 577093',
      ),
    ).toBe('GIAINGAN5E6F7A8B');
  });

  it('chữ thường / dán liền nhãn vẫn bóc đúng 8 hex đầu, trả chữ hoa', () => {
    expect(extractPayoutCode('ck giaingan5e6f7a8b tien cong')).toBe(
      'GIAINGAN5E6F7A8B',
    );
    expect(extractPayoutCode('GIAINGAN3C4D5E6FDENBU')).toBe('GIAINGAN3C4D5E6F');
  });

  it('không có mã hợp lệ → null (mã thử GIAINGANTEST0001 không phải hex, nội dung mặc định của MB)', () => {
    expect(extractPayoutCode('GIAINGANTEST0001 TIEN CONG')).toBeNull();
    expect(
      extractPayoutCode(
        'TRAN DONG THANH chuyen tien - Ma giao dich/ Trace 573941',
      ),
    ).toBeNull();
  });

  it('2 mã khác nhau trong một nội dung → null (không đoán); cùng một mã lặp lại → vẫn nhận', () => {
    expect(
      extractPayoutCode('Chuyen GIAINGAN11111111 thay GIAINGAN22222222'),
    ).toBeNull();
    expect(extractPayoutCode('GIAINGAN1A1A1A1A giaingan1a1a1a1a')).toBe(
      'GIAINGAN1A1A1A1A',
    );
  });

  it('không bắt nhầm mã tiền vào (LANCARE / BAODAM / ADDON)', () => {
    expect(
      extractPayoutCode('LANCARE7A2B9C1D BAODAM1A2B3C4D ADDON1A2B3C4D'),
    ).toBeNull();
  });

  it('newPayoutCode: mã đã có thì sinh lại', async () => {
    const exists = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const code = await newPayoutCode({ exists } as unknown as EntityManager);
    expect(code).toMatch(/^GIAINGAN[0-9A-F]{8}$/);
    expect(exists).toHaveBeenCalledTimes(2);
  });

  it('newPayoutCode: trùng 5 lần liền → lỗi (không lặp vô hạn)', async () => {
    const exists = jest.fn().mockResolvedValue(true);
    await expect(
      newPayoutCode({ exists } as unknown as EntityManager),
    ).rejects.toThrow();
    expect(exists).toHaveBeenCalledTimes(5);
  });
});
