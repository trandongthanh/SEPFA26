import { applyDecorators } from '@nestjs/common';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsOptional,
  IsString,
  MaxLength,
  ValidateBy,
  type ValidationArguments,
} from 'class-validator';
import {
  BANK_ACCOUNT_PATTERN,
  BANK_BIN_PATTERN,
  normalizeBankAccount,
} from './bank-info';
import { isKnownBankBin } from './banks';
import { toTrimmed } from './transforms';

// Dùng với @Transform: bỏ mọi khoảng trắng + dấu '-' trong số tài khoản trước khi validate.
const toBankAccount = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? normalizeBankAccount(value) : value;

/**
 * Trường bankAccount (không bắt buộc) dùng chung cho hồ sơ khách, hồ sơ vườn, form admin hoàn
 * tiền chưa khớp: chuẩn hoá rồi chỉ nhận chữ + số, tối đa 50 ký tự.
 * Chuỗi rỗng (kể cả "  " hay "-" sau chuẩn hoá) vẫn cho qua để luật bộ 3 trong bank-info.ts
 * báo BANK_INFO_CANNOT_BE_CLEARED / BANK_INFO_INCOMPLETE như cũ.
 */
export function IsOptionalBankAccount() {
  return applyDecorators(
    IsOptional(),
    Transform(toBankAccount),
    IsString(),
    MaxLength(50),
    ValidateBy({
      name: 'isBankAccount',
      validator: {
        // Không phải chuỗi thì để IsString báo — mỗi giá trị sai chỉ một câu lỗi về ký tự.
        validate: (value: unknown) =>
          typeof value !== 'string' ||
          value === '' ||
          BANK_ACCOUNT_PATTERN.test(value),
        defaultMessage: () => 'bankAccount chỉ gồm chữ và số',
      },
    }),
  );
}

/**
 * Trường bankBin (không bắt buộc): rỗng = không có BIN; có giá trị thì phải là BIN thuộc
 * danh sách GET /banks. Một giá trị sai chỉ trả MỘT câu lỗi.
 */
export function IsOptionalBankBin() {
  return applyDecorators(
    IsOptional(),
    Transform(toTrimmed),
    ValidateBy({
      name: 'isKnownBankBin',
      validator: {
        validate: (value: unknown) =>
          value === '' || (typeof value === 'string' && isKnownBankBin(value)),
        defaultMessage: (args?: ValidationArguments) =>
          typeof args?.value === 'string' && BANK_BIN_PATTERN.test(args.value)
            ? 'bankBin không thuộc danh sách ngân hàng'
            : 'bankBin phải gồm 6 chữ số',
      },
    }),
  );
}
