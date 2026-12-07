import React, { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { OrderItem, orderService } from '../services/orderService';
import { useOrderLiveRefresh } from '../hooks/useOrderLiveRefresh';
import { OrderReturnNotice, returnNoticeOf } from '../components/order/OrderReturnNotice';
import {
  videoCallService,
  CALLABLE_ORDER_STATUSES,
} from '../services/videoCallService';

interface OrdersScreenProps {
  navigation: any;
  route?: any;
}

const TABS = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'PENDING_PROVIDER', label: 'Chờ duyệt' },
  { key: 'IN_CARE', label: 'Đang chăm sóc' },
  { key: 'COMPLETED', label: 'Hoàn thành' },
  { key: 'PAID', label: 'Đã thanh toán' },
];

// Tab "Đã thanh toán": mọi đơn đã trả tiền, từ lúc thanh toán tới khi xong / tranh chấp.
const PAID_TAB_STATUSES = new Set([
  'PAID',
  'HANDOVER_IN_PROGRESS',
  'HANDOVER_AWAITING_CONFIRM',
  'IN_CARE',
  'RETURN_IN_PROGRESS',
  'RETURN_AWAITING_CONFIRM',
  'COMPLETED',
  'DISPUTED',
]);

const STATUS_MAP: Record<string, { label: string; color: string; bg: string }> = {
  DRAFT: { label: 'Đơn nháp', color: '#718096', bg: '#EDF2F7' },
  PENDING_PROVIDER: { label: 'Chờ duyệt', color: '#D69E2E', bg: '#FEFCBF' },
  AGREEMENT_PENDING: { label: 'Ký hợp đồng', color: '#DD6B20', bg: '#FEEBC8' },
  AWAITING_PAYMENT: { label: 'Chờ thanh toán', color: '#3182CE', bg: '#EBF8FF' },
  PAID: { label: 'Đã thanh toán', color: '#38A169', bg: '#C6F6D5' },
  HANDOVER_IN_PROGRESS: { label: 'Bàn giao', color: '#805AD5', bg: '#E9D8FD' },
  HANDOVER_AWAITING_CONFIRM: { label: 'Chờ xác nhận bàn giao', color: '#D97706', bg: '#FEF3C7' },
  IN_CARE: { label: 'Đang chăm sóc', color: '#6027D2', bg: '#F3E8FF' },
  RETURN_IN_PROGRESS: { label: 'Đang trả cây', color: '#805AD5', bg: '#E9D8FD' },
  RETURN_AWAITING_CONFIRM: { label: 'Chờ nghiệm thu cây', color: '#D97706', bg: '#FEF3C7' },
  COMPLETED: { label: 'Hoàn thành', color: '#2F855A', bg: '#C6F6D5' },
  REJECTED: { label: 'Từ chối', color: '#E53E3E', bg: '#FED7D7' },
  EXPIRED: { label: 'Quá hạn', color: '#718096', bg: '#EDF2F7' },
  CANCELLED: { label: 'Đã huỷ', color: '#A0AEC0', bg: '#E2E8F0' },
  DISPUTED: { label: 'Tranh chấp', color: '#C53030', bg: '#FED7D7' },
};

export const OrdersScreen: React.FC<OrdersScreenProps> = ({ navigation, route }) => {
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<string>('ALL');
  const [callingOrderId, setCallingOrderId] = useState<string | null>(null);
  const [page, setPage] = useState<number>(1);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  // Tăng mỗi lần tải lại: kết quả của tab cũ về muộn sẽ bị bỏ, không ghi đè tab đang xem.
  const requestIdRef = useRef(0);

  const handleQuickCall = async (orderId: string) => {
    setCallingOrderId(orderId);
    try {
      const active = await videoCallService.getActive(orderId).catch(() => ({ call: null }));
      let session;
      if (active?.call) {
        session = await videoCallService.joinCall(active.call.id);
      } else {
        session = await videoCallService.createCall(orderId);
      }
      navigation.navigate('VideoCall', {
        callId: session.call.id,
        session,
        orderId,
      });
    } catch (err: any) {
      console.error('Quick call error:', err);
      const msg =
        err?.response?.data?.message || err?.message || 'Không thể bắt đầu cuộc gọi.';
      Alert.alert('Gọi video', Array.isArray(msg) ? msg.join('\n') : msg);
    } finally {
      setCallingOrderId(null);
    }
  };

  // Tải lại trang 1 của tab. Tab "Đã thanh toán" gộp nhiều trạng thái mà BE chỉ lọc được 1,
  // nên tải đủ mọi trang rồi lọc ở máy; các tab khác phân trang ở BE, cuộn tới cuối thì tải thêm.
  const fetchOrders = async (statusTab = activeTab) => {
    const requestId = ++requestIdRef.current;
    try {
      if (statusTab === 'PAID') {
        const all = await orderService.listAllOrders('ALL');
        if (requestId !== requestIdRef.current) return;
        setOrders(all.filter((o) => PAID_TAB_STATUSES.has(o.status)));
        setPage(1);
        setHasMore(false);
      } else {
        const res = await orderService.listOrders(statusTab, 1);
        if (requestId !== requestIdRef.current) return;
        setOrders(res.items);
        setPage(1);
        setHasMore(res.hasMore);
      }
    } catch (err: any) {
      if (requestId !== requestIdRef.current) return;
      console.error('Error fetching orders:', err);
      setOrders([]);
      setHasMore(false);
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  const handleLoadMore = async () => {
    if (!hasMore || loadingMore || loading || refreshing || activeTab === 'PAID') return;
    const requestId = requestIdRef.current;
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const res = await orderService.listOrders(activeTab, nextPage);
      if (requestId !== requestIdRef.current) return;
      // Bỏ trùng phòng khi có đơn mới chen vào làm lệch trang.
      setOrders((prev) => {
        const seen = new Set(prev.map((o) => o.id));
        return [...prev, ...res.items.filter((o) => !seen.has(o.id))];
      });
      setPage(nextPage);
      setHasMore(res.hasMore);
    } catch (err: any) {
      console.error('Error loading more orders:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      const initialTab = route?.params?.initialTab;
      const targetTab = initialTab || activeTab;
      if (initialTab && initialTab !== activeTab) {
        setActiveTab(initialTab);
      }
      fetchOrders(targetTab);
    }, [activeTab, route?.params?.initialTab])
  );

  // Đơn nào đổi trạng thái (socket / quá hạn / mở lại app) → tải lại tab đang xem, không cần kéo làm mới.
  useOrderLiveRefresh(null, () => fetchOrders(activeTab));

  const handleTabChange = (tabKey: string) => {
    setActiveTab(tabKey);
    setLoading(true);
    fetchOrders(tabKey);
  };

  const handleRefresh = () => {
    setRefreshing(true);
    fetchOrders(activeTab);
  };

  const renderOrderItem = ({ item }: { item: OrderItem }) => {
    // Khách đã đồng ý biên bản nhận cây: đơn VẪN là HANDOVER_AWAITING_CONFIRM (BE giữ nguyên tới khi vườn
    // nộp tiền bảo đảm), chỉ phiên nhận cây sang AWAITING_DEPOSIT — giống màn chi tiết (OrderDetailScreen).
    const isAwaitingDeposit =
      item.status === 'HANDOVER_AWAITING_CONFIRM' && item.handoverStatus === 'AWAITING_DEPOSIT';
    const statusInfo = item.isOverdue
      ? { label: 'Đã quá hạn', color: '#C53030', bg: '#FED7D7' }
      : isAwaitingDeposit
      ? { label: 'Chờ vườn nộp tiền bảo lãnh', color: '#2563EB', bg: '#EFF6FF' }
      : STATUS_MAP[item.status] || {
          label: 'Đang cập nhật',
          color: '#4A5568',
          bg: '#EDF2F7',
        };

    const formattedDate = item.scheduledPickupAt
      ? new Date(item.scheduledPickupAt).toLocaleDateString('vi-VN')
      : '';

    // Chặng trả cây: lấy sớm / bị báo vắng / không nhận lại cây (đọc cột của đơn trong danh sách).
    const returnNotice = returnNoticeOf(item);

    return (
      <TouchableOpacity
        style={[styles.orderCard, returnNotice?.needsAction && { borderWidth: 1.5, borderColor: '#F59E0B' }]}
        activeOpacity={0.8}
        onPress={() => navigation.navigate('OrderDetail', { orderId: item.id })}
      >
        <View style={styles.cardHeader}>
          <View style={styles.codeRow}>
            <Ionicons name="receipt-outline" size={16} color="#6027D2" />
            <Text style={styles.orderCode}>#{item.orderCode}</Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: statusInfo.bg }]}>
            <Text style={[styles.statusBadgeText, { color: statusInfo.color }]}>
              {statusInfo.label}
            </Text>
          </View>
        </View>

        <View style={styles.cardBody}>
          <Text style={styles.packageName}>
            {item.servicePackage?.name || 'Gói chăm sóc tiêu chuẩn'}
          </Text>
          {item.provider?.gardenName ? (
            <Text style={styles.gardenName}>
              <Ionicons name="storefront-outline" size={12} color="#718096" />{' '}
              {item.provider.gardenName}
            </Text>
          ) : null}

          <View style={styles.metaRow}>
            <Text style={styles.metaText}>Số chậu: {item.plantCount || 1} chậu</Text>
            {formattedDate ? (
              <Text style={styles.metaText}>Hẹn lấy: {formattedDate}</Text>
            ) : null}
          </View>
        </View>

        <OrderReturnNotice notice={returnNotice} />

        {item.status === 'RETURN_AWAITING_CONFIRM' && (
          <View
            style={{
              backgroundColor: '#ECFDF5',
              borderWidth: 1,
              borderColor: '#6EE7B7',
              borderRadius: 10,
              paddingHorizontal: 10,
              paddingVertical: 8,
              marginBottom: 10,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#047857' }}>
              Nhà vườn đã tải thông tin trả cây — Bấm vào đơn để kiểm tra & xác nhận nhận lại cây
            </Text>
          </View>
        )}

        {item.status === 'HANDOVER_AWAITING_CONFIRM' && (
          <View
            style={{
              backgroundColor: isAwaitingDeposit ? '#EFF6FF' : '#ECFDF5',
              borderWidth: 1,
              borderColor: isAwaitingDeposit ? '#93C5FD' : '#6EE7B7',
              borderRadius: 10,
              paddingHorizontal: 10,
              paddingVertical: 8,
              marginBottom: 10,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: isAwaitingDeposit ? '#1D4ED8' : '#047857' }}>
              {isAwaitingDeposit
                ? 'Bạn đã xác nhận bàn giao — Đang chờ nhà vườn nộp tiền bảo lãnh (tối đa 2 giờ)'
                : 'Nhà vườn đã tải biên bản bàn giao — Bấm vào đơn để kiểm tra & xác nhận bàn giao cây'}
            </Text>
          </View>
        )}

        <View style={styles.cardFooter}>
          <View style={styles.priceBox}>
            <Text style={styles.priceLabel}>Tổng tiền:</Text>
            <Text style={styles.priceValue} numberOfLines={1}>
              {Number(item.provisionalTotal || 0).toLocaleString('vi-VN')} VNĐ
            </Text>
          </View>

          {CALLABLE_ORDER_STATUSES.includes(item.status as any) && (
            <TouchableOpacity
              style={styles.quickCallBtn}
              onPress={() => handleQuickCall(item.id)}
              disabled={callingOrderId === item.id}
              activeOpacity={0.8}
            >
              {callingOrderId === item.id ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Ionicons name="videocam" size={14} color="#FFFFFF" />
                  <Text style={styles.quickCallText}>Gọi video</Text>
                </>
              )}
            </TouchableOpacity>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Đơn hàng của tôi</Text>
      </View>

      {/* Tabs */}
      <View style={styles.tabContainer}>
        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={TABS}
          keyExtractor={(t) => t.key}
          renderItem={({ item }) => (
            <TouchableOpacity
              style={[styles.tabButton, activeTab === item.key && styles.tabButtonActive]}
              onPress={() => handleTabChange(item.key)}
            >
              <Text
                style={[
                  styles.tabButtonText,
                  activeTab === item.key && styles.tabButtonTextActive,
                ]}
              >
                {item.label}
              </Text>
            </TouchableOpacity>
          )}
          contentContainerStyle={styles.tabContent}
        />
      </View>

      {loading ? (
        <View style={styles.loadingArea}>
          <ActivityIndicator size="large" color="#6027D2" />
          <Text style={styles.loadingText}>Đang tải danh sách đơn hàng...</Text>
        </View>
      ) : (
        <FlatList
          data={orders}
          keyExtractor={(item) => item.id}
          renderItem={renderOrderItem}
          contentContainerStyle={orders.length === 0 ? styles.emptyListContent : styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              colors={['#6027D2']}
            />
          }
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.3}
          ListFooterComponent={
            loadingMore ? (
              <ActivityIndicator style={{ paddingVertical: 16 }} color="#6027D2" />
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Ionicons name="receipt-outline" size={60} color="#CBD5E0" />
              <Text style={styles.emptyTitle}>Chưa có đơn hàng nào</Text>
              <Text style={styles.emptySubtext}>
                Các gói dịch vụ bạn đã đặt sẽ hiển thị danh sách và tiến độ tại đây.
              </Text>
              <TouchableOpacity
                style={styles.exploreButton}
                onPress={() => navigation.navigate('Home')}
              >
                <Text style={styles.exploreButtonText}>Duyệt gói dịch vụ ngay</Text>
              </TouchableOpacity>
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
    backgroundColor: '#F6F4FC',
  },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#1A202C',
  },
  tabContainer: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#EDF2F7',
    paddingVertical: 8,
  },
  tabContent: {
    paddingHorizontal: 16,
    gap: 8,
  },
  tabButton: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#F7FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  tabButtonActive: {
    backgroundColor: '#F3E8FF',
    borderColor: '#6027D2',
  },
  tabButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#718096',
  },
  tabButtonTextActive: {
    color: '#6027D2',
    fontWeight: '700',
  },
  loadingArea: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: '#718096',
  },
  listContent: {
    padding: 16,
    gap: 12,
  },
  emptyListContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  orderCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#EDF2F7',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  cardHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F7FAFC',
  },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  orderCode: {
    fontSize: 13,
    fontWeight: '700',
    color: '#2D3748',
    flexShrink: 1,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    maxWidth: '100%',
    flexShrink: 1,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    flexShrink: 1,
  },
  cardBody: {
    paddingVertical: 10,
  },
  packageName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#1A202C',
  },
  gardenName: {
    fontSize: 12,
    color: '#718096',
    marginTop: 4,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 6,
    marginTop: 8,
  },
  metaText: {
    fontSize: 12,
    color: '#4A5568',
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F7FAFC',
  },
  priceBox: {
    flex: 1,
    minWidth: 0,
  },
  priceLabel: {
    fontSize: 12,
    color: '#718096',
  },
  priceValue: {
    fontSize: 15,
    fontWeight: '800',
    color: '#6027D2',
  },
  quickCallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#6027D2',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    gap: 4,
  },
  quickCallText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#4A5568',
    marginTop: 16,
  },
  emptySubtext: {
    fontSize: 13,
    color: '#718096',
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 18,
  },
  exploreButton: {
    marginTop: 20,
    backgroundColor: '#6027D2',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
  },
  exploreButtonText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
  },
});
