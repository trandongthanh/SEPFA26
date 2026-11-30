import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { notificationService } from '../services/notificationService';
import { socketService } from '../services/socketService';
import { onTokenChange, storage } from '../utils/storage';

interface NotificationContextType {
  unreadCount: number;
  refreshUnreadCount: () => Promise<void>;
  decrementUnreadCount: () => void;
  setUnreadCount: (count: number) => void;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [unreadCount, setUnreadCount] = useState<number>(0);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const token = await storage.getToken();
      if (!token) {
        setUnreadCount(0);
        return;
      }
      const count = await notificationService.getUnreadCount();
      setUnreadCount(count);
    } catch {
      // Ignore
    }
  }, []);

  const decrementUnreadCount = useCallback(() => {
    setUnreadCount((prev) => Math.max(0, prev - 1));
  }, []);

  // Tải số lượng ban đầu và lắng nghe token đổi
  useEffect(() => {
    refreshUnreadCount();
    const unsubToken = onTokenChange((token) => {
      if (token) {
        refreshUnreadCount();
      } else {
        setUnreadCount(0);
      }
    });
    return () => unsubToken();
  }, [refreshUnreadCount]);

  // Lắng nghe WebSocket thời gian thực
  useEffect(() => {
    const unsubNew = socketService.onNotificationNew((data) => {
      if (typeof data.unreadCount === 'number') {
        setUnreadCount(data.unreadCount);
      } else {
        setUnreadCount((prev) => prev + 1);
      }
    });

    const unsubRead = socketService.onNotificationRead((data) => {
      if (typeof data.unreadCount === 'number') {
        setUnreadCount(data.unreadCount);
      }
    });

    return () => {
      unsubNew();
      unsubRead();
    };
  }, []);

  // Khi app quay lại foreground (active): tự làm mới unread count
  useEffect(() => {
    const handleAppStateChange = (state: AppStateStatus) => {
      if (state === 'active') {
        refreshUnreadCount();
      }
    };
    const sub = AppState.addEventListener('change', handleAppStateChange);
    return () => sub.remove();
  }, [refreshUnreadCount]);

  return (
    <NotificationContext.Provider
      value={{
        unreadCount,
        refreshUnreadCount,
        decrementUnreadCount,
        setUnreadCount,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotification = (): NotificationContextType => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotification must be used within a NotificationProvider');
  }
  return context;
};

