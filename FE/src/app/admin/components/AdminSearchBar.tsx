'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Input, type InputRef } from 'antd';
import { SearchOutlined } from '@ant-design/icons';

interface AdminSearchBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  placeholder: string;
}

const DEBOUNCE_MS = 300;

/**
 * Ô tìm đặt trong khung danh sách của từng trang admin (thay ô tìm cũ trên header không hoạt động).
 * Giống ô tìm bên nhà vườn (provider/components/ListToolbar): lọc sau 0,3 giây kể từ phím cuối,
 * phím "/" để nhảy vào ô, nút ✕ xoá ngay.
 */
export default function AdminSearchBar({ query, onQueryChange, placeholder }: AdminSearchBarProps) {
  const [draft, setDraft] = useState(query);
  const inputRef = useRef<InputRef>(null);

  // Trang xoá bộ lọc từ ngoài (nút "Về mặc định") → ô tìm cũng trống theo.
  useEffect(() => {
    setDraft(query);
  }, [query]);

  useEffect(() => {
    if (draft === query) return;
    const timer = window.setTimeout(() => onQueryChange(draft.trim() ? draft : ''), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <Input
      ref={inputRef}
      type="search"
      size="large"
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        if (!e.target.value) onQueryChange('');
      }}
      placeholder={placeholder}
      aria-label={placeholder}
      allowClear
      prefix={<SearchOutlined className="text-[#A098C2] mr-1" />}
      suffix={
        draft ? null : (
          <kbd className="font-mono text-[11px] text-[#A098C2] border border-[#ECE7FA] rounded-md px-1.5 bg-white leading-5">
            /
          </kbd>
        )
      }
      className="!rounded-xl !bg-[#F6F4FC] !border-[#E3DEF3] text-sm w-full"
    />
  );
}
