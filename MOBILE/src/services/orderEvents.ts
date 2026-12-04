/**
 * Kênh báo "đơn vừa đổi" trong app — màn danh sách / chi tiết đơn nghe để tự tải lại.
 * Nguồn phát: socket `notification.new` gắn đơn (socketService) và lỗi ORDER_DEADLINE_PASSED (config/api.ts).
 * orderId rỗng = không rõ đơn nào → mọi màn đơn đều tải lại.
 */
type Listener = (orderId: string | null) => void;

const listeners = new Set<Listener>();

export function emitOrderChanged(orderId: string | null = null): void {
  listeners.forEach((fn) => {
    try {
      fn(orderId);
    } catch {
      /* một màn lỗi không chặn màn khác */
    }
  });
}

export function onOrderChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Lấy id đơn từ đường dẫn API dạng /orders/:id/... */
export function orderIdFromUrl(url?: string): string | null {
  const m = url?.match(/\/orders\/([0-9a-fA-F-]{8,})/);
  return m ? m[1] : null;
}
