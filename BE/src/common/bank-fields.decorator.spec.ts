import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  IsOptionalBankAccount,
  IsOptionalBankBin,
} from './bank-fields.decorator';

class BankBody {
  @IsOptionalBankAccount()
  bankAccount?: string;

  @IsOptionalBankBin()
  bankBin?: string;
}

// Chạy đúng như ValidationPipe: transform trước rồi validate; trả giá trị sau transform + câu lỗi.
const check = (plain: object) => {
  const body = plainToInstance(BankBody, plain);
  const messages = validateSync(body).flatMap((error) =>
    Object.values(error.constraints ?? {}),
  );
  return { body, messages };
};

describe('IsOptionalBankAccount', () => {
  it.each([
    ['0123 456 789', '0123456789'],
    ['1903-1234-5678', '190312345678'],
    ['  0901234567  ', '0901234567'],
  ])('%j → lưu %j', (bankAccount, expected) => {
    const { body, messages } = check({ bankAccount });
    expect(messages).toEqual([]);
    expect(body.bankAccount).toBe(expected);
  });

  it('ký tự lạ (?, #, /, chữ có dấu) → một câu lỗi', () => {
    for (const bankAccount of ['0123?amount=1#', '0123/456', 'TÀIKHOẢN']) {
      expect(check({ bankAccount }).messages).toEqual([
        'bankAccount chỉ gồm chữ và số',
      ]);
    }
  });

  it('rỗng (kể cả toàn dấu cách / gạch) cho qua để luật bộ 3 báo BANK_INFO_CANNOT_BE_CLEARED', () => {
    for (const bankAccount of ['', '   ', ' - ']) {
      const { body, messages } = check({ bankAccount });
      expect(messages).toEqual([]);
      expect(body.bankAccount).toBe('');
    }
  });

  it('không gửi / null → bỏ qua; quá 50 ký tự → 400', () => {
    expect(check({}).messages).toEqual([]);
    expect(check({ bankAccount: null }).messages).toEqual([]);
    expect(check({ bankAccount: '1'.repeat(51) }).messages).toHaveLength(1);
  });
});

describe('IsOptionalBankBin', () => {
  it('BIN trong danh sách hoặc rỗng → hợp lệ', () => {
    expect(check({ bankBin: '970422' }).messages).toEqual([]);
    expect(check({ bankBin: ' 970436 ' }).messages).toEqual([]);
    expect(check({ bankBin: '' }).messages).toEqual([]);
  });

  it('sai định dạng → đúng một câu "phải gồm 6 chữ số"', () => {
    for (const bankBin of ['123', '97042a', 970422]) {
      expect(check({ bankBin }).messages).toEqual([
        'bankBin phải gồm 6 chữ số',
      ]);
    }
  });

  it('6 số nhưng ngoài danh sách → đúng một câu "không thuộc danh sách"', () => {
    expect(check({ bankBin: '999999' }).messages).toEqual([
      'bankBin không thuộc danh sách ngân hàng',
    ]);
  });
});
