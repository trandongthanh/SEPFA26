import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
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
  getNotificationOrderId,
  NotificationItem,
  notificationService,
  NotificationType,
} from '../services/notificationService';
import { useNotification } from '../context/NotificationContext';

interface NotificationsScreenProps {
  navigation: any;
}

const getNotificationStyle = (type: NotificationType) => {
  if (
    type.startsWith('ORDER_') ||
    type.startsWith('AGREEMENT_') ||
    type.startsWith('HANDOVER_') ||
    type.startsWith('RETURN_')
  ) {
    return {
      icon: 'cube-outline' as const,
      color: '#6027D2',
      bg: '#F3E8FF',
    };
  }
  if (type.includes('PAID') || type.startsWith('DISBURSEMENT_')) {
    return {
      icon: 'cash-outline' as const,
      color: '#059669',
      bg: '#D1FAE5',
    };
  }
  if (type.startsWith('ADDON_') || type === 'CARE_REPORT_SUBMITTED') {
    return {
      icon: 'leaf-outline' as const,
      color: '#0284C7',
      bg: '#E0F2FE',
    };
  }
  if (type.startsWith('DISPUTE_')) {
    return {
      icon: 'alert-circle-outline' as const,
      color: '#E11D48',
      bg: '#FFE4E6',
    };
  }
  if (type === 'EXPERT_CHAT_MESSAGE') {
    return {
      icon: 'chatbubble-ellipses-outline' as const,
      color: '#6027D2',
      bg: '#F3E8FF',
    };
  }
  if (type === 'VIDEO_CALL_MISSED') {
    return {
      icon: 'videocam-outline' as const,
      color: '#D97706',
      bg: '#FEF3C7',
    };
  }
  return {
    icon: 'notifications-outline' as const,
    color: '#4F46E5',
    bg: '#EEF2FF',
  };
};

const formatTimeAgo = (dateStr: string): string => {
  if (!dateStr) return '';
  const now = new Date();
  const date = new Date(dateStr);
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffSec < 60) return 'Vừa xong';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} giờ trước`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return 'Hôm qua';
  if (diffDay < 7) return `${diffDay} ngày trước`;

  return date.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
};

export const NotificationsScreen: React.FC<NotificationsScreenProps> = ({ navigation }) => {
  const [activeTab, setActiveTab] = useState<'ALL' | 'UNREAD'>('ALL');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);

  const { unreadCount, refreshUnreadCount, decrementUnreadCount, setUnreadCount } = useNotification();

  const fetchNotifications = useCallback(
    async (targetPage = 1, isRefresh = false) => {
      try {
        if (targetPage === 1 && !isRefresh) {
          setLoading(true);
        }
        const res = await notificationService.getNotifications({
          page: targetPage,
          limit: 20,
          unreadOnly: activeTab === 'UNREAD',
        });

        if (targetPage === 1) {
          setNotifications(res.data);
        } else {
          setNotifications((prev) => [...prev, ...res.data]);
        }
        // BE không trả totalPages → tự tính từ total / limit.
        setTotalPages(Math.max(1, Math.ceil(res.total / (res.limit || 20))));
        setPage(targetPage);
        setUnreadCount(res.unreadCount);
      } catch (err) {
        console.error('Lỗi tải thông báo:', err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeTab, setUnreadCount],
  );

  // Khi chuyển tab hoặc màn hình được focus
  useFocusEffect(
    useCallback(() => {
      fetchNotifications(1);
      refreshUnreadCount();
    }, [fetchNotifications, refreshUnreadCount]),
  );

  const handleRefresh = () => {
    setRefreshing(true);
    fetchNotifications(1, true);
    refreshUnreadCount();
  };

  const handleLoadMore = () => {
    if (page < totalPages && !loading) {
      fetchNotifications(page + 1);
    }
  };

  const handleMarkAsRead = async (item: NotificationItem) => {
    if (!item.isRead) {
      try {
        await notificationService.markAsRead(item.id);
        setNotifications((prev) =>
          prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)),
        );
        decrementUnreadCount();
      } catch (err) {
        console.error('Lỗi đánh dấu đã đọc:', err);
      }
    }

    // Đơn, khiếu nại, add-on, báo cáo chăm sóc, tiền hoàn, cuộc gọi nhỡ → mở chi tiết đơn.
    const orderId = getNotificationOrderId(item);
    if (orderId) {
      navigation.navigate('OrderDetail', { orderId });
    } else if (item.refEntity === 'EXPERT_CHAT' && item.refId) {
      // Tin nhắn hỗ trợ chuyên gia → mở đúng cuộc trò chuyện (refId = mã cuộc trò chuyện).
      navigation.navigate('ChatRoom', { conversationId: item.refId });
    } else if (item.refEntity === 'CUSTOMER_PROFILE') {
      // Kết quả eKYC / xác minh hồ sơ → tab Tài khoản.
      navigation.navigate('Profile');
    }
  };

  const handleMarkAllAsRead = async () => {
    if (unreadCount === 0) return;
    try {
      await notificationService.markAllAsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch (err) {
      console.error('Lỗi đánh dấu tất cả đã đọc:', err);
    }
  };

  const renderItem = ({ item }: { item: NotificationItem }) => {
    const styleInfo = getNotificationStyle(item.type);

    return (
      <TouchableOpacity
        style={[styles.itemCard, !item.isRead && styles.unreadItemCard]}
        activeOpacity={0.7}
        onPress={() => handleMarkAsRead(item)}
      >
        <View style={[styles.iconWrapper, { backgroundColor: styleInfo.bg }]}>
          <Ionicons name={styleInfo.icon} size={20} color={styleInfo.color} />
        </View>

        <View style={styles.itemContent}>
          <View style={styles.itemHeader}>
            <Text
              style={[styles.itemTitle, !item.isRead && styles.unreadItemTitle]}
              numberOfLines={1}
            >
              {item.title}
            </Text>
            {!item.isRead && <View style={styles.unreadDot} />}
          </View>

          <Text style={styles.itemBody} numberOfLines={2}>
            {item.body}
          </Text>

          <View style={styles.itemFooter}>
            <Text style={styles.itemTime}>{formatTimeAgo(item.createdAt)}</Text>
            {getNotificationOrderId(item) && (
              <View style={styles.tagOrder}>
                <Text style={styles.tagOrderText}>Xem đơn hàng</Text>
                <Ionicons name="chevron-forward" size={12} color="#6027D2" />
              </View>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Text style={styles.headerTitle}>Thông báo</Text>
          {unreadCount > 0 && (
            <View style={styles.badgeCount}>
              <Text style={styles.badgeCountText}>
                {unreadCount > 99 ? '99+' : unreadCount}
              </Text>
            </View>
          )}
        </View>

        {unreadCount > 0 && (
          <TouchableOpacity
            style={styles.btnReadAll}
            activeOpacity={0.7}
            onPress={handleMarkAllAsRead}
          >
            <Ionicons name="checkmark-done" size={16} color="#6027D2" />
            <Text style={styles.btnReadAllText}>Đã đọc hết</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Tabs */}
      <View style={styles.tabsContainer}>
        <TouchableOpacity
          style={[styles.tabButton, activeTab === 'ALL' && styles.tabButtonActive]}
          activeOpacity={0.7}
          onPress={() => setActiveTab('ALL')}
        >
          <Text
            style={[styles.tabButtonText, activeTab === 'ALL' && styles.tabButtonTextActive]}
          >
            Tất cả
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabButton, activeTab === 'UNREAD' && styles.tabButtonActive]}
          activeOpacity={0.7}
          onPress={() => setActiveTab('UNREAD')}
        >
          <Text
            style={[
              styles.tabButtonText,
              activeTab === 'UNREAD' && styles.tabButtonTextActive,
            ]}
          >
            Chưa đọc {unreadCount > 0 ? `(${unreadCount})` : ''}
          </Text>
        </TouchableOpacity>
      </View>

      {/* List */}
      {loading ? (
        <View style={styles.centerLoading}>
          <ActivityIndicator size="small" color="#6027D2" />
          <Text style={styles.loadingText}>Đang tải thông báo...</Text>
        </View>
      ) : (
        <FlatList
          data={notifications}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={
            notifications.length === 0 ? styles.emptyContainer : styles.listContent
          }
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              colors={['#6027D2']}
            />
          }
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.3}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <View style={styles.emptyIconCircle}>
                <Ionicons name="notifications-off-outline" size={36} color="#A0AEC0" />
              </View>
              <Text style={styles.emptyTitle}>
                {activeTab === 'UNREAD'
                  ? 'Không có thông báo chưa đọc'
                  : 'Chưa có thông báo nào'}
              </Text>
              <Text style={styles.emptySubtitle}>
                Các cập nhật về đơn hàng, báo cáo chăm sóc và tài chính sẽ xuất hiện tại đây.
              </Text>
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F7FAFC',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#EDF2F7',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#1A202C',
  },
  badgeCount: {
    backgroundColor: '#E53E3E',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 12,
  },
  badgeCountText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  btnReadAll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: '#F3E8FF',
  },
  btnReadAllText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6027D2',
  },
  tabsContainer: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    gap: 10,
  },
  tabButton: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
  },
  tabButtonActive: {
    backgroundColor: '#6027D2',
  },
  tabButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  tabButtonTextActive: {
    color: '#FFFFFF',
  },
  listContent: {
    padding: 16,
    gap: 10,
  },
  itemCard: {
    flexDirection: 'row',
    padding: 12,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 12,
  },
  unreadItemCard: {
    backgroundColor: '#FDFCFF',
    borderColor: '#DDD6FE',
  },
  iconWrapper: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemContent: {
    flex: 1,
    justifyContent: 'center',
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1E293B',
    flex: 1,
  },
  unreadItemTitle: {
    fontWeight: '700',
    color: '#0F172A',
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#6027D2',
    marginLeft: 6,
  },
  itemBody: {
    fontSize: 13,
    color: '#64748B',
    lineHeight: 18,
    marginBottom: 6,
  },
  itemFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  itemTime: {
    fontSize: 11,
    color: '#94A3B8',
  },
  tagOrder: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  tagOrderText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6027D2',
  },
  centerLoading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 13,
    color: '#64748B',
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingVertical: 64,
  },
  emptyIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#EDF2F7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1A202C',
    marginBottom: 6,
    textAlign: 'center',
  },
  emptySubtitle: {
    fontSize: 13,
    color: '#718096',
    textAlign: 'center',
    lineHeight: 18,
  },
});

