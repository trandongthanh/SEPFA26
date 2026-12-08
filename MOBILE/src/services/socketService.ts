import { io, Socket } from 'socket.io-client';
import { BACKEND_WS_URL, refreshAccessToken } from '../config/api';
import {
  VideoCallRingingPayload,
  VideoCallAcceptedPayload,
  VideoCallMovedPayload,
  VideoCallEndedPayload,
} from './videoCallService';
import { NotificationItem, getNotificationOrderId } from './notificationService';
import { emitOrderChanged } from './orderEvents';
import { storage } from '../utils/storage';
import type {
  ExpertChatConversationUpdatedPayload,
  ExpertChatMessageNewPayload,
  ExpertChatReadPayload,
  ExpertChatTypingPayload,
} from './expertChatService';

const EXPERT_CHAT_EVENTS = [
  'expert_chat.message_new',
  'expert_chat.read',
  'expert_chat.conversation_updated',
  'expert_chat.typing',
] as const;
type ExpertChatEvent = (typeof EXPERT_CHAT_EVENTS)[number];

export interface NotificationNewPayload {
  notification: NotificationItem;
  unreadCount: number;
}

export interface NotificationReadPayload {
  notificationId?: string;
  unreadCount: number;
}

type RingingListener = (data: VideoCallRingingPayload) => void;
type AcceptedListener = (data: VideoCallAcceptedPayload) => void;
type MovedListener = (data: VideoCallMovedPayload) => void;
type EndedListener = (data: VideoCallEndedPayload) => void;
type NotificationNewListener = (data: NotificationNewPayload) => void;
type NotificationReadListener = (data: NotificationReadPayload) => void;

class SocketService {
  private socket: Socket | null = null;
  private currentToken: string | null = null;

  private ringingListeners: Set<RingingListener> = new Set();
  private acceptedListeners: Set<AcceptedListener> = new Set();
  private movedListeners: Set<MovedListener> = new Set();
  private endedListeners: Set<EndedListener> = new Set();
  private notificationNewListeners: Set<NotificationNewListener> = new Set();
  private notificationReadListeners: Set<NotificationReadListener> = new Set();
  private hasAttemptedRefreshForToken: boolean = false;
  private expertChatListeners: Map<ExpertChatEvent, Set<(data: any) => void>> = new Map();
  private connectListeners: Set<() => void> = new Set();

  isConnected(): boolean {
    return !!this.socket?.connected;
  }

  /**
   * App quay lại từ nền: kết nối cũ có thể đã "chết" (máy cắt mạng khi chạy nền) mà vẫn báo connected,
   * socket.io mặc định 45 giây mới phát hiện → ngắt và nối lại ngay; 'connect' sẽ báo các màn tải bù.
   */
  forceReconnect() {
    const s = this.socket;
    if (!s) return;
    s.disconnect();
    s.connect();
  }

  /** Gọi mỗi lần socket (nối lại) thành công — để tải bù các sự kiện bị lỡ lúc rớt mạng / chạy nền. */
  onConnect(listener: () => void): () => void {
    this.connectListeners.add(listener);
    return () => {
      this.connectListeners.delete(listener);
    };
  }

  /**
   * Kết nối WebSocket tới BE namespace /ws
   */
  connect(token: string) {
    if (!token) return;
    if (this.socket && this.currentToken === token && this.socket.connected) {
      return;
    }

    const isSameToken = this.currentToken === token;
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }

    if (!isSameToken) {
      this.hasAttemptedRefreshForToken = false;
    }
    this.currentToken = token;

    // App mobile gửi JWT qua handshake.auth.token (không giả mạo Origin header để tránh lệch CORS trên các môi trường)
    // auth dạng hàm: mỗi lần TỰ KẾT NỐI LẠI đều lấy access token mới nhất trong máy. Trước đây token bị
    // chụp cố định lúc connect → sau khi token hết hạn, mọi lần kết nối lại đều UNAUTHORIZED; thêm giới hạn
    // 5 lần thử là socket chết hẳn → khách không nhận được cuộc gọi đến (BE chỉ báo đổ chuông qua socket).
    const s = io(BACKEND_WS_URL, {
      auth: (cb: (data: object) => void) => {
        storage
          .getToken()
          .then((latest) => cb({ token: latest || this.currentToken || token }))
          .catch(() => cb({ token: this.currentToken || token }));
      },
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    this.socket = s;

    s.on('connect', () => {
      this.hasAttemptedRefreshForToken = false;
      console.log('[SocketService] Connected to backend /ws');
      // BE không gửi lại sự kiện phát lúc socket đang rớt → báo các màn tự tải lại dữ liệu.
      this.connectListeners.forEach((listener) => {
        try {
          listener();
        } catch (e) {
          console.error(e);
        }
      });
    });

    s.on('connect_error', async (err: any) => {
      // Nếu lỗi UNAUTHORIZED (access token hết hạn): thử refresh tối đa 1 lần, không tự xóa phiên đăng nhập của REST
      if (err?.message === 'UNAUTHORIZED' || err?.message?.includes('unauthorized')) {
        s.disconnect();
        if (this.socket === s) {
          this.socket = null;
        }

        if (this.hasAttemptedRefreshForToken) {
          console.warn('[SocketService] WebSocket unauthorized after refresh, stopping retry.');
          return;
        }
        this.hasAttemptedRefreshForToken = true;

        try {
          const newAccessToken = await refreshAccessToken();
          if (newAccessToken) {
            this.connect(newAccessToken);
          }
        } catch (refreshErr) {
          console.warn('[SocketService] Auto-refresh token for WebSocket failed.');
        }
        return;
      }

      console.warn('[SocketService] Connect error:', err?.message || err);
    });

    // 1. Cuộc gọi đến (bắt đầu đổ chuông)
    s.on('video_call.ringing', (data: VideoCallRingingPayload) => {
      console.log('[SocketService] Event video_call.ringing:', data);
      this.ringingListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 2. Cuộc gọi đã được nghe máy trên thiết bị khác
    s.on('video_call.accepted', (data: VideoCallAcceptedPayload) => {
      console.log('[SocketService] Event video_call.accepted:', data);
      this.acceptedListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 3. Cuộc gọi chuyển sang thiết bị khác
    s.on('video_call.moved', (data: VideoCallMovedPayload) => {
      console.log('[SocketService] Event video_call.moved:', data);
      this.movedListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 4. Cuộc gọi kết thúc (cúp máy, từ chối, hết giờ, hủy)
    s.on('video_call.ended', (data: VideoCallEndedPayload) => {
      console.log('[SocketService] Event video_call.ended:', data);
      this.endedListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 5. Thông báo mới
    s.on('notification.new', (data: NotificationNewPayload) => {
      console.log('[SocketService] Event notification.new:', data);
      // Thông báo gắn với đơn (BE gửi mỗi lần đơn đổi trạng thái) → màn đơn đang mở tự tải lại.
      const changedOrderId = data?.notification ? getNotificationOrderId(data.notification) : null;
      if (changedOrderId) emitOrderChanged(changedOrderId);
      this.notificationNewListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 6. Đã đọc thông báo
    s.on('notification.read', (data: NotificationReadPayload) => {
      this.notificationReadListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 7. Đã đọc tất cả
    s.on('notification.read_all', (data: NotificationReadPayload) => {
      this.notificationReadListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 8. Xoá thông báo (ở thiết bị khác) — payload { notificationId, unreadCount } giống notification.read,
    // nên đi chung listener để cập nhật số trên chuông.
    s.on('notification.deleted', (data: NotificationReadPayload) => {
      this.notificationReadListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (e) {
          console.error(e);
        }
      });
    });

    // 9. Hỗ trợ chuyên gia: tin mới, đã xem, đổi trạng thái, đang soạn tin (BE expert-chat.constants.ts)
    for (const event of EXPERT_CHAT_EVENTS) {
      s.on(event, (data: any) => {
        this.expertChatListeners.get(event)?.forEach((listener) => {
          try {
            listener(data);
          } catch (e) {
            console.error(e);
          }
        });
      });
    }

    s.on('disconnect', (reason: any) => {
      console.log('[SocketService] Disconnected:', reason);
      // Server chủ động ngắt (BE khởi động lại / deploy) thì socket.io KHÔNG tự nối lại → nối lại thủ công.
      if (reason === 'io server disconnect' && this.socket === s) {
        s.connect();
      }
    });
  }

  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    this.currentToken = null;
  }

  // ===== Đăng ký / Hủy đăng ký listener =====

  onRinging(listener: RingingListener): () => void {
    this.ringingListeners.add(listener);
    return () => this.ringingListeners.delete(listener);
  }

  onAccepted(listener: AcceptedListener): () => void {
    this.acceptedListeners.add(listener);
    return () => this.acceptedListeners.delete(listener);
  }

  onMoved(listener: MovedListener): () => void {
    this.movedListeners.add(listener);
    return () => this.movedListeners.delete(listener);
  }

  onEnded(listener: EndedListener): () => void {
    this.endedListeners.add(listener);
    return () => this.endedListeners.delete(listener);
  }

  onNotificationNew(listener: NotificationNewListener): () => void {
    this.notificationNewListeners.add(listener);
    return () => this.notificationNewListeners.delete(listener);
  }

  onNotificationRead(listener: NotificationReadListener): () => void {
    this.notificationReadListeners.add(listener);
    return () => this.notificationReadListeners.delete(listener);
  }

  onExpertChatMessageNew(listener: (data: ExpertChatMessageNewPayload) => void): () => void {
    return this.addExpertChatListener('expert_chat.message_new', listener);
  }

  onExpertChatRead(listener: (data: ExpertChatReadPayload) => void): () => void {
    return this.addExpertChatListener('expert_chat.read', listener);
  }

  onExpertChatConversationUpdated(listener: (data: ExpertChatConversationUpdatedPayload) => void): () => void {
    return this.addExpertChatListener('expert_chat.conversation_updated', listener);
  }

  onExpertChatTyping(listener: (data: ExpertChatTypingPayload) => void): () => void {
    return this.addExpertChatListener('expert_chat.typing', listener);
  }

  /** Báo bên kia mình đang soạn tin (BE chuyển tiếp, không ghi DB). Mất kết nối thì bỏ qua. */
  emitExpertChatTyping(conversationId: string, isTyping: boolean) {
    if (this.socket?.connected) {
      this.socket.emit('expert_chat.typing', { conversationId, isTyping });
    }
  }

  private addExpertChatListener(event: ExpertChatEvent, listener: (data: any) => void): () => void {
    let set = this.expertChatListeners.get(event);
    if (!set) {
      set = new Set();
      this.expertChatListeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }
}

export const socketService = new SocketService();
