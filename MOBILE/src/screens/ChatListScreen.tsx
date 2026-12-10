import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import {
  ExpertConversation,
  ExpertConversationStatus,
  expertChatService,
} from '../services/expertChatService';
import { socketService } from '../services/socketService';
import { formatListTime } from '../utils/chatTime';

const PAGE_SIZE = 20;
const TABS: { key: ExpertConversationStatus; label: string }[] = [
  { key: 'OPEN', label: 'Đang mở' },
  { key: 'CLOSED', label: 'Đã đóng' },
];

const byLatest = (a: ExpertConversation, b: ExpertConversation) =>
  new Date(b.lastMessageAt ?? b.updatedAt).getTime() - new Date(a.lastMessageAt ?? a.updatedAt).getTime();

export const ChatListScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const [tab, setTab] = useState<ExpertConversationStatus>('OPEN');
  const [rows, setRows] = useState<ExpertConversation[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const load = useCallback(async (status: ExpertConversationStatus, mode: 'initial' | 'refresh' | 'silent') => {
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    try {
      const res = await expertChatService.listConversations({ status, page: 1, limit: PAGE_SIZE });
      if (tabRef.current !== status) return;
      setRows(res.data);
      setTotal(res.total);
      setPage(1);
      setError(null);
    } catch {
      if (tabRef.current === status) setError('Không tải được danh sách tin nhắn.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    setRows([]);
    load(tab, 'initial');
  }, [tab, load]);

  // Quay lại tab (vd từ phòng chat về) → tải lại im lặng để số chưa đọc đúng.
  useFocusEffect(
    useCallback(() => {
      load(tabRef.current, 'silent');
    }, [load]),
  );

  // Tin mới / đóng-mở ở máy khác → cập nhật dòng tương ứng, đưa lên đầu.
  useEffect(() => {
    const upsert = (conv: ExpertConversation) => {
      setRows((prev) => {
        const rest = prev.filter((c) => c.id !== conv.id);
        if (conv.status !== tabRef.current) return rest;
        return [conv, ...rest].sort(byLatest);
      });
    };
    const offs = [
      socketService.onExpertChatMessageNew((d) => d?.conversation && upsert(d.conversation)),
      socketService.onExpertChatConversationUpdated((d) => d?.conversation && upsert(d.conversation)),
      // Socket nối lại sau khi rớt / chạy nền: tải bù tin bị lỡ.
      socketService.onConnect(() => load(tabRef.current, 'silent')),
    ];
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') load(tabRef.current, 'silent');
    });
    return () => {
      offs.forEach((off) => off());
      appSub.remove();
    };
  }, [load]);

  const loadMore = async () => {
    if (loadingMore || loading || rows.length >= total) return;
    setLoadingMore(true);
    try {
      const res = await expertChatService.listConversations({ status: tab, page: page + 1, limit: PAGE_SIZE });
      setRows((prev) => [...prev, ...res.data.filter((c) => !prev.some((p) => p.id === c.id))]);
      setPage(page + 1);
      setTotal(res.total);
    } catch {
      // Cuộn lại sẽ thử tiếp
    } finally {
      setLoadingMore(false);
    }
  };

  const renderItem = ({ item }: { item: ExpertConversation }) => {
    const unread = item.unreadCount > 0;
    const mine = item.lastMessageSenderAccountId === item.customer.accountId;
    return (
      <TouchableOpacity
        style={[styles.card, unread && styles.cardUnread]}
        activeOpacity={0.8}
        onPress={() => navigation.navigate('ChatRoom', { conversationId: item.id, conversation: item })}
      >
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{item.provider.displayName.substring(0, 2).toUpperCase()}</Text>
        </View>
        <View style={styles.cardBody}>
          <View style={styles.row}>
            <Text style={[styles.name, unread && styles.nameUnread]} numberOfLines={1}>
              {item.provider.displayName}
            </Text>
            <Text style={styles.time}>{formatListTime(item.lastMessageAt)}</Text>
          </View>
          {item.subject ? (
            <Text style={styles.subject} numberOfLines={1}>
              {item.subject}
            </Text>
          ) : null}
          <View style={styles.row}>
            <Text style={[styles.preview, unread && styles.previewUnread]} numberOfLines={1}>
              {item.lastMessagePreview
                ? `${mine ? 'Bạn: ' : ''}${item.lastMessagePreview}`
                : 'Chưa có tin nhắn'}
            </Text>
            {unread ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{item.unreadCount > 99 ? '99+' : item.unreadCount}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Tin nhắn</Text>
      </View>
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <TouchableOpacity
            key={t.key}
            style={[styles.tabButton, tab === t.key && styles.tabButtonActive]}
            onPress={() => setTab(t.key)}
          >
            <Text style={[styles.tabText, tab === t.key && styles.tabTextActive]}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading ? (
        <ActivityIndicator color="#6027D2" style={styles.loader} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={rows.length === 0 ? styles.emptyContainer : styles.listContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => load(tab, 'refresh')} colors={['#6027D2']} />
          }
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={loadingMore ? <ActivityIndicator color="#6027D2" style={styles.footer} /> : null}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons name="chatbubbles-outline" size={44} color="#CBD5E0" />
              <Text style={styles.emptyTitle}>
                {error ?? (tab === 'OPEN' ? 'Chưa có cuộc trò chuyện nào' : 'Chưa có cuộc trò chuyện đã đóng')}
              </Text>
              {error ? (
                <TouchableOpacity onPress={() => load(tab, 'initial')}>
                  <Text style={styles.retry}>Thử lại</Text>
                </TouchableOpacity>
              ) : tab === 'OPEN' ? (
                <Text style={styles.emptyHint}>Bấm Nhắn tin ở trang một vườn hoặc chuyên gia để hỏi.</Text>
              ) : null}
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
};

// Kiểu theo màn Thông báo (NotificationsScreen) cho đồng bộ.
const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F7FAFC' },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#EDF2F7',
  },
  headerTitle: { fontSize: 20, fontWeight: '800', color: '#1A202C' },
  tabs: { flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#FFFFFF', gap: 10 },
  tabButton: { paddingVertical: 6, paddingHorizontal: 14, borderRadius: 20, backgroundColor: '#F1F5F9' },
  tabButtonActive: { backgroundColor: '#6027D2' },
  tabText: { fontSize: 13, fontWeight: '600', color: '#64748B' },
  tabTextActive: { color: '#FFFFFF' },
  loader: { marginTop: 40 },
  listContent: { padding: 16, gap: 10 },
  emptyContainer: { flexGrow: 1, padding: 16 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 12,
  },
  cardUnread: { backgroundColor: '#FAF5FF', borderColor: '#E9D8FD' },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#6027D2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15 },
  cardBody: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { flex: 1, fontSize: 14, fontWeight: '600', color: '#1E293B' },
  nameUnread: { fontWeight: '800', color: '#0F172A' },
  time: { fontSize: 11, color: '#94A3B8' },
  subject: { fontSize: 12, color: '#6027D2', fontWeight: '600', marginTop: 1 },
  preview: { flex: 1, fontSize: 13, color: '#64748B', marginTop: 2 },
  previewUnread: { color: '#1E293B', fontWeight: '600' },
  badge: {
    backgroundColor: '#E53E3E',
    borderRadius: 10,
    minWidth: 20,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  badgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  footer: { marginVertical: 12 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 60, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: '#4A5568', textAlign: 'center' },
  emptyHint: { fontSize: 13, color: '#718096', textAlign: 'center' },
  retry: { fontSize: 14, color: '#6027D2', fontWeight: '700' },
});
