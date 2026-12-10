'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftOutlined, LoadingOutlined, SendOutlined } from '@ant-design/icons';
import { Button, Image, Input, Spin } from 'antd';
import dayjs from 'dayjs';
import {
  EXPERT_CHAT_EVENTS,
  ExpertChatConversationUpdatedPayload,
  ExpertChatMessageNewPayload,
  ExpertChatReadPayload,
  ExpertChatTypingPayload,
  ExpertConversation,
  ExpertMessage,
  MAX_EXPERT_MESSAGE_LENGTH,
  expertChatApi,
  expertChatErrorText,
} from '@/lib/expert-chat.api';
import { isEmbeddedInApp } from '@/lib/embedded';
import { acquireChatSocket, releaseChatSocket } from '@/features/expert-chat/chatSocket';

// Tin đang gửi / gửi lỗi chỉ có ở trình duyệt này, chưa có trên BE.
type LocalMessage = ExpertMessage & { localState?: 'sending' | 'failed' };

const TYPING_IDLE_MS = 3000;
const TYPING_SHOW_MS = 6000;

const newClientId = () => `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const dayLabel = (iso: string) => {
  const d = dayjs(iso);
  if (d.isSame(dayjs(), 'day')) return 'Hôm nay';
  if (d.isSame(dayjs().subtract(1, 'day'), 'day')) return 'Hôm qua';
  return d.format('DD/MM/YYYY');
};

/** Gộp tin theo id hoặc clientMessageId (BE gửi lại tin của chính mình qua socket). */
const mergeMessage = (list: LocalMessage[], incoming: ExpertMessage): LocalMessage[] => {
  const idx = list.findIndex(
    (m) => m.id === incoming.id || (!!incoming.clientMessageId && m.clientMessageId === incoming.clientMessageId),
  );
  if (idx >= 0) {
    const next = [...list];
    next[idx] = { ...incoming, isRead: incoming.isRead || list[idx].isRead };
    return next;
  }
  return [...list, incoming];
};

interface ExpertChatPaneProps {
  conversationId: string;
  initial?: ExpertConversation | null;
  /** Cuộc trò chuyện vừa đổi (đọc, đóng/mở, tin mới) → cập nhật dòng bên danh sách. */
  onConversationChange?: (conv: ExpertConversation) => void;
  /** Màn hẹp: quay về danh sách. */
  onBack?: () => void;
}

export default function ExpertChatPane({ conversationId, initial, onConversationChange, onBack }: ExpertChatPaneProps) {
  const [conv, setConv] = useState<ExpertConversation | null>(initial ?? null);
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [otherTyping, setOtherTyping] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const keepOffsetFromBottom = useRef<number | null>(null);
  const typingSent = useRef(false);
  const typingIdleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingShowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const socketRef = useRef<ReturnType<typeof acquireChatSocket> | null>(null);
  const onChangeRef = useRef(onConversationChange);
  onChangeRef.current = onConversationChange;

  const updateConv = useCallback((c: ExpertConversation) => {
    setConv(c);
    onChangeRef.current?.(c);
  }, []);

  const markRead = useCallback(async () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    try {
      await expertChatApi.markAsRead(conversationId);
      setConv((c) => {
        if (!c) return c;
        const next = { ...c, unreadCount: 0 };
        onChangeRef.current?.(next);
        return next;
      });
    } catch {
      // Lần sau mở lại sẽ đánh dấu tiếp
    }
  }, [conversationId]);

  const loadFirst = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setMessages([]);
    setText('');
    setSendError(null);
    setOtherTyping(false);
    try {
      const [c, page] = await Promise.all([
        expertChatApi.getConversation(conversationId),
        expertChatApi.listMessages(conversationId),
      ]);
      setConv(c);
      setMessages(page.data);
      setHasMore(page.hasMore);
      setCursor(page.nextCursor);
      stickToBottom.current = true;
      if (c.unreadCount > 0) markRead();
    } catch (err) {
      setLoadError(expertChatErrorText(err, 'Không tải được cuộc trò chuyện.'));
    } finally {
      setLoading(false);
    }
  }, [conversationId, markRead]);

  useEffect(() => {
    loadFirst();
  }, [loadFirst]);

  // Realtime
  useEffect(() => {
    if (isEmbeddedInApp()) return;
    const socket = acquireChatSocket();
    socketRef.current = socket;
    const onNew = (d: ExpertChatMessageNewPayload) => {
      if (d?.conversationId !== conversationId) return;
      const el = scrollRef.current;
      stickToBottom.current = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      setMessages((prev) => mergeMessage(prev, d.message));
      if (d.conversation) updateConv(d.conversation);
      if (d.message.senderRole === 'CUSTOMER') {
        setOtherTyping(false);
        markRead();
      }
    };
    const onRead = (d: ExpertChatReadPayload) => {
      if (d?.conversationId !== conversationId || d.readerRole !== 'CUSTOMER') return;
      setMessages((prev) =>
        prev.map((m) =>
          m.senderRole === 'PROVIDER' && !m.isRead && !m.localState ? { ...m, isRead: true, readAt: d.readAt } : m,
        ),
      );
    };
    const onUpdated = (d: ExpertChatConversationUpdatedPayload) => {
      if (d?.conversation?.id === conversationId) updateConv(d.conversation);
    };
    const onTyping = (d: ExpertChatTypingPayload) => {
      if (d?.conversationId !== conversationId || d.role !== 'CUSTOMER') return;
      setOtherTyping(d.isTyping);
      if (typingShowTimer.current) clearTimeout(typingShowTimer.current);
      if (d.isTyping) typingShowTimer.current = setTimeout(() => setOtherTyping(false), TYPING_SHOW_MS);
    };
    socket.on(EXPERT_CHAT_EVENTS.MESSAGE_NEW, onNew);
    socket.on(EXPERT_CHAT_EVENTS.READ, onRead);
    socket.on(EXPERT_CHAT_EVENTS.CONVERSATION_UPDATED, onUpdated);
    socket.on(EXPERT_CHAT_EVENTS.TYPING, onTyping);
    return () => {
      if (typingSent.current) socket.emit(EXPERT_CHAT_EVENTS.TYPING, { conversationId, isTyping: false });
      typingSent.current = false;
      if (typingIdleTimer.current) clearTimeout(typingIdleTimer.current);
      if (typingShowTimer.current) clearTimeout(typingShowTimer.current);
      socket.off(EXPERT_CHAT_EVENTS.MESSAGE_NEW, onNew);
      socket.off(EXPERT_CHAT_EVENTS.READ, onRead);
      socket.off(EXPERT_CHAT_EVENTS.CONVERSATION_UPDATED, onUpdated);
      socket.off(EXPERT_CHAT_EVENTS.TYPING, onTyping);
      socketRef.current = null;
      releaseChatSocket();
    };
  }, [conversationId, markRead, updateConv]);

  // Quay lại tab trình duyệt mà còn tin chưa đọc → đánh dấu đã đọc.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && conv && conv.unreadCount > 0) markRead();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [conv, markRead]);

  // Giữ vị trí cuộn: tin mới → xuống cuối (nếu đang ở cuối); tải tin cũ → giữ nguyên chỗ đang đọc.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (keepOffsetFromBottom.current !== null) {
      el.scrollTop = el.scrollHeight - keepOffsetFromBottom.current;
      keepOffsetFromBottom.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, otherTyping]);

  const loadOlder = async () => {
    if (!hasMore || !cursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await expertChatApi.listMessages(conversationId, cursor);
      const el = scrollRef.current;
      keepOffsetFromBottom.current = el ? el.scrollHeight - el.scrollTop : null;
      stickToBottom.current = false;
      setMessages((prev) => [...page.data.filter((m) => !prev.some((p) => p.id === m.id)), ...prev]);
      setHasMore(page.hasMore);
      setCursor(page.nextCursor);
    } catch {
      // Bấm lại sẽ thử tiếp
    } finally {
      setLoadingOlder(false);
    }
  };

  const emitTyping = (isTyping: boolean) => {
    const s = socketRef.current;
    if (s?.connected) s.emit(EXPERT_CHAT_EVENTS.TYPING, { conversationId, isTyping });
  };

  const stopTyping = () => {
    if (typingIdleTimer.current) clearTimeout(typingIdleTimer.current);
    if (typingSent.current) {
      typingSent.current = false;
      emitTyping(false);
    }
  };

  const onChangeText = (value: string) => {
    setText(value);
    setSendError(null);
    if (!value.trim()) {
      stopTyping();
      return;
    }
    if (!typingSent.current) {
      typingSent.current = true;
      emitTyping(true);
    }
    if (typingIdleTimer.current) clearTimeout(typingIdleTimer.current);
    typingIdleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const deliver = async (pending: LocalMessage) => {
    try {
      const saved = await expertChatApi.sendText(conversationId, pending.content ?? '', pending.clientMessageId!);
      setMessages((prev) => mergeMessage(prev, saved));
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) => (m.clientMessageId === pending.clientMessageId ? { ...m, localState: 'failed' } : m)),
      );
      setSendError(expertChatErrorText(err, 'Chưa gửi được tin nhắn. Bấm vào tin để gửi lại.'));
    }
  };

  const send = () => {
    const content = text.trim();
    if (!content || !conv) return;
    stopTyping();
    const clientMessageId = newClientId();
    const pending: LocalMessage = {
      id: clientMessageId,
      conversationId,
      senderAccountId: conv.provider.accountId,
      senderRole: 'PROVIDER',
      messageType: 'TEXT',
      content,
      attachmentUrl: null,
      clientMessageId,
      isRead: false,
      readAt: null,
      createdAt: new Date().toISOString(),
      localState: 'sending',
    };
    stickToBottom.current = true;
    setMessages((prev) => [...prev, pending]);
    setText('');
    deliver(pending);
  };

  const retry = (m: LocalMessage) => {
    setSendError(null);
    setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, localState: 'sending' } : x)));
    deliver(m);
  };

  const changeStatus = async (status: 'OPEN' | 'CLOSED') => {
    setStatusBusy(true);
    try {
      updateConv(await expertChatApi.updateStatus(conversationId, status));
    } catch (err) {
      setSendError(expertChatErrorText(err, 'Chưa đổi được trạng thái cuộc trò chuyện.'));
    } finally {
      setStatusBusy(false);
    }
  };

  const lastMineId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].senderRole === 'PROVIDER' && !messages[i].localState) return messages[i].id;
    }
    return null;
  }, [messages]);

  const closed = conv?.status === 'CLOSED';
  const customerName = conv?.customer.fullName ?? '';

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col">
      {/* Đầu khung */}
      <div className="px-4 sm:px-5 py-3 border-b border-[#ECE7FA] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {onBack && (
            <button
              onClick={onBack}
              className="lg:hidden w-9 h-9 shrink-0 rounded-full bg-[#F3F0FA] text-[#4B4764] flex items-center justify-center"
              aria-label="Quay lại danh sách"
            >
              <ArrowLeftOutlined />
            </button>
          )}
          <div className="min-w-0">
            <div className="font-bold text-[#1E1B2E] truncate">{customerName}</div>
            <div className="text-xs text-[#6E6A8A] truncate">{conv?.subject || 'Khách hàng'}</div>
          </div>
        </div>
        {conv && (
          <Button
            onClick={() => changeStatus(closed ? 'OPEN' : 'CLOSED')}
            loading={statusBusy}
            className="!rounded-xl !font-semibold !text-[#6027D2] !border-[#D6C8F5] whitespace-nowrap shrink-0"
          >
            {closed ? 'Mở lại cuộc trò chuyện' : 'Đóng cuộc trò chuyện'}
          </Button>
        )}
      </div>

      {/* Tin nhắn */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 bg-[#FBFAFE]">
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <Spin />
          </div>
        ) : loadError ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-sm text-[#6E6A8A]">
            {loadError}
            <Button type="link" onClick={loadFirst} className="!text-[#6027D2] !font-semibold">
              Thử lại
            </Button>
          </div>
        ) : (
          <div className="min-h-full flex flex-col justify-end gap-2">
            {hasMore && (
              <div className="self-center mb-1">
                <Button size="small" onClick={loadOlder} loading={loadingOlder} className="!rounded-full !text-xs">
                  Xem tin cũ hơn
                </Button>
              </div>
            )}
            {messages.length === 0 && (
              <div className="self-center text-sm text-[#8B86A4]">Chưa có tin nhắn nào.</div>
            )}
            {messages.map((m, i) => {
              const me = m.senderRole === 'PROVIDER';
              const showDay = i === 0 || !dayjs(messages[i - 1].createdAt).isSame(m.createdAt, 'day');
              let meta = dayjs(m.createdAt).format('HH:mm');
              if (m.localState === 'sending') meta = 'Đang gửi…';
              else if (m.localState === 'failed') meta = 'Chưa gửi được · Bấm để gửi lại';
              else if (m.id === lastMineId) meta += m.isRead ? ' · Đã xem' : ' · Chưa xem';
              const bubble = (
                <div
                  className={`max-w-[75%] sm:max-w-[60%] px-3.5 py-2 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words ${
                    me
                      ? 'bg-[#6027D2] text-white rounded-br-md'
                      : 'bg-white border border-[#ECE7FA] text-[#1E1B2E] rounded-bl-md'
                  } ${m.localState ? 'opacity-60' : ''}`}
                >
                  {m.messageType === 'IMAGE' && m.attachmentUrl && (
                    <Image src={m.attachmentUrl} width={200} className="rounded-lg mb-1" alt="Ảnh khách gửi" />
                  )}
                  {m.content}
                </div>
              );
              return (
                <React.Fragment key={m.id}>
                  {showDay && <div className="self-center text-[11px] text-[#8B86A4] my-1">{dayLabel(m.createdAt)}</div>}
                  <div className={`flex flex-col ${me ? 'items-end' : 'items-start'}`}>
                    {m.localState === 'failed' ? (
                      <button onClick={() => retry(m)} className="contents text-left">
                        {bubble}
                      </button>
                    ) : (
                      bubble
                    )}
                    <div className={`text-[11px] mt-0.5 ${m.localState === 'failed' ? 'text-[#E53E3E]' : 'text-[#8B86A4]'}`}>
                      {meta}
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
            {otherTyping && !closed && (
              <div className="text-xs italic text-[#6E6A8A]">{customerName} đang soạn tin…</div>
            )}
          </div>
        )}
      </div>

      {sendError && <div className="px-5 py-1.5 text-xs text-center text-[#E53E3E]">{sendError}</div>}

      {/* Ô nhập / đã đóng */}
      {closed ? (
        <div className="p-3.5 border-t border-[#ECE7FA] flex items-center justify-center gap-3 text-sm text-[#6E6A8A]">
          Cuộc trò chuyện đã đóng
          <button
            onClick={() => changeStatus('OPEN')}
            disabled={statusBusy}
            className="font-bold text-[#6027D2] disabled:opacity-60"
          >
            {statusBusy ? <LoadingOutlined /> : 'Mở lại'}
          </button>
        </div>
      ) : (
        <div className="p-3 border-t border-[#ECE7FA] flex items-end gap-2">
          <Input.TextArea
            value={text}
            onChange={(e) => onChangeText(e.target.value)}
            onPressEnter={(e) => {
              // Enter gửi, Shift+Enter xuống dòng; đang gõ dấu (bộ gõ tiếng Việt) thì không gửi.
              if (e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              send();
            }}
            placeholder="Nhập tin nhắn, Enter để gửi"
            autoSize={{ minRows: 1, maxRows: 5 }}
            maxLength={MAX_EXPERT_MESSAGE_LENGTH}
            disabled={loading || !!loadError}
            className="!rounded-xl !py-2.5"
          />
          <Button
            type="primary"
            icon={<SendOutlined />}
            onClick={send}
            disabled={!text.trim() || !conv}
            className="!h-11 !px-5 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold disabled:!bg-[#C4B5FD] disabled:!text-white"
          >
            Gửi
          </Button>
        </div>
      )}
    </div>
  );
}
