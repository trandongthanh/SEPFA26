'use client';

import { useEffect, useRef } from 'react';
import { onOrderChanged } from './order-events';

const DEBOUNCE_MS = 400; // gộp nhiều tín hiệu sát nhau (vd thông báo cho cả hai bên) thành một lần tải

/**
 * Tự tải lại màn đơn khi đơn đổi trạng thái mà không cần bấm F5:
 *  - socket `notification.new` gắn đơn / lỗi ORDER_DEADLINE_PASSED (qua lib/order-events);
 *  - quay lại tab trình duyệt (lúc ẩn tab có thể đã lỡ sự kiện).
 * `orderId` = đơn đang xem (trang chi tiết) → chỉ tải khi đúng đơn đó; null = trang danh sách → đơn nào đổi cũng tải.
 * `reload` luôn dùng bản mới nhất (giữ đúng bộ lọc / trang đang xem).
 */
export function useOrderLiveRefresh(orderId: string | null | undefined, reload: () => void, enabled = true) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => reloadRef.current(), DEBOUNCE_MS);
    };
    const off = onOrderChanged((changedId) => {
      if (!orderId || !changedId || changedId === orderId) schedule();
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') schedule();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      off();
      document.removeEventListener('visibilitychange', onVisible);
      window.clearTimeout(timer);
    };
  }, [orderId, enabled]);
}
