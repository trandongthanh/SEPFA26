'use client';

import type { Socket } from 'socket.io-client';
import { openRealtimeSocket, RealtimeSocket } from '@/lib/realtime-socket';

/**
 * Một socket /ws dùng chung cho mọi chỗ cần Hỗ trợ chuyên gia trên cùng trang
 * (số chưa đọc ở thanh bên + trang hộp thư), thay vì mỗi chỗ mở một kết nối.
 * Đếm số chỗ đang dùng; chỗ cuối cùng trả lại thì đóng socket.
 */
let shared: RealtimeSocket | null = null;
let users = 0;

export function acquireChatSocket(): Socket {
  if (!shared) shared = openRealtimeSocket();
  users += 1;
  return shared.socket;
}

export function releaseChatSocket(): void {
  users = Math.max(0, users - 1);
  if (users === 0 && shared) {
    shared.dispose();
    shared = null;
  }
}
