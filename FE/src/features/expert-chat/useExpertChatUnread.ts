'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuthStore } from '@/lib/auth.store';
import { isEmbeddedInApp } from '@/lib/embedded';
import { EXPERT_CHAT_EVENTS, expertChatApi } from '@/lib/expert-chat.api';
import { acquireChatSocket, releaseChatSocket } from './chatSocket';

/**
 * Tổng tin chưa đọc ở mục "Hỗ trợ chuyên gia" (GET /expert-chats/unread-count).
 * BE không gửi kèm tổng trong sự kiện socket → có tin mới / đã đọc / đổi trạng thái thì hỏi lại tổng.
 */
export function useExpertChatUnread(enabled: boolean): number {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [count, setCount] = useState(0);
  const active = enabled && isAuthenticated;

  const refresh = useCallback(async () => {
    try {
      setCount(await expertChatApi.getUnreadCount());
    } catch {
      // Giữ số cũ
    }
  }, []);

  useEffect(() => {
    if (!active) {
      setCount(0);
      return;
    }
    refresh();
    // Trong WebView của app không mở socket bằng phiên của app (xem lib/embedded.ts).
    if (isEmbeddedInApp()) return;
    const socket = acquireChatSocket();
    const events = [
      'connect',
      EXPERT_CHAT_EVENTS.MESSAGE_NEW,
      EXPERT_CHAT_EVENTS.READ,
      EXPERT_CHAT_EVENTS.CONVERSATION_UPDATED,
    ];
    events.forEach((e) => socket.on(e, refresh));
    return () => {
      events.forEach((e) => socket.off(e, refresh));
      releaseChatSocket();
    };
  }, [active, refresh]);

  return count;
}
