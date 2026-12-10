import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import {
  PAYMENT_CLAIM_MAX_AMOUNT,
  PAYMENT_CLAIM_MAX_OPEN,
  PAYMENT_CLAIM_MAX_PHOTOS,
  PAYMENT_CLAIM_NOTE_MAX,
  PaymentClaimItem,
  paymentClaimService,
} from '../../services/paymentClaimService';
import { uploadService } from '../../services/uploadService';

// Phiếu báo đã chuyển tiền của khách trên một đơn: danh sách phiếu đã gửi + form gửi phiếu mới.
// Khách chuyển tiền nhưng đơn không cập nhật (sai nội dung, thiếu tiền, chuyển trễ, trả 2 lần) → gửi phiếu
// kèm ảnh sao kê; admin đối chiếu rồi hoàn khoản đó lại. Phiếu không ghi tiền vào đơn.

type View_ = 'list' | 'form';

interface Props {
  visible: boolean;
  orderId: string;
  orderCode?: string | null;
  // 'form' khi mở từ nút dưới phần thanh toán; 'list' khi mở từ tab Hỗ trợ.
  initialView: View_;
  onClose: () => void;
  // Báo số phiếu cho màn chi tiết đơn (thẻ ở tab Hỗ trợ).
  onCountChange?: (total: number) => void;
}

const formatVnd = (v: string | number) => `${Number(v || 0).toLocaleString('vi-VN')}đ`;
const pad = (n: number) => String(n).padStart(2, '0');
const formatDateTime = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

// "09:58 30/11/2026" → Date; null nếu sai định dạng hoặc ngày không tồn tại.
const parseTransferredAt = (text: string): Date | null => {
  const m = text.trim().match(/^(\d{1,2}):(\d{2})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, hh, mi, dd, mm, yyyy] = m.map(Number);
  const d = new Date(yyyy, mm - 1, dd, hh, mi);
  if (d.getFullYear() !== yyyy || d.getMonth() !== mm - 1 || d.getDate() !== dd || hh > 23 || mi > 59) return null;
  return d;
};

const STATUS_INFO = (c: PaymentClaimItem): { label: string; color: string; bg: string } => {
  if (c.status === 'REJECTED') return { label: 'Bị từ chối', color: '#DC2626', bg: '#FEE2E2' };
  if (c.status === 'RESOLVED') {
    return c.refund?.status === 'PAID'
      ? { label: 'Đã hoàn tiền', color: '#15803D', bg: '#DCFCE7' }
      : { label: 'Đã duyệt · chờ chuyển tiền', color: '#15803D', bg: '#DCFCE7' };
  }
  return { label: 'Đang chờ LanCare kiểm tra', color: '#B45309', bg: '#FEF3C7' };
};

export const PaymentClaimsModal: React.FC<Props> = ({
  visible,
  orderId,
  orderCode,
  initialView,
  onClose,
  onCountChange,
}) => {
  const [view, setView] = useState<View_>(initialView);
  const [claims, setClaims] = useState<PaymentClaimItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);

  // form
  const [amountText, setAmountText] = useState('');
  const [timeText, setTimeText] = useState('');
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<{ amount?: string; time?: string; photos?: string }>({});

  const openCount = claims.filter((c) => c.status === 'OPEN').length;
  const limitReached = openCount >= PAYMENT_CLAIM_MAX_OPEN;

  // Giữ callback trong ref: màn cha hay truyền hàm viết trực tiếp, để vào deps sẽ làm effect mở modal chạy lại và xoá form.
  const onCountChangeRef = useRef(onCountChange);
  onCountChangeRef.current = onCountChange;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const data = await paymentClaimService.listForOrder(orderId);
      setClaims(data);
      onCountChangeRef.current?.(data.length);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  const resetForm = () => {
    setAmountText('');
    setTimeText('');
    setNote('');
    setPhotos([]);
    setErrors({});
  };

  useEffect(() => {
    if (!visible) return;
    setView(initialView);
    resetForm();
    void load();
  }, [visible, initialView, load]);

  const handleAmountChange = (text: string) => {
    const digits = text.replace(/\D/g, '').replace(/^0+/, '').slice(0, 11);
    setAmountText(digits ? Number(digits).toLocaleString('vi-VN') : '');
    if (errors.amount) setErrors((e) => ({ ...e, amount: undefined }));
  };

  const handlePickPhoto = async () => {
    if (photos.length >= PAYMENT_CLAIM_MAX_PHOTOS || uploading) return;
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (result.canceled || !result.assets?.[0]?.uri) return;
      setUploading(true);
      const url = await uploadService.uploadDocumentImage(result.assets[0].uri);
      setPhotos((prev) => [...prev, url].slice(0, PAYMENT_CLAIM_MAX_PHOTOS));
      setErrors((e) => ({ ...e, photos: undefined }));
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Không tải được ảnh. Vui lòng thử lại.';
      Alert.alert('Tải ảnh', Array.isArray(msg) ? msg.join('\n') : msg);
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async () => {
    const amount = Number(amountText.replace(/\D/g, ''));
    const next: typeof errors = {};
    if (!amount) next.amount = 'Nhập số tiền bạn đã chuyển.';
    else if (amount > PAYMENT_CLAIM_MAX_AMOUNT) next.amount = 'Số tiền quá lớn.';
    let transferredAt: string | undefined;
    if (timeText.trim()) {
      const d = parseTransferredAt(timeText);
      if (!d) next.time = 'Nhập theo mẫu giờ:phút ngày/tháng/năm, ví dụ 09:58 30/11/2026.';
      else if (d.getTime() > Date.now() + 5 * 60 * 1000) next.time = 'Thời gian chuyển không được ở tương lai.';
      else transferredAt = d.toISOString();
    }
    if (photos.length === 0) next.photos = 'Cần ít nhất 1 ảnh sao kê hoặc ảnh chụp màn hình chuyển khoản.';
    setErrors(next);
    if (Object.keys(next).length) return;

    setSubmitting(true);
    try {
      await paymentClaimService.create(orderId, {
        amount,
        ...(transferredAt ? { transferredAt } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        photos: photos.map((photoUrl) => ({ photoUrl })),
      });
      Alert.alert('Đã gửi phiếu báo', 'Admin sẽ đối chiếu ảnh sao kê và hoàn lại khoản này cho bạn.');
      resetForm();
      setView('list');
      await load();
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Không gửi được phiếu báo. Vui lòng thử lại.';
      Alert.alert('Gửi phiếu báo', Array.isArray(msg) ? msg.join('\n') : msg);
    } finally {
      setSubmitting(false);
    }
  };

  const goBack = () => {
    if (submitting) return;
    // Mở thẳng vào form mà chưa có phiếu nào → quay lại là đóng luôn.
    if (view === 'form' && claims.length > 0) setView('list');
    else onClose();
  };

  const renderClaim = (c: PaymentClaimItem) => {
    const s = STATUS_INFO(c);
    return (
      <View key={c.id} style={styles.claim}>
        <View style={styles.claimTop}>
          <Text style={styles.claimAmount}>{formatVnd(c.amount)}</Text>
          <View style={[styles.pill, { backgroundColor: s.bg }]}>
            <Text style={[styles.pillText, { color: s.color }]}>{s.label}</Text>
          </View>
        </View>
        <Text style={styles.sub}>
          Gửi {formatDateTime(c.createdAt)} · {c.photos?.length || 0} ảnh
          {c.transferredAt ? ` · CK lúc ${formatDateTime(c.transferredAt)}` : ''}
        </Text>
        {c.note ? <Text style={styles.claimNote}>{c.note}</Text> : null}
        {c.status === 'REJECTED' && c.rejectReason ? (
          <View style={styles.reason}>
            <Text style={styles.reasonText}>Lý do: {c.rejectReason}</Text>
          </View>
        ) : null}
        {c.status === 'RESOLVED' && c.refund?.status === 'PAID' && c.refund.receiptUrl ? (
          <TouchableOpacity style={styles.receiptRow} onPress={() => Linking.openURL(c.refund!.receiptUrl!)}>
            <Image source={{ uri: c.refund.receiptUrl }} style={styles.receiptThumb} />
            <Text style={styles.link}>Xem biên lai chuyển khoản</Text>
            <Ionicons name="chevron-forward" size={14} color="#6027D2" />
          </TouchableOpacity>
        ) : null}
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={goBack}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <TouchableOpacity onPress={goBack} hitSlop={10} accessibilityLabel="Quay lại">
            <Ionicons name="arrow-back" size={22} color="#1E1B2E" />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>{view === 'form' ? 'Báo đã chuyển tiền' : 'Phiếu báo đã chuyển tiền'}</Text>
            {orderCode ? <Text style={styles.headerSub}>Đơn #{orderCode}</Text> : null}
          </View>
        </View>

        {view === 'list' ? (
          <ScrollView contentContainerStyle={styles.body}>
            {loading ? (
              <ActivityIndicator color="#6027D2" style={{ marginTop: 40 }} />
            ) : loadError ? (
              <View style={styles.center}>
                <Text style={styles.sub}>Không tải được danh sách phiếu.</Text>
                <TouchableOpacity style={[styles.btn, styles.btnOutline]} onPress={load}>
                  <Text style={styles.btnOutlineText}>Thử lại</Text>
                </TouchableOpacity>
              </View>
            ) : claims.length === 0 ? (
              <View style={styles.center}>
                <Ionicons name="receipt-outline" size={48} color="#CBD5E0" />
                <Text style={styles.emptyTitle}>Chưa có phiếu báo nào</Text>
                <Text style={[styles.sub, { textAlign: 'center' }]}>
                  Nếu bạn đã chuyển tiền mà đơn chưa cập nhật, hãy gửi phiếu báo kèm ảnh sao kê.
                </Text>
              </View>
            ) : (
              claims.map(renderClaim)
            )}

            {!loading && !loadError ? (
              <>
                <TouchableOpacity
                  style={[styles.btn, styles.btnOutline, limitReached && styles.btnDisabled]}
                  disabled={limitReached}
                  onPress={() => {
                    resetForm();
                    setView('form');
                  }}
                >
                  <Ionicons name="add" size={18} color={limitReached ? '#A0AEC0' : '#6027D2'} />
                  <Text style={[styles.btnOutlineText, limitReached && { color: '#A0AEC0' }]}>Gửi phiếu báo mới</Text>
                </TouchableOpacity>
                <Text style={[styles.sub, { textAlign: 'center' }]}>
                  {limitReached
                    ? `Đã có ${PAYMENT_CLAIM_MAX_OPEN} phiếu đang chờ xử lý. Vui lòng chờ LanCare kiểm tra.`
                    : `Mỗi đơn tối đa ${PAYMENT_CLAIM_MAX_OPEN} phiếu đang chờ xử lý.`}
                </Text>
              </>
            ) : null}
          </ScrollView>
        ) : (
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
              <View style={styles.info}>
                <Ionicons name="information-circle" size={18} color="#3730A3" />
                <Text style={styles.infoText}>
                  Admin sẽ đối chiếu và hoàn lại khoản chuyển không khớp cho bạn. Đơn vẫn cần thanh toán lại đúng nội dung.
                </Text>
              </View>

              {limitReached ? (
                <View style={styles.reason}>
                  <Text style={styles.reasonText}>
                    Đơn này đã có {PAYMENT_CLAIM_MAX_OPEN} phiếu đang chờ xử lý. Vui lòng chờ LanCare kiểm tra trước khi gửi thêm.
                  </Text>
                </View>
              ) : null}

              <View style={styles.field}>
                <Text style={styles.label}>Số tiền đã chuyển (VNĐ) *</Text>
                <TextInput
                  style={[styles.input, errors.amount && styles.inputError]}
                  value={amountText}
                  onChangeText={handleAmountChange}
                  keyboardType="number-pad"
                  placeholder="VD: 1.314.000"
                  placeholderTextColor="#A098C2"
                />
                {errors.amount ? <Text style={styles.error}>{errors.amount}</Text> : null}
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Thời gian chuyển theo sao kê</Text>
                <TextInput
                  style={[styles.input, errors.time && styles.inputError]}
                  value={timeText}
                  onChangeText={(t) => {
                    setTimeText(t);
                    if (errors.time) setErrors((e) => ({ ...e, time: undefined }));
                  }}
                  placeholder="VD: 09:58 30/11/2026 (không bắt buộc)"
                  placeholderTextColor="#A098C2"
                  keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
                  autoCorrect={false}
                />
                {errors.time ? <Text style={styles.error}>{errors.time}</Text> : null}
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Ghi chú</Text>
                <TextInput
                  style={[styles.input, { minHeight: 72, textAlignVertical: 'top' }]}
                  value={note}
                  onChangeText={setNote}
                  maxLength={PAYMENT_CLAIM_NOTE_MAX}
                  multiline
                  placeholder="VD: Em ghi nhầm nội dung, thiếu mã đơn"
                  placeholderTextColor="#A098C2"
                />
                <Text style={styles.counter}>
                  {note.length}/{PAYMENT_CLAIM_NOTE_MAX}
                </Text>
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Ảnh sao kê (1–{PAYMENT_CLAIM_MAX_PHOTOS} ảnh) *</Text>
                <View style={styles.photos}>
                  {photos.map((url, i) => (
                    <View key={url} style={styles.photo}>
                      <Image source={{ uri: url }} style={styles.photoImg} />
                      <TouchableOpacity
                        style={styles.photoRemove}
                        onPress={() => setPhotos((prev) => prev.filter((_, idx) => idx !== i))}
                        accessibilityLabel={`Xoá ảnh ${i + 1}`}
                      >
                        <Ionicons name="close" size={12} color="#FFFFFF" />
                      </TouchableOpacity>
                    </View>
                  ))}
                  {photos.length < PAYMENT_CLAIM_MAX_PHOTOS ? (
                    <TouchableOpacity
                      style={[styles.photo, styles.photoAdd, errors.photos && styles.inputError]}
                      onPress={handlePickPhoto}
                      disabled={uploading}
                      accessibilityLabel="Thêm ảnh sao kê"
                    >
                      {uploading ? <ActivityIndicator color="#6027D2" /> : <Ionicons name="add" size={26} color="#6027D2" />}
                    </TouchableOpacity>
                  ) : null}
                </View>
                {errors.photos ? <Text style={styles.error}>{errors.photos}</Text> : null}
              </View>

              <TouchableOpacity
                style={[styles.btn, styles.btnPrimary, (submitting || uploading || limitReached) && styles.btnDisabled]}
                onPress={handleSubmit}
                disabled={submitting || uploading || limitReached}
              >
                {submitting ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.btnPrimaryText}>Gửi phiếu báo</Text>}
              </TouchableOpacity>
            </ScrollView>
          </KeyboardAvoidingView>
        )}
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F6F4FC' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#ECE7FA',
  },
  headerTitle: { fontSize: 17, fontWeight: '700', color: '#1E1B2E' },
  headerSub: { fontSize: 12, color: '#6E6A8A', marginTop: 1 },
  body: { padding: 16, gap: 12, paddingBottom: 40 },
  center: { alignItems: 'center', gap: 8, paddingVertical: 32 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: '#1E1B2E' },
  claim: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#ECE7FA', padding: 12, gap: 6 },
  claimTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  claimAmount: { fontSize: 16, fontWeight: '800', color: '#1E1B2E' },
  claimNote: { fontSize: 13, color: '#1E1B2E' },
  pill: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, flexShrink: 1 },
  pillText: { fontSize: 11.5, fontWeight: '700' },
  sub: { fontSize: 12, color: '#6E6A8A' },
  reason: { backgroundColor: '#FEF2F2', borderRadius: 10, padding: 9 },
  reasonText: { fontSize: 12.5, color: '#991B1B', lineHeight: 18 },
  receiptRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  receiptThumb: { width: 40, height: 52, borderRadius: 6, borderWidth: 1, borderColor: '#ECE7FA', backgroundColor: '#F1F0F6' },
  link: { fontSize: 12.5, fontWeight: '700', color: '#6027D2' },
  info: { flexDirection: 'row', gap: 8, backgroundColor: '#EEF2FF', borderRadius: 12, padding: 11 },
  infoText: { flex: 1, fontSize: 12.5, color: '#3730A3', lineHeight: 18 },
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: '600', color: '#1E1B2E' },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2DDF0',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#1E1B2E',
  },
  inputError: { borderColor: '#F87171' },
  error: { fontSize: 12, color: '#DC2626' },
  counter: { fontSize: 11, color: '#A098C2', textAlign: 'right' },
  photos: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  photo: { width: 80, height: 80, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: '#ECE7FA', backgroundColor: '#FFFFFF' },
  photoImg: { width: '100%', height: '100%' },
  photoAdd: { borderStyle: 'dashed', borderWidth: 1.5, borderColor: '#C7BFE4', backgroundColor: '#FBF8FF', alignItems: 'center', justifyContent: 'center' },
  photoRemove: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(30,27,46,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 12, paddingVertical: 12 },
  btnPrimary: { backgroundColor: '#6027D2', marginTop: 4 },
  btnPrimaryText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  btnOutline: { borderWidth: 1.5, borderColor: '#DDD2F7', backgroundColor: '#FFFFFF' },
  btnOutlineText: { color: '#6027D2', fontWeight: '700', fontSize: 14 },
  btnDisabled: { opacity: 0.55 },
});
