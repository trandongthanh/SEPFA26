import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem, ReturnSchedule, orderService } from '../../services/orderService';
import { formatDateTime } from './orderMoney';

/**
 * Khách bị nhà vườn báo vắng lúc trả cây — khớp BE (return-schedule-view.ts, early-return.service.ts reschedule):
 *  - Vắng 1 lần, `returnSchedule.canReschedule` → nút chọn giờ giao lại (1 lần), giờ trong
 *    [redeliveryEarliest, redeliveryLatest] = [lúc xem + 3 giờ, báo vắng + 48 giờ]. Hạn bấm = báo vắng + 45 giờ
 *    (3 giờ cuối không còn giờ hợp lệ — trùng câu trong thông báo BE gửi khách).
 *  - Đã chọn (`redeliveryAt`) → giờ giao lại; quá giờ + 30 phút mà vườn chưa trả → vườn trễ hẹn.
 *  - Vắng 2 lần / quá hạn chọn (`awaitingAdmin`) → chờ quản trị viên, nút gọi nhà vườn.
 * Ghi chú lý do của vườn KHÔNG có trong chi tiết đơn của khách (chỉ có trong thông báo).
 */

const HOUR_MS = 3600_000;
const SLOT_MS = 30 * 60_000;
const MIN_LEAD_MS = 3 * HOUR_MS;
const RETURNING = ['IN_CARE', 'RETURN_IN_PROGRESS'];
const STALE_CODES = ['RESCHEDULE_NOT_AVAILABLE', 'RESCHEDULE_ALREADY_USED', 'RESCHEDULE_WINDOW_CLOSED', 'INVALID_STATE_TRANSITION'];

const DOW = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const ddmm = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/**
 * Các mốc chọn được: mỗi 30 phút từ (earliest làm tròn lên 30 phút) tới latest. Khoảng quá hẹp (dưới 30 phút)
 * → dùng đúng latest. Nhóm theo ngày để chọn ngày rồi chọn giờ.
 */
function buildSlots(earliestIso: string, latestIso: string) {
  const earliest = new Date(earliestIso).getTime();
  const latest = new Date(latestIso).getTime();
  const slots: Date[] = [];
  for (let t = Math.ceil(earliest / SLOT_MS) * SLOT_MS; t <= latest; t += SLOT_MS) slots.push(new Date(t));
  if (slots.length === 0 && latest >= earliest) slots.push(new Date(latest));
  const days: { key: string; label: string; date: string; slots: Date[] }[] = [];
  for (const s of slots) {
    const key = dayKey(s);
    let day = days.find((d) => d.key === key);
    if (!day) {
      day = { key, label: DOW[s.getDay()], date: ddmm(s), slots: [] };
      days.push(day);
    }
    day.slots.push(s);
  }
  return days;
}

interface Props {
  order: OrderItem;
  onChanged: () => void;
}

export const ReturnAbsenceSection: React.FC<Props> = ({ order, onChanged }) => {
  const [visible, setVisible] = useState(false);
  const [opening, setOpening] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [slotWindow, setSlotWindow] = useState<ReturnSchedule | null>(null);
  const [dayIdx, setDayIdx] = useState(0);
  const [picked, setPicked] = useState<Date | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const days = useMemo(
    () => (slotWindow?.redeliveryEarliest && slotWindow?.redeliveryLatest ? buildSlots(slotWindow.redeliveryEarliest, slotWindow.redeliveryLatest) : []),
    [slotWindow],
  );

  const rs = order.returnSchedule;
  if (!rs || !RETURNING.includes(order.status) || order.abandonment) return null;
  const absentCount = rs.absentCount ?? 0;
  if (absentCount === 0) return null;

  const providerPhone = order.provider?.phone;
  const callProvider = providerPhone ? (
    <TouchableOpacity
      style={styles.outlineBtn}
      onPress={() => Linking.openURL(`tel:${providerPhone}`)}
      activeOpacity={0.85}
    >
      <Ionicons name="call-outline" size={16} color="#6027D2" />
      <Text style={styles.outlineBtnText}>Gọi nhà vườn</Text>
    </TouchableOpacity>
  ) : null;

  // ----- Chờ quản trị viên: vắng 2 lần, hoặc quá 48 giờ không chọn giờ -----
  if (rs.awaitingAdmin || absentCount >= 2) {
    return (
      <View style={[styles.card, { borderColor: '#FECDCA' }]}>
        <View style={styles.titleRow}>
          <Text style={styles.cardTitle}>Đơn đang chờ quản trị viên xử lý</Text>
          <Text style={[styles.pill, styles.pillRed]}>Đã vắng {absentCount} lần</Text>
        </View>
        <Text style={styles.note}>
          Nhà vườn chưa giao được cây cho bạn. Quản trị viên sẽ liên hệ trước khi quyết định. Nếu bạn vẫn muốn nhận
          cây, hãy liên hệ nhà vườn ngay.
        </Text>
        {callProvider}
      </View>
    );
  }

  // ----- Đã chọn giờ giao lại -----
  if (rs.redeliveryAt) {
    const dueAt = rs.returnDueAt;
    const providerLate = order.status === 'IN_CARE' && !!dueAt && now > new Date(dueAt).getTime();
    return (
      <View style={[styles.card, { borderColor: providerLate ? '#FECDCA' : '#DDD6FE' }]}>
        <View style={styles.titleRow}>
          <Text style={styles.cardTitle}>{providerLate ? 'Nhà vườn đang trễ hẹn giao lại' : 'Nhà vườn giao lại cây'}</Text>
          <Text style={[styles.pill, styles.pillAmber]}>Đã vắng 1 lần</Text>
        </View>
        <Text style={styles.bigTime}>{formatDateTime(rs.redeliveryAt)}</Text>
        <Text style={styles.note}>
          {providerLate
            ? 'Đã quá giờ hẹn mà nhà vườn chưa giao. Hệ thống đã ghi nhận; bạn có thể gọi nhà vườn để hỏi.'
            : 'Hãy có mặt ở địa chỉ nhận cây. Nếu bạn lại vắng, đơn chuyển quản trị viên xử lý và có thể bị chốt là bạn không nhận lại cây.'}
        </Text>
        {providerLate && callProvider}
      </View>
    );
  }

  const chooseBy = rs.rescheduleDeadline ? new Date(new Date(rs.rescheduleDeadline).getTime() - MIN_LEAD_MS).toISOString() : null;

  // ----- Vắng 1 lần, hết lúc chọn được (3 giờ cuối) mà bộ quét chưa chuyển Admin -----
  if (!rs.canReschedule) {
    return (
      <View style={[styles.card, { borderColor: '#FECDCA' }]}>
        <Text style={styles.cardTitle}>Đã quá hạn chọn giờ giao lại</Text>
        <Text style={styles.note}>
          Nhà vườn không gặp được bạn lúc {formatDateTime(rs.absentReportedAt)}. Đơn sắp chuyển quản trị viên xử lý.
        </Text>
        {callProvider}
      </View>
    );
  }

  const open = async () => {
    setOpening(true);
    try {
      // Khoảng giờ tính theo lúc xem (earliest = bây giờ + 3 giờ) → lấy mới trước khi chọn.
      const fresh = await orderService.getOrderDetail(order.id);
      const frs = fresh.returnSchedule;
      if (!frs?.canReschedule || !frs.redeliveryEarliest || !frs.redeliveryLatest) {
        Alert.alert('Không chọn được giờ', 'Đơn vừa thay đổi trạng thái. Màn hình sẽ tải lại.');
        onChanged();
        return;
      }
      setSlotWindow(frs);
      setDayIdx(0);
      setPicked(null);
      setVisible(true);
    } catch (err: any) {
      Alert.alert('Lỗi', err?.response?.data?.message || 'Không tải được khung giờ. Vui lòng thử lại.');
    } finally {
      setOpening(false);
    }
  };

  const submit = async () => {
    if (!picked) return;
    // Chờ lâu trên bảng chọn → giờ có thể đã sát quá 3 giờ (BE chỉ châm chước 5 phút).
    if (picked.getTime() < Date.now() + MIN_LEAD_MS - 5 * 60_000) {
      Alert.alert('Giờ này đã quá sát', 'Giờ giao lại phải cách hiện tại ít nhất 3 giờ. Vui lòng chọn giờ muộn hơn.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await orderService.rescheduleReturn(order.id, picked.toISOString());
      setVisible(false);
      Alert.alert('Đã chọn giờ giao lại', `Nhà vườn sẽ giao lại cây lúc ${formatDateTime(res.redeliveryAt)}.`);
      onChanged();
    } catch (err: any) {
      const code = err?.response?.data?.rawCode;
      const m = err?.response?.data?.message || 'Không lưu được giờ giao lại. Vui lòng thử lại.';
      Alert.alert('Lỗi', Array.isArray(m) ? m.join('\n') : m);
      if (STALE_CODES.includes(code)) {
        setVisible(false);
        onChanged();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const day = days[dayIdx];

  return (
    <View style={styles.alertCard} accessibilityRole="alert">
      <View style={styles.headRow}>
        <View style={styles.alertIcon}>
          <Ionicons name="warning-outline" size={18} color="#B45309" />
        </View>
        <View style={[styles.titleRow, { flex: 1, minHeight: 36 }]}>
          <Text style={[styles.alertTitle, { flexShrink: 1 }]}>Nhà vườn không gặp được bạn</Text>
          <Text style={[styles.pill, styles.pillAmber]}>Vắng 1/2</Text>
        </View>
      </View>
      <View style={styles.facts}>
        <View style={styles.factRow}>
          <Text style={styles.factLabel}>Vườn tới trả cây</Text>
          <Text style={styles.factValue}>{formatDateTime(rs.absentReportedAt)}</Text>
        </View>
        {chooseBy && (
          <View style={[styles.factRow, styles.factDivider]}>
            <Text style={styles.factLabel}>Hạn bấm chọn giờ</Text>
            <Text style={[styles.factValue, { color: '#B45309' }]}>{formatDateTime(chooseBy)}</Text>
          </View>
        )}
      </View>
      <View style={styles.warnRow}>
        <Ionicons name="time-outline" size={16} color="#78350F" style={{ marginTop: 1 }} />
        <Text style={[styles.alertText, { flex: 1 }]}>
          Quá hạn mà chưa chọn: đơn chuyển quản trị viên và có thể bị chốt là bạn không nhận lại cây.
        </Text>
      </View>
      <TouchableOpacity style={styles.amberBtn} onPress={open} disabled={opening} activeOpacity={0.85}>
        {opening ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.amberBtnText}>Chọn giờ giao lại</Text>}
      </TouchableOpacity>
      <Text style={styles.hintText}>Chỉ chọn được 1 lần · Lý do vắng xem ở mục Thông báo</Text>

      <Modal visible={visible} transparent animationType="slide" onRequestClose={() => !submitting && setVisible(false)}>
        <View style={styles.overlay}>
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Chọn giờ giao lại</Text>
              <TouchableOpacity onPress={() => setVisible(false)} disabled={submitting}>
                <Ionicons name="close-circle" size={24} color="#A0AEC0" />
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ gap: 14 }}>
              {slotWindow?.redeliveryEarliest && slotWindow?.redeliveryLatest && (
                <Text style={styles.note}>
                  Giờ vườn giao lại: từ {formatDateTime(slotWindow.redeliveryEarliest)} đến {formatDateTime(slotWindow.redeliveryLatest)}.
                  {chooseBy ? ` Bấm "Xác nhận giờ" trước ${formatDateTime(chooseBy)}.` : ''}
                </Text>
              )}
              <View style={{ gap: 8 }}>
                <Text style={styles.label}>Ngày</Text>
                <View style={styles.wrapRow}>
                  {days.map((d, i) => (
                    <TouchableOpacity
                      key={d.key}
                      style={[styles.dayChip, i === dayIdx && styles.chipOn]}
                      onPress={() => {
                        setDayIdx(i);
                        setPicked(null);
                      }}
                      accessibilityState={{ selected: i === dayIdx }}
                    >
                      <Text style={[styles.dayDow, i === dayIdx && styles.chipTextOn]}>{d.label}</Text>
                      <Text style={[styles.dayDate, i === dayIdx && styles.chipTextOn]}>{d.date}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              <View style={{ gap: 8 }}>
                <Text style={styles.label}>Giờ</Text>
                <View style={styles.wrapRow}>
                  {(day?.slots ?? []).map((s) => {
                    const on = picked?.getTime() === s.getTime();
                    return (
                      <TouchableOpacity
                        key={s.getTime()}
                        style={[styles.slotChip, on && styles.chipOn]}
                        onPress={() => setPicked(s)}
                        accessibilityState={{ selected: on }}
                      >
                        <Text style={[styles.slotText, on && styles.chipTextOn]}>{hhmm(s)}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
              {picked && (
                <View style={styles.pickedBox}>
                  <Text style={styles.note}>
                    Nhà vườn sẽ giao lại lúc{' '}
                    <Text style={{ fontWeight: '700', color: '#4E1BA8' }}>
                      {hhmm(picked)} {DOW[picked.getDay()]} {ddmm(picked)}
                    </Text>
                    . Nếu bạn lại vắng, đơn chuyển quản trị viên xử lý.
                  </Text>
                </View>
              )}
            </ScrollView>
            <View style={styles.footer}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setVisible(false)} disabled={submitting}>
                <Text style={styles.cancelBtnText}>Huỷ</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmBtn, (!picked || submitting) && { opacity: 0.5 }]}
                onPress={submit}
                disabled={!picked || submitting}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.confirmBtnText}>Xác nhận giờ</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    gap: 10,
  },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: 15, fontWeight: '800', color: '#1A202C', flexShrink: 1 },
  pill: { fontSize: 11, fontWeight: '700', borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, overflow: 'hidden' },
  pillRed: { color: '#B42318', backgroundColor: '#FEE4E2' },
  pillAmber: { color: '#93370D', backgroundColor: '#FEF0C7' },
  bigTime: { fontSize: 22, fontWeight: '800', color: '#4E1BA8' },
  note: { fontSize: 12.5, color: '#4A5568', lineHeight: 18 },
  outlineBtn: {
    flexDirection: 'row',
    gap: 6,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  outlineBtnText: { color: '#6027D2', fontWeight: '700', fontSize: 14 },
  alertCard: {
    backgroundColor: '#FFFBEB',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1.5,
    borderColor: '#F59E0B',
    gap: 12,
  },
  headRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  alertIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  alertTitle: { fontSize: 15, fontWeight: '800', color: '#78350F' },
  alertText: { fontSize: 12.5, color: '#78350F', lineHeight: 18 },
  facts: { backgroundColor: '#FFFFFF', borderRadius: 12, borderWidth: 1, borderColor: '#FEF3C7' },
  factRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  factDivider: { borderTopWidth: 1, borderTopColor: '#FEF3C7' },
  factLabel: { fontSize: 12.5, color: '#718096', flexShrink: 1 },
  factValue: { fontSize: 13, fontWeight: '700', color: '#1A202C' },
  warnRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  hintText: { fontSize: 12, color: '#92400E', textAlign: 'center' },
  amberBtn: { minHeight: 48, borderRadius: 12, backgroundColor: '#B45309', alignItems: 'center', justifyContent: 'center' },
  amberBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    maxHeight: '90%',
  },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: '#1A202C' },
  label: { fontSize: 13, fontWeight: '700', color: '#1A202C' },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dayChip: {
    minWidth: 96,
    minHeight: 56,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4E0F0',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  dayDow: { fontSize: 12, color: '#4A5568' },
  dayDate: { fontSize: 15, fontWeight: '700', color: '#1A202C' },
  slotChip: {
    width: 74,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E4E0F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotText: { fontSize: 13, fontWeight: '600', color: '#1A202C' },
  chipOn: { borderWidth: 2, borderColor: '#6027D2', backgroundColor: '#F5F3FF' },
  chipTextOn: { color: '#4E1BA8' },
  pickedBox: { backgroundColor: '#FAF8FF', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#ECE7FA' },
  footer: { flexDirection: 'row', gap: 10, marginTop: 12 },
  cancelBtn: { flex: 1, paddingVertical: 12, borderRadius: 10, backgroundColor: '#EDF2F7', alignItems: 'center' },
  cancelBtnText: { fontWeight: '700', color: '#4A5568' },
  confirmBtn: { flex: 1.4, paddingVertical: 12, borderRadius: 10, backgroundColor: '#6027D2', alignItems: 'center' },
  confirmBtnText: { fontWeight: '700', color: '#FFFFFF' },
});
