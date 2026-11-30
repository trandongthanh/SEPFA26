'use client';

import { io, Socket } from 'socket.io-client';
import { useAuthStore } from './auth.store';
import { refreshAccessToken } from './api';

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'https://lancare-hub-api.onrender.com';

// Mã BE trả ở `connect_error` khi từ chối kết nối (BE video-calls.gateway.ts SOCKET_UNAUTHORIZED).
const SOCKET_UNAUTHORIZED = 'UNAUTHORIZED';

export interface RealtimeSocket {
  socket: Socket;
  // Gỡ các bộ nghe của trình duyệt và ngắt socket — gọi trong cleanup của useEffect.
  dispose: () => void;
}

/**
 * Mở socket tới namespace /ws của BE (cuộc gọi video, thông báo) và giữ nó sống suốt phiên đăng nhập:
 * - Mỗi lần kết nối / nối lại đều đọc access token MỚI NHẤT trong store (không đóng băng token lúc mở).
 * - BE từ chối vì token hết hạn (UNAUTHORIZED) → xin token mới 1 lần rồi nối lại. Xin rồi vẫn bị từ chối
 *   (vd tài khoản bị khoá) hoặc phiên đã hết → dừng. Bị middleware từ chối thì socket.io không tự thử lại,
 *   nên bước này bắt buộc.
 * - Mất mạng / BE khởi động lại (Render ngủ dậy 30–60 giây) → thử lại không giới hạn, giãn dần tới 5 giây
 *   (BE chạy lại thì tối đa ~5 giây sau là nhận chuông được; chuông đổ 45 giây).
 * - Tab được mở lại hoặc có mạng trở lại mà socket đang đứt → nối lại ngay.
 */
export function openRealtimeSocket(): RealtimeSocket {
  const socket = io(`${API_BASE}/ws`, {
    auth: (cb) => cb({ token: useAuthStore.getState().accessToken ?? '' }),
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });

  let refreshTried = false;
  let disposed = false;

  socket.on('connect', () => {
    refreshTried = false;
  });

  socket.on('connect_error', async (err: Error) => {
    // Lỗi mạng: socket.io đang tự thử lại, không cần làm gì.
    if (err.message !== SOCKET_UNAUTHORIZED || refreshTried) return;
    refreshTried = true;
    const token = await refreshAccessToken();
    if (token && !disposed && !socket.connected) socket.connect();
  });

  const wake = () => {
    if (disposed || socket.connected || socket.active) return;
    if (!useAuthStore.getState().isAuthenticated) return;
    // Lần đánh thức mới được xin token lại (vd lần trước refresh lỗi vì BE đang ngủ).
    refreshTried = false;
    socket.connect();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') wake();
  };
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', onVisible);

  return {
    socket,
    dispose: () => {
      disposed = true;
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', onVisible);
      socket.disconnect();
    },
  };
}
