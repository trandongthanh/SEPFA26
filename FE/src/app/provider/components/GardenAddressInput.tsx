'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AutoComplete, Input, Spin } from 'antd';
import { EnvironmentOutlined, SearchOutlined } from '@ant-design/icons';
import { getPlaceDetail, searchPlaces, type GoongLatLng, type GoongPrediction } from '@/lib/goong';

interface Props {
  /** Do Form.Item truyền vào (field "address"). */
  value?: string;
  onChange?: (value: string) => void;
  /** Vị trí đang ghim — ưu tiên gợi ý gần đó. */
  near?: GoongLatLng | null;
  /** Chọn một gợi ý → toạ độ + địa chỉ đầy đủ để ghim lên bản đồ. */
  onSelectPlace: (place: GoongLatLng & { address: string }) => void;
  placeholder?: string;
}

/**
 * Ô địa chỉ nhà vườn có gợi ý theo thời gian thực (Goong AutoComplete, chờ 0,4 giây sau lần gõ cuối).
 * Vẫn gõ tự do được (vd thêm số nhà sau khi chọn gợi ý); toạ độ chỉ đổi khi chọn gợi ý hoặc ghim bản đồ.
 */
export default function GardenAddressInput({ value, onChange, near, onSelectPlace, placeholder }: Props) {
  const [options, setOptions] = useState<{ value: string; placeId: string; label: React.ReactNode }[]>([]);
  const [searching, setSearching] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mã lần tìm mới nhất: kết quả về muộn của lần cũ thì bỏ (gõ nhanh).
  const reqRef = useRef(0);
  const nearRef = useRef(near);
  nearRef.current = near;

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const toOption = (p: GoongPrediction) => ({
    value: p.description,
    placeId: p.place_id,
    label: (
      <div className="flex items-start gap-2 py-0.5">
        <EnvironmentOutlined className="text-[#6027D2] mt-1" />
        <div className="min-w-0">
          <div className="text-sm font-semibold text-[#1E1B2E] truncate">{p.structured_formatting?.main_text || p.description}</div>
          <div className="text-xs text-[#6E6A8A] truncate">{p.structured_formatting?.secondary_text || p.description}</div>
        </div>
      </div>
    ),
  });

  const handleSearch = (text: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const reqId = ++reqRef.current;
    if (text.trim().length < 2) {
      setOptions([]);
      setSearching(false);
      return;
    }
    timerRef.current = setTimeout(async () => {
      setSearching(true);
      const results = await searchPlaces(text, nearRef.current);
      if (reqId !== reqRef.current) return;
      setOptions(results.map(toOption));
      setSearching(false);
    }, 400);
  };

  const handleSelect = async (_text: string, option: { placeId?: string }) => {
    reqRef.current += 1; // huỷ các lần tìm đang chờ
    setOptions([]);
    if (!option.placeId) return;
    const detail = await getPlaceDetail(option.placeId);
    if (!detail) return;
    onChange?.(detail.address || _text);
    onSelectPlace(detail);
  };

  return (
    <AutoComplete
      value={value}
      options={options}
      onSearch={handleSearch}
      onSelect={handleSelect}
      onChange={(text) => onChange?.(text)}
      className="w-full"
      popupMatchSelectWidth
    >
      <Input
        size="large"
        placeholder={placeholder}
        className="!rounded-xl"
        prefix={<SearchOutlined className="text-[#9A96B5]" />}
        suffix={searching ? <Spin size="small" /> : <span />}
        aria-label="Tìm địa chỉ nhà vườn"
      />
    </AutoComplete>
  );
}
