'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const END_SLACK_PX = 24; // còn cách đáy chừng này thì coi như đã lướt hết

/**
 * Bắt buộc lướt hết hợp đồng mới cho bấm ký: gắn `ref` + `onScroll` vào khung cuộn chứa hợp đồng.
 * `reachedEnd` bật khi đáy khung đã hiện ra (nội dung ngắn hơn khung thì bật ngay).
 * `resetKey` đổi (mở hợp đồng khác / tải xong) thì đặt lại từ đầu.
 */
export function useReadToEnd(resetKey: unknown) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [reachedEnd, setReachedEnd] = useState(false);

  const check = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - END_SLACK_PX) setReachedEnd(true);
  }, []);

  useEffect(() => {
    setReachedEnd(false);
    const el = ref.current;
    if (el) el.scrollTop = 0;
    // Chờ nội dung vẽ xong rồi đo (hợp đồng ngắn hơn khung thì không cần cuộn).
    const t = window.setTimeout(check, 300);
    return () => window.clearTimeout(t);
  }, [resetKey, check]);

  return { ref, onScroll: check, reachedEnd };
}
