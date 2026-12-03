import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { onOrderChanged } from '../services/orderEvents';

const DEBOUNCE_MS = 400; // gộp nhiều tín hiệu sát nhau thành một lần tải

/**
 * Tự tải lại màn đơn khi đơn đổi trạng thái mà không cần kéo làm mới:
 *  - socket `notification.new` gắn đơn / lỗi ORDER_DEADLINE_PASSED (qua services/orderEvents);
 *  - app quay lại từ nền (lúc ở nền có thể đã lỡ sự kiện).
 * `orderId` = đơn đang xem (màn chi tiết) → chỉ tải khi đúng đơn đó; null = danh sách → đơn nào đổi cũng tải.
 * `reload` luôn dùng bản mới nhất (giữ đúng tab đang xem).
 */
export function useOrderLiveRefresh(orderId: string | null | undefined, reload: () => void) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => reloadRef.current(), DEBOUNCE_MS);
    };
    const off = onOrderChanged((changedId) => {
      if (!orderId || !changedId || changedId === orderId) schedule();
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') schedule();
    });
    return () => {
      off();
      sub.remove();
      if (timer) clearTimeout(timer);
    };
  }, [orderId]);
}
