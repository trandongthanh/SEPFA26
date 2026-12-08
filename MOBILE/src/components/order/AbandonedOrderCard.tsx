import React from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem } from '../../services/orderService';
import { formatDateTime } from './orderMoney';

/**
 * Đơn Admin đã chốt "khách bỏ cây" — từ khối `abandonment` BE trả (return-schedule-view.ts buildAbandonment).
 * Đơn đã COMPLETED, tiền đã chia (khách KHÔNG mở khiếu nại được nữa). Nhà vườn giữ cây cho khách 14 ngày
 * (plantHoldUntil); vườn bấm "khách đã đến lấy cây" thì có plantsCollectedAt.
 */

const DAY_MS = 24 * 3600_000;

export const AbandonedOrderCard: React.FC<{ order: OrderItem }> = ({ order }) => {
  const ab = order.abandonment;
  if (!ab) return null;

  const collected = !!ab.plantsCollectedAt;
  const holdUntil = ab.plantHoldUntil ? new Date(ab.plantHoldUntil).getTime() : null;
  const now = Date.now();
  const expired = holdUntil !== null && now > holdUntil;
  const daysLeft = holdUntil !== null ? Math.max(0, Math.ceil((holdUntil - now) / DAY_MS)) : null;
  const phone = order.provider?.phone;

  if (collected) {
    return (
      <View style={[styles.card, { borderColor: '#A7F3D0' }]}>
        <Text style={styles.title}>Bạn đã lấy lại cây</Text>
        <Text style={styles.note}>
          Đơn từng được chốt là bạn không nhận lại cây lúc {formatDateTime(ab.abandonedAt)}; nhà vườn đã xác nhận bạn
          tới lấy cây.
        </Text>
        <View style={[styles.innerBox, { backgroundColor: '#ECFDF5' }]}>
          <Text style={[styles.innerLabel, { color: '#065F46' }]}>Bạn đã lấy cây lúc</Text>
          <Text style={[styles.bigText, { color: '#047857' }]}>{formatDateTime(ab.plantsCollectedAt)}</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.card, { borderColor: expired ? '#FDE68A' : '#FECDCA' }]}>
      <View style={{ gap: 4 }}>
        <Text style={styles.title}>Đơn đã được chốt: bạn không nhận lại cây</Text>
        <Text style={styles.note}>
          Chốt lúc {formatDateTime(ab.abandonedAt)} vì nhà vườn không giao được cây cho bạn. Đơn đã hoàn tất và tiền đã
          chia.
        </Text>
      </View>
      {ab.plantHoldUntil && (
        <View style={styles.innerBox}>
          <Text style={styles.innerLabel}>Nhà vườn giữ cây cho bạn đến</Text>
          <Text style={[styles.bigText, expired && { color: '#B45309' }]}>{formatDateTime(ab.plantHoldUntil)}</Text>
          <Text style={styles.note}>
            {expired
              ? 'Đã hết thời gian giữ cây. Hãy liên hệ nhà vườn ngay nếu bạn vẫn muốn lấy cây.'
              : `Còn ${daysLeft} ngày. Sau thời gian này, cây hỏng là rủi ro của bạn.`}
          </Text>
        </View>
      )}
      {phone ? (
        <TouchableOpacity style={styles.primaryBtn} onPress={() => Linking.openURL(`tel:${phone}`)} activeOpacity={0.85}>
          <Ionicons name="call-outline" size={16} color="#FFFFFF" />
          <Text style={styles.primaryBtnText}>Gọi nhà vườn để hẹn lấy cây</Text>
        </TouchableOpacity>
      ) : (
        <Text style={styles.note}>Hãy liên hệ nhà vườn để hẹn lấy cây.</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1.5,
    gap: 12,
  },
  title: { fontSize: 15, fontWeight: '800', color: '#1A202C' },
  note: { fontSize: 12.5, color: '#4A5568', lineHeight: 18 },
  innerBox: { backgroundColor: '#FAF8FF', borderRadius: 12, padding: 12, gap: 4 },
  innerLabel: { fontSize: 12, color: '#718096' },
  bigText: { fontSize: 19, fontWeight: '800', color: '#4E1BA8' },
  primaryBtn: {
    flexDirection: 'row',
    gap: 6,
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: '#6027D2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
});
