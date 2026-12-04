'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Select } from 'antd';
import { BankItem, banksApi } from '@/lib/banks.api';

interface BankSelectProps {
  /** Giá trị bankBin hiện tại (6 số) hoặc rỗng */
  bankBin?: string | null;
  /** Giá trị bankName hiện tại (dùng để khớp fallback cho hồ sơ cũ chưa có bankBin) */
  bankName?: string | null;
  onSelectBank: (bank: { bankName: string; bankBin: string } | null) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  size?: 'small' | 'middle' | 'large';
}

/**
 * Ô chọn ngân hàng chuẩn VietQR (GET /api/v1/banks).
 * Chọn 1 ngân hàng sẽ đồng bộ cả bankName (shortName) và bankBin (6 chữ số).
 */
export default function BankSelect({
  bankBin,
  bankName,
  onSelectBank,
  placeholder = 'Chọn ngân hàng (VD: Vietcombank, MBBank, Techcombank...)',
  className,
  disabled,
  size,
}: BankSelectProps) {
  const [banks, setBanks] = useState<BankItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    banksApi
      .list()
      .then((list) => {
        if (active) setBanks(list);
      })
      .catch(() => {
        // Nếu tải danh sách lỗi, giữ rỗng
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Khớp theo bankBin trước; nếu hồ sơ cũ chưa có bankBin thì khớp theo shortName/code/name
  const matchedBank = useMemo(() => {
    if (bankBin) {
      const byBin = banks.find((b) => b.bin === bankBin);
      if (byBin) return byBin;
    }
    if (bankName && banks.length > 0) {
      const normalized = bankName.trim().toLowerCase();
      return (
        banks.find(
          (b) =>
            b.shortName.toLowerCase() === normalized ||
            b.code.toLowerCase() === normalized ||
            b.name.toLowerCase() === normalized
        ) ?? null
      );
    }
    return null;
  }, [bankBin, bankName, banks]);

  const selectedBin = matchedBank?.bin;

  // Hồ sơ cũ chỉ có bankName (chưa có bankBin): tự động đồng bộ bankBin vào form
  // để người dùng bấm Lưu trực tiếp cũng lưu luôn mã BIN sinh VietQR.
  useEffect(() => {
    if (!bankBin && matchedBank) {
      onSelectBank({ bankName: matchedBank.shortName, bankBin: matchedBank.bin });
    }
  }, [bankBin, matchedBank, onSelectBank]);

  const options = useMemo(
    () =>
      banks.map((b) => ({
        value: b.bin,
        label: `${b.shortName} (${b.code})`,
        searchText: `${b.shortName} ${b.code} ${b.name} ${b.bin}`.toLowerCase(),
        bank: b,
      })),
    [banks]
  );

  return (
    <Select
      showSearch
      allowClear
      loading={loading}
      disabled={disabled}
      size={size}
      value={selectedBin}
      placeholder={bankName && !selectedBin ? `${bankName} (chọn lại để gắn mã VietQR)` : placeholder}
      className={className}
      options={options}
      optionLabelProp="label"
      filterOption={(input, option) => {
        const q = input.trim().toLowerCase();
        if (!q) return true;
        return Boolean(option?.searchText?.includes(q));
      }}
      optionRender={(opt) => {
        const b = (opt.data as { bank?: BankItem }).bank;
        if (!b) return opt.label;
        return (
          <div className="flex items-center gap-2.5 py-0.5">
            {b.logo ? (
              <img
                src={b.logo}
                alt={b.shortName}
                className="w-8 h-5 object-contain rounded bg-white border border-gray-100 shrink-0"
                loading="lazy"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[#1E1B2E] truncate">
                {b.shortName}{' '}
                <span className="font-normal text-[#8B86A4]">({b.code} · {b.bin})</span>
              </div>
              <div className="text-[11px] text-[#6E6A8A] truncate">{b.name}</div>
            </div>
          </div>
        );
      }}
      onChange={(binVal) => {
        if (!binVal) {
          onSelectBank(null);
          return;
        }
        const found = banks.find((b) => b.bin === binVal);
        if (found) {
          onSelectBank({ bankName: found.shortName, bankBin: found.bin });
        }
      }}
    />
  );
}

