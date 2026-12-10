import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  ExpertConversation,
  ExpertMessage,
  MAX_EXPERT_MESSAGE_LENGTH,
  expertChatErrorText,
  expertChatService,
} from '../services/expertChatService';
import { socketService } from '../services/socketService';
import { useExpertChat } from '../context/ExpertChatContext';
import { formatClock, formatDayLabel, isSameDay } from '../utils/chatTime';

interface ChatRoomScreenProps {
  navigation: any;
  route: { params: { conversationId: string; conversation?: ExpertConversation } };
}

// Tin đang gửi / gửi lỗi chỉ có ở máy này, chưa có trên BE.
type LocalMessage = ExpertMessage & { localState?: 'sending' | 'failed' };
type Row =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'msg'; key: string; msg: LocalMessage };

const TYPING_IDLE_MS = 3000;
const TYPING_SHOW_MS = 6000;
const CHAT_POLL_MS = 4000;

const newClientId = () => `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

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

export const ChatRoomScreen: React.FC<ChatRoomScreenProps> = ({ navigation, route }) => {
  const { conversationId } = route.params;
  const { refreshUnreadCount } = useExpertChat();
  const [conv, setConv] = useState<ExpertConversation | null>(route.params.conversation ?? null);
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [otherTyping, setOtherTyping] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const typingSentRef = useRef(false);
  const typingIdleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingShowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markRead = useCallback(async () => {
    try {
      await expertChatService.markAsRead(conversationId);
      setConv((c) => (c ? { ...c, unreadCount: 0 } : c));
      refreshUnreadCount();
    } catch {
      // Lần sau mở lại sẽ đánh dấu tiếp
    }
  }, [conversationId, refreshUnreadCount]);

  const loadFirst = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [c, page] = await Promise.all([
        expertChatService.getConversation(conversationId),
        expertChatService.listMessages(conversationId),
      ]);
      setConv(c);
      setMessages(page.data);
      setHasMore(page.hasMore);
      setCursor(page.nextCursor);
      markRead();
    } catch (err) {
      setLoadError(expertChatErrorText(err, 'Không tải được cuộc trò chuyện.'));
    } finally {
      setLoading(false);
    }
  }, [conversationId, markRead]);

  useEffect(() => {
    loadFirst();
  }, [loadFirst]);

  const loadOlder = async () => {
    if (!hasMore || !cursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await expertChatService.listMessages(conversationId, cursor);
      setMessages((prev) => [...page.data.filter((m) => !prev.some((p) => p.id === m.id)), ...prev]);
      setHasMore(page.hasMore);
      setCursor(page.nextCursor);
    } catch {
      // Cuộn lên lại sẽ thử tiếp
    } finally {
      setLoadingOlder(false);
    }
  };

  // Realtime
  useEffect(() => {
    const offs = [
      socketService.onExpertChatMessageNew((d) => {
        if (d?.conversationId !== conversationId) return;
        setMessages((prev) => mergeMessage(prev, d.message));
        if (d.conversation) setConv(d.conversation);
        if (d.message.senderRole === 'PROVIDER') {
          setOtherTyping(false);
          if (AppState.currentState === 'active') markRead();
        }
      }),
      socketService.onExpertChatRead((d) => {
        if (d?.conversationId !== conversationId || d.readerRole !== 'PROVIDER') return;
        setMessages((prev) =>
          prev.map((m) => (m.senderRole === 'CUSTOMER' && !m.isRead && !m.localState ? { ...m, isRead: true, readAt: d.readAt } : m)),
        );
      }),
      socketService.onExpertChatConversationUpdated((d) => {
        if (d?.conversation?.id === conversationId) setConv(d.conversation);
      }),
      socketService.onExpertChatTyping((d) => {
        if (d?.conversationId !== conversationId || d.role !== 'PROVIDER') return;
        setOtherTyping(d.isTyping);
        if (typingShowTimer.current) clearTimeout(typingShowTimer.current);
        if (d.isTyping) typingShowTimer.current = setTimeout(() => setOtherTyping(false), TYPING_SHOW_MS);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [conversationId, markRead]);

  // Tải bù tin bị lỡ: socket nối lại, app quay lại từ nền, và hỏi lại mỗi 4 giây khi đang mở màn chat.
  // BE chỉ phát tin qua socket một lần, không gửi lại cho máy đang mất kết nối.
  const resync = useCallback(async () => {
    try {
      const page = await expertChatService.listMessages(conversationId);
      setMessages((prev) => {
        let next = prev;
        page.data.forEach((m) => {
          // Chỉ gộp tin mới hoặc tin đổi "đã xem" → không vẽ lại màn mỗi 4 giây khi không có gì đổi.
          const cur = next.find((x) => x.id === m.id || (!!m.clientMessageId && x.clientMessageId === m.clientMessageId));
          if (!cur || cur.localState || cur.isRead !== m.isRead) next = mergeMessage(next, m);
        });
        if (next === prev) return prev;
        return [...next].sort((a, b) => {
          if (!!a.localState !== !!b.localState) return a.localState ? 1 : -1;
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        });
      });
      if (page.data.some((m) => m.senderRole === 'PROVIDER' && !m.isRead)) markRead();
    } catch {
      // Lần sau thử tiếp
    }
  }, [conversationId, markRead]);

  useEffect(() => {
    const offConnect = socketService.onConnect(resync);
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') resync();
    });
    // Hỏi lại cả khi app tưởng socket còn nối: đổi mạng / tắt màn hình làm kết nối "chết" mà socket.io
    // mặc định 45 giây mới phát hiện → tin web gửi trong lúc đó trễ tới 45 giây.
    const poll = setInterval(() => {
      if (AppState.currentState === 'active') resync();
    }, CHAT_POLL_MS);
    return () => {
      offConnect();
      appSub.remove();
      clearInterval(poll);
    };
  }, [resync]);

  // Ra khỏi màn: báo ngừng soạn tin, dọn hẹn giờ
  useEffect(
    () => () => {
      if (typingSentRef.current) socketService.emitExpertChatTyping(conversationId, false);
      if (typingIdleTimer.current) clearTimeout(typingIdleTimer.current);
      if (typingShowTimer.current) clearTimeout(typingShowTimer.current);
    },
    [conversationId],
  );

  const stopTyping = () => {
    if (typingIdleTimer.current) clearTimeout(typingIdleTimer.current);
    if (typingSentRef.current) {
      typingSentRef.current = false;
      socketService.emitExpertChatTyping(conversationId, false);
    }
  };

  const onChangeText = (value: string) => {
    setText(value);
    setSendError(null);
    if (!value.trim()) {
      stopTyping();
      return;
    }
    if (!typingSentRef.current) {
      typingSentRef.current = true;
      socketService.emitExpertChatTyping(conversationId, true);
    }
    if (typingIdleTimer.current) clearTimeout(typingIdleTimer.current);
    typingIdleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const deliver = async (pending: LocalMessage) => {
    try {
      const saved = await expertChatService.sendText(conversationId, pending.content ?? '', pending.clientMessageId!);
      setMessages((prev) => mergeMessage(prev, saved));
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) => (m.clientMessageId === pending.clientMessageId ? { ...m, localState: 'failed' } : m)),
      );
      setSendError(expertChatErrorText(err, 'Chưa gửi được tin nhắn. Chạm vào tin để gửi lại.'));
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
      senderAccountId: conv.customer.accountId,
      senderRole: 'CUSTOMER',
      messageType: 'TEXT',
      content,
      attachmentUrl: null,
      clientMessageId,
      isRead: false,
      readAt: null,
      createdAt: new Date().toISOString(),
      localState: 'sending',
    };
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
    setMenuOpen(false);
    setStatusBusy(true);
    try {
      setConv(await expertChatService.updateStatus(conversationId, status));
    } catch (err) {
      setSendError(expertChatErrorText(err, 'Chưa đổi được trạng thái cuộc trò chuyện.'));
    } finally {
      setStatusBusy(false);
    }
  };

  // Danh sách đảo ngược (mới nhất ở dưới cùng), chèn dòng ngăn ngày.
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    messages.forEach((m, i) => {
      if (i === 0 || !isSameDay(messages[i - 1].createdAt, m.createdAt)) {
        out.push({ kind: 'day', key: `day-${m.id}`, label: formatDayLabel(m.createdAt) });
      }
      out.push({ kind: 'msg', key: m.id, msg: m });
    });
    return out.reverse();
  }, [messages]);

  const lastMineId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].senderRole === 'CUSTOMER') return messages[i].id;
    }
    return null;
  }, [messages]);

  const name = conv?.provider.displayName ?? '';
  const closed = conv?.status === 'CLOSED';

  const renderRow = ({ item }: { item: Row }) => {
    if (item.kind === 'day') return <Text style={styles.day}>{item.label}</Text>;
    const m = item.msg;
    const me = m.senderRole === 'CUSTOMER';
    let meta = formatClock(m.createdAt);
    if (m.localState === 'sending') meta = 'Đang gửi…';
    else if (m.localState === 'failed') meta = 'Chưa gửi được · Chạm để gửi lại';
    else if (me && m.id === lastMineId && m.isRead) meta += ' · Đã xem';
    const bubble = (
      <View style={[styles.bubble, me ? styles.bubbleMe : styles.bubbleThem, m.localState && styles.bubblePending]}>
        {m.messageType === 'IMAGE' && m.attachmentUrl ? (
          <Image source={{ uri: m.attachmentUrl }} style={styles.image} resizeMode="cover" />
        ) : null}
        {m.content ? <Text style={[styles.text, me && styles.textMe]}>{m.content}</Text> : null}
      </View>
    );
    return (
      <View style={[styles.msgWrap, me ? styles.alignEnd : styles.alignStart]}>
        {m.localState === 'failed' ? (
          <TouchableOpacity onPress={() => retry(m)} activeOpacity={0.7}>
            {bubble}
          </TouchableOpacity>
        ) : (
          bubble
        )}
        <Text style={[styles.meta, m.localState === 'failed' && styles.metaFailed]}>{meta}</Text>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.iconButton} onPress={() => navigation.goBack()} testID="chat-back">
          <Ionicons name="arrow-back" size={22} color="#1A202C" />
        </TouchableOpacity>
        <View style={styles.headerText}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {name}
          </Text>
          <Text style={styles.headerSub} numberOfLines={1}>
            {conv?.subject || (conv?.provider.providerType === 'EXPERT' ? 'Chuyên gia' : 'Vườn ươm')}
          </Text>
        </View>
        <TouchableOpacity style={styles.iconButton} onPress={() => setMenuOpen(true)} disabled={!conv} testID="chat-menu">
          <Ionicons name="ellipsis-vertical" size={20} color="#4A5568" />
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {loading ? (
          <ActivityIndicator color="#6027D2" style={styles.loader} />
        ) : loadError ? (
          <View style={styles.center}>
            <Text style={styles.errorText}>{loadError}</Text>
            <TouchableOpacity onPress={loadFirst}>
              <Text style={styles.link}>Thử lại</Text>
            </TouchableOpacity>
          </View>
        ) : rows.length === 0 ? (
          // Để ngoài FlatList inverted: Android lật cả chiều ngang nên chữ trong danh sách rỗng bị ngược.
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyText}>Gửi tin nhắn đầu tiên để hỏi {name}.</Text>
            {otherTyping && !closed ? <Text style={styles.typing}>{name} đang soạn tin…</Text> : null}
          </View>
        ) : (
          <FlatList
            inverted
            data={rows}
            keyExtractor={(r) => r.key}
            renderItem={renderRow}
            contentContainerStyle={styles.listContent}
            onEndReached={loadOlder}
            onEndReachedThreshold={0.3}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              otherTyping && !closed ? <Text style={styles.typing}>{name} đang soạn tin…</Text> : null
            }
            ListFooterComponent={loadingOlder ? <ActivityIndicator color="#6027D2" style={styles.older} /> : null}
          />
        )}

        {sendError ? <Text style={styles.sendError}>{sendError}</Text> : null}

        {closed ? (
          <View style={styles.closedBar}>
            <Text style={styles.closedText}>Cuộc trò chuyện đã đóng</Text>
            <TouchableOpacity onPress={() => changeStatus('OPEN')} disabled={statusBusy}>
              {statusBusy ? <ActivityIndicator size="small" color="#6027D2" /> : <Text style={styles.link}>Mở lại</Text>}
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.composer}>
            <TextInput
              style={styles.input}
              placeholder="Nhập tin nhắn"
              placeholderTextColor="#A0AEC0"
              value={text}
              onChangeText={onChangeText}
              maxLength={MAX_EXPERT_MESSAGE_LENGTH}
              multiline
              numberOfLines={1}
              editable={!loading && !loadError}
            />
            <TouchableOpacity
              style={[styles.send, !text.trim() && styles.sendDisabled]}
              onPress={send}
              disabled={!text.trim() || !conv}
              testID="chat-send"
            >
              <Ionicons name="send" size={18} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
        )}
      </KeyboardAvoidingView>

      {/* Menu ⋯ */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <TouchableOpacity style={styles.menuScrim} activeOpacity={1} onPress={() => setMenuOpen(false)}>
          <View style={styles.menu}>
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => {
                setMenuOpen(false);
                if (conv) navigation.navigate('ProviderDetail', { providerId: conv.provider.providerId });
              }}
            >
              <Ionicons name="storefront-outline" size={18} color="#4A5568" />
              <Text style={styles.menuText}>
                {conv?.provider.providerType === 'EXPERT' ? 'Xem trang chuyên gia' : 'Xem trang vườn'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.menuItem} onPress={() => changeStatus(closed ? 'OPEN' : 'CLOSED')}>
              <Ionicons name={closed ? 'lock-open-outline' : 'lock-closed-outline'} size={18} color="#4A5568" />
              <Text style={styles.menuText}>{closed ? 'Mở lại cuộc trò chuyện' : 'Đóng cuộc trò chuyện'}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F7FAFC' },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  iconButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#EDF2F7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: { flex: 1, minWidth: 0, marginHorizontal: 10 },
  headerTitle: { fontSize: 16, fontWeight: '700', color: '#1A202C' },
  headerSub: { fontSize: 12, color: '#718096' },
  loader: { marginTop: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 },
  errorText: { fontSize: 14, color: '#4A5568', textAlign: 'center' },
  listContent: { padding: 16, gap: 8, flexGrow: 1 },
  day: { alignSelf: 'center', fontSize: 11, color: '#94A3B8', marginVertical: 4 },
  msgWrap: { maxWidth: '100%' },
  alignEnd: { alignItems: 'flex-end' },
  alignStart: { alignItems: 'flex-start' },
  bubble: { maxWidth: '80%', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16 },
  bubbleMe: { backgroundColor: '#6027D2', borderBottomRightRadius: 4 },
  bubbleThem: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', borderBottomLeftRadius: 4 },
  bubblePending: { opacity: 0.6 },
  image: { width: 200, height: 200, borderRadius: 10, marginBottom: 4, backgroundColor: '#EDF2F7' },
  text: { fontSize: 14, color: '#1E293B', lineHeight: 20 },
  textMe: { color: '#FFFFFF' },
  meta: { fontSize: 11, color: '#94A3B8', marginTop: 2 },
  metaFailed: { color: '#E53E3E' },
  typing: { fontSize: 12, color: '#718096', fontStyle: 'italic', marginTop: 4 },
  older: { marginVertical: 8 },
  emptyWrap: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', padding: 16, gap: 6 },
  emptyText: { fontSize: 13, color: '#94A3B8', textAlign: 'center' },
  sendError: { fontSize: 12, color: '#E53E3E', textAlign: 'center', paddingHorizontal: 16, paddingVertical: 6 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    padding: 10,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  input: {
    flex: 1,
    maxHeight: 120,
    backgroundColor: '#F7FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E0',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 9,
    paddingBottom: 9,
    fontSize: 14,
    color: '#2D3748',
  },
  send: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#6027D2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { backgroundColor: '#C4B5FD' },
  closedBar: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  closedText: { fontSize: 13, color: '#718096' },
  link: { fontSize: 14, color: '#6027D2', fontWeight: '700' },
  menuScrim: { flex: 1, backgroundColor: 'rgba(26,32,44,0.25)', alignItems: 'flex-end', paddingTop: 60, paddingRight: 12 },
  menu: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 6,
    minWidth: 230,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  menuText: { fontSize: 14, color: '#1A202C', fontWeight: '500' },
});
