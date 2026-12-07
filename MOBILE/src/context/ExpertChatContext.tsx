import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { expertChatService } from '../services/expertChatService';
import { socketService } from '../services/socketService';
import { onTokenChange, storage } from '../utils/storage';

interface ExpertChatContextType {
  /** Tổng tin chưa đọc ở tab Tin nhắn (GET /expert-chats/unread-count). */
  unreadCount: number;
  refreshUnreadCount: () => Promise<void>;
}

const ExpertChatContext = createContext<ExpertChatContextType | undefined>(undefined);

export const ExpertChatProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [unreadCount, setUnreadCount] = useState(0);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const token = await storage.getToken();
      if (!token) {
        setUnreadCount(0);
        return;
      }
      setUnreadCount(await expertChatService.getUnreadCount());
    } catch {
      // Giữ số cũ, lần sau tải lại
    }
  }, []);

  useEffect(() => {
    refreshUnreadCount();
    const unsubToken = onTokenChange((token) => {
      if (token) refreshUnreadCount();
      else setUnreadCount(0);
    });
    return () => unsubToken();
  }, [refreshUnreadCount]);

  // Tin mới / đã đọc ở máy khác / đổi trạng thái → BE không gửi kèm tổng, nên hỏi lại tổng.
  useEffect(() => {
    const offs = [
      socketService.onExpertChatMessageNew(() => refreshUnreadCount()),
      socketService.onExpertChatRead(() => refreshUnreadCount()),
      socketService.onExpertChatConversationUpdated(() => refreshUnreadCount()),
    ];
    return () => offs.forEach((off) => off());
  }, [refreshUnreadCount]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') refreshUnreadCount();
    });
    return () => sub.remove();
  }, [refreshUnreadCount]);

  return (
    <ExpertChatContext.Provider value={{ unreadCount, refreshUnreadCount }}>
      {children}
    </ExpertChatContext.Provider>
  );
};

export const useExpertChat = (): ExpertChatContextType => {
  const ctx = useContext(ExpertChatContext);
  if (!ctx) throw new Error('useExpertChat must be used within an ExpertChatProvider');
  return ctx;
};
