import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { apiClient } from '../../config/api';
import { uploadService } from '../../services/uploadService';
import type { OrderPickupFeeComplaint } from '../../services/orderService';
import { formatDateTime } from './orderMoney';

/**
 * Khiếu nại phí lấy cây (BE f7c3a95) — đơn huỷ mà vườn giữ phí lấy cây. Đọc order.pickupFeeComplaint:
 *   canOpen → nút "Khiếu nại phí lấy cây" + hạn; đã gửi → trạng thái + kết luận Admin.
 * POST /orders/:id/pickup-fee-complaint { reason ≤ 1000, photoUrls ≤ 5 }.
 */
const REASON_MAX = 1000;
const MAX_PHOTOS = 5;
const MAX_SCALE = 1.3;

export type PickupFeeComplaintView = OrderPickupFeeComplaint;

// BE trả mã lỗi (pickup-fee-complaint.service) → câu cho khách.
const ERROR_COPY: Record<string, string> = {
  COMPLAINT_NOT_ALLOWED: 'Đơn này không khiếu nại phí lấy cây được.',
  COMPLAINT_ALREADY_EXISTS: 'Bạn đã gửi khiếu nại cho đơn này rồi.',
  COMPLAINT_WINDOW_CLOSED: 'Đã quá hạn khiếu nại.',
  PICKUP_FEE_ALREADY_PAID: 'Phí lấy cây đã chuyển cho vườn, không khiếu nại được nữa.',
};

const STATUS_COPY = {
  OPEN: { icon: 'time-outline', color: '#B45309', bg: '#FFFBEB', title: 'Đang chờ Admin xem xét' },
  UPHELD: { icon: 'checkmark-circle', color: '#15803D', bg: '#F0FDF4', title: 'Bạn đúng: phí lấy cây được hoàn lại' },
  REJECTED: { icon: 'close-circle', color: '#B91C1C', bg: '#FEF2F2', title: 'Admin giữ nguyên: vườn giữ phí lấy cây' },
} as const;

export const PickupFeeComplaintSection: React.FC<{
  orderId: string;
  complaint?: PickupFeeComplaintView | null;
  onSent: () => void;
}> = ({ orderId, complaint, onSent }) => {
  const [visible, setVisible] = useState(false);
  const [reason, setReason] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  if (!complaint) return null;

  const pickPhoto = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (result.canceled || !result.assets?.[0]) return;
    setUploading(true);
    try {
      const url = await uploadService.uploadDocumentImage(result.assets[0].uri);
      setPhotos((prev) => [...prev, url].slice(0, MAX_PHOTOS));
    } catch {
      Alert.alert('Tải ảnh thất bại', 'Vui lòng thử lại.');
    } finally {
      setUploading(false);
    }
  };

  const send = async () => {
    if (!reason.trim()) return;
    setSending(true);
    try {
      await apiClient.post(`/orders/${orderId}/pickup-fee-complaint`, { reason: reason.trim(), photoUrls: photos });
      setVisible(false);
      onSent();
    } catch (err: any) {
      const code = err?.response?.data?.message;
      Alert.alert('Không gửi được', (typeof code === 'string' && ERROR_COPY[code]) || 'Vui lòng thử lại.');
      // Hết hạn / đã gửi ở máy khác → tải lại để thẻ hiện đúng trạng thái.
      if (typeof code === 'string' && ERROR_COPY[code]) {
        setVisible(false);
        onSent();
      }
    } finally {
      setSending(false);
    }
  };

  // Đã gửi khiếu nại → trạng thái + kết luận.
  if (complaint.status) {
    const c = STATUS_COPY[complaint.status];
    return (
      <View style={[styles.card, { backgroundColor: c.bg }]}>
        <View style={styles.titleRow}>
          <Ionicons name={c.icon as any} size={18} color={c.color} />
          <Text style={[styles.title, { color: c.color }]} maxFontSizeMultiplier={MAX_SCALE}>
            {c.title}
          </Text>
        </View>
        <Text style={styles.note} maxFontSizeMultiplier={MAX_SCALE}>
          Khiếu nại phí lấy cây · gửi lúc {formatDateTime(complaint.createdAt)}
        </Text>
        {complaint.status === 'OPEN' ? (
          <Text style={styles.note} maxFontSizeMultiplier={MAX_SCALE}>
            Phí lấy cây được giữ lại tới khi Admin so ảnh và trả lời.
          </Text>
        ) : complaint.resolutionNote ? (
          <Text style={styles.note} maxFontSizeMultiplier={MAX_SCALE}>
            Admin: {complaint.resolutionNote}
          </Text>
        ) : null}
      </View>
    );
  }
  if (!complaint.canOpen) return null;

  return (
    <View style={styles.card}>
      <Text style={styles.note} maxFontSizeMultiplier={MAX_SCALE}>
        Không đồng ý việc vườn giữ phí lấy cây? Bạn được khiếu nại 1 lần, trước {formatDateTime(complaint.dueAt)}.
      </Text>
      <TouchableOpacity style={styles.btn} onPress={() => setVisible(true)}>
        <Ionicons name="alert-circle-outline" size={18} color="#6027D2" />
        <Text style={styles.btnText} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
          Khiếu nại phí lấy cây
        </Text>
      </TouchableOpacity>

      <Modal visible={visible} transparent animationType="slide" onRequestClose={() => setVisible(false)}>
        <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Khiếu nại phí lấy cây</Text>
              <TouchableOpacity onPress={() => setVisible(false)} disabled={sending}>
                <Ionicons name="close-circle" size={24} color="#A0AEC0" />
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
              <Text style={styles.note}>
                Admin sẽ so ảnh bạn chụp lúc đặt đơn với ảnh vườn khám cây. Nếu bạn đúng, phí lấy cây được hoàn lại.
              </Text>
              <Text style={styles.inputLabel}>Lý do (bắt buộc)</Text>
              <TextInput
                style={styles.input}
                value={reason}
                onChangeText={setReason}
                placeholder="Ví dụ: Chậu hồ điệp tím vẫn khoẻ, vườn ghi sai cây."
                multiline
                maxLength={REASON_MAX}
              />
              <Text style={styles.counter}>
                {reason.length}/{REASON_MAX}
              </Text>
              <Text style={styles.inputLabel}>Ảnh (không bắt buộc, tối đa {MAX_PHOTOS})</Text>
              <View style={styles.photos}>
                {photos.map((u) => (
                  <Image key={u} source={{ uri: u }} style={styles.photo} />
                ))}
                {photos.length < MAX_PHOTOS && (
                  <TouchableOpacity style={styles.addPhoto} onPress={pickPhoto} disabled={uploading}>
                    {uploading ? <ActivityIndicator size="small" color="#6027D2" /> : <Ionicons name="camera-outline" size={22} color="#6027D2" />}
                  </TouchableOpacity>
                )}
              </View>
            </ScrollView>
            <View style={styles.footer}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setVisible(false)} disabled={sending}>
                <Text style={styles.cancelBtnText}>Quay lại</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmBtn, !reason.trim() && { opacity: 0.5 }]}
                onPress={send}
                disabled={sending || !reason.trim()}
              >
                {sending ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.confirmBtnText}>Gửi khiếu nại</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#EDF2F7', gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 14, fontWeight: '700', flexShrink: 1 },
  note: { fontSize: 12.5, color: '#4A5568', lineHeight: 18 },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    backgroundColor: '#F5F3FF',
  },
  btnText: { color: '#6027D2', fontWeight: '700', fontSize: 14 },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, maxHeight: '85%' },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: '#1A202C' },
  inputLabel: { fontSize: 13, fontWeight: '600', color: '#2D3748', marginTop: 6 },
  input: { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, padding: 10, minHeight: 80, textAlignVertical: 'top', fontSize: 14 },
  counter: { alignSelf: 'flex-end', fontSize: 11, color: '#A0AEC0' },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  photo: { width: 64, height: 64, borderRadius: 8 },
  addPhoto: { width: 64, height: 64, borderRadius: 8, borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#C4B5FD', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FBF8FF' },
  footer: { flexDirection: 'row', gap: 10, marginTop: 12 },
  cancelBtn: { flex: 1, paddingVertical: 12, borderRadius: 10, backgroundColor: '#EDF2F7', alignItems: 'center' },
  cancelBtnText: { fontWeight: '700', color: '#4A5568', fontSize: 14 },
  confirmBtn: { flex: 1, paddingVertical: 12, borderRadius: 10, backgroundColor: '#6027D2', alignItems: 'center' },
  confirmBtnText: { fontWeight: '700', color: '#FFFFFF', fontSize: 14 },
});
