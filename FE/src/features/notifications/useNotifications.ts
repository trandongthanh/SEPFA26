'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { notification as antdNotification } from 'antd';
import { useAuthStore } from '@/lib/auth.store';
import { openRealtimeSocket } from '@/lib/realtime-socket';
import { isEmbeddedInApp } from '@/lib/embedded';
import { emitOrderChanged } from '@/lib/order-events';
import {
  NotificationItem,
  notificationsApi,
  QueryNotificationsParams,
} from '@/lib/notifications.api';

export function useNotifications() {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [limit] = useState<number>(15);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const socketRef = useRef<Socket | null>(null);

  // Tải số lượng chưa đọc ban đầu
  const refreshUnreadCount = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const count = await notificationsApi.countUnread();
      setUnreadCount(count);
    } catch {
      // Ignore
    }
  }, [isAuthenticated]);

  // Tải danh sách thông báo
  const fetchNotifications = useCallback(
    async (params?: QueryNotificationsParams) => {
      if (!isAuthenticated) return;
      setLoading(true);
      try {
        const res = await notificationsApi.list({
          page: params?.page ?? page,
          limit: params?.limit ?? limit,
          unreadOnly: params?.unreadOnly ?? false,
        });
        setNotifications(res.data);
        setTotal(res.total);
        setUnreadCount(res.unreadCount);
        if (params?.page) setPage(params.page);
      } catch (err) {
        console.error('Không thể tải thông báo:', err);
      } finally {
        setLoading(false);
      }
    },
    [isAuthenticated, page, limit],
  );

  // Đánh dấu 1 thông báo đã đọc
  const markAsRead = useCallback(async (id: string) => {
    try {
      await notificationsApi.markAsRead(id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true, readAt: new Date().toISOString() } : n)),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      console.error('Lỗi đánh dấu đã đọc:', err);
    }
  }, []);

  // Đánh dấu tất cả đã đọc
  const markAllAsRead = useCallback(async () => {
    try {
      await notificationsApi.markAllAsRead();
      setNotifications((prev) =>
        prev.map((n) => ({ ...n, isRead: true, readAt: new Date().toISOString() })),
      );
      setUnreadCount(0);
    } catch (err) {
      console.error('Lỗi đánh dấu tất cả đã đọc:', err);
    }
  }, []);

  // Xóa 1 thông báo
  const deleteNotification = useCallback(async (id: string) => {
    try {
      await notificationsApi.delete(id);
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      setTotal((prev) => Math.max(0, prev - 1));
    } catch (err) {
      console.error('Lỗi xóa thông báo:', err);
    }
  }, []);

  // Xóa toàn bộ thông báo đã đọc
  const deleteReadNotifications = useCallback(async () => {
    try {
      await notificationsApi.deleteRead();
      setNotifications((prev) => prev.filter((n) => !n.isRead));
    } catch (err) {
      console.error('Lỗi xóa thông báo đã đọc:', err);
    }
  }, []);

  // Kết nối socket.io để nhận sự kiện real-time
  useEffect(() => {
    // Trong WebView của app: không mở socket bằng phiên đăng nhập của app (xem lib/embedded.ts).
    if (!isAuthenticated || isEmbeddedInApp()) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      return;
    }

    // Token mới nhất mỗi lần nối, tự xin token khi hết hạn, nối lại không giới hạn (lib/realtime-socket.ts).
    const { socket, dispose } = openRealtimeSocket();
    socketRef.current = socket;

    // Mỗi lần (nối lại) thành công thì đọc lại số chưa đọc: lúc mất kết nối có thể đã lỡ sự kiện.
    socket.on('connect', () => {
      refreshUnreadCount();
    });

    socket.on('notification.new', (payload: { notification: NotificationItem; unreadCount: number }) => {
      setNotifications((prev) => [payload.notification, ...prev]);
      setUnreadCount(payload.unreadCount);

      // Thông báo gắn với đơn (BE gửi mỗi lần đơn đổi trạng thái) → màn đơn đang mở tự tải lại.
      const n = payload.notification;
      const changedOrderId = n.metadata?.orderId ?? (n.refEntity === 'ORDER' ? n.refId : null);
      if (changedOrderId) emitOrderChanged(String(changedOrderId));

      // Đang ở trang hộp thư thì tin nhắn đã hiện ngay trong trang → không bật toast trùng.
      if (n.type === 'EXPERT_CHAT_MESSAGE' && window.location.pathname.startsWith('/provider/messages')) return;

      // Hiển thị toast thông báo góc màn hình
      antdNotification.info({
        message: payload.notification.title,
        description: payload.notification.body,
        placement: 'topRight',
        duration: 4.5,
      });
    });

    socket.on('notification.read', (payload: { notificationId: string; unreadCount: number }) => {
      setNotifications((prev) =>
        prev.map((n) =>
          n.id === payload.notificationId
            ? { ...n, isRead: true, readAt: new Date().toISOString() }
            : n,
        ),
      );
      setUnreadCount(payload.unreadCount);
    });

    socket.on('notification.read_all', () => {
      setNotifications((prev) =>
        prev.map((n) => ({ ...n, isRead: true, readAt: new Date().toISOString() })),
      );
      setUnreadCount(0);
    });

    socket.on('notification.deleted', (payload: { notificationId: string; unreadCount: number }) => {
      setNotifications((prev) => prev.filter((n) => n.id !== payload.notificationId));
      setUnreadCount(payload.unreadCount);
    });

    return () => {
      dispose();
      socketRef.current = null;
    };
  }, [isAuthenticated, refreshUnreadCount]);

  return {
    notifications,
    unreadCount,
    loading,
    total,
    page,
    fetchNotifications,
    refreshUnreadCount,
    markAsRead,
    markAllAsRead,
    deleteNotification,
    deleteReadNotifications,
  };
}

