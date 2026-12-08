import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem } from '../../services/orderService';
import { formatDateTime, formatRemaining } from './orderMoney';

/**
 * Biên bản bàn giao cho khách — dùng chung cho NHẬN cây (order.handover) và TRẢ cây (order.returnHandover).
 * Dữ liệu lấy sẵn từ GET /orders/:id (orders.service getOrderDetail): quyết định từng cây (plants[].handoverDecision),
 * lần thẩm định mới nhất của vườn mỗi cây (assessments: ghi chú, ảnh, giờ), hạn trả lời / giờ xác nhận.
 * Đang chờ khách trả lời thì nút Không giao cây / Xác nhận nằm ghim cuối biên bản (gọi lại đúng hàm của màn chi tiết).
 */
type Kind = 'IN' | 'OUT';

interface Props {
  visible: boolean;
  kind: Kind;
  order: OrderItem;
  onClose: () => void;
  /** Chờ khách trả lời: IN = xác nhận bàn giao, OUT = xác nhận đã nhận lại cây. */
  onConfirm?: () => void;
  /** Chỉ biên bản nhận cây: khách không giao cây (mở hộp "Không giao cây" của màn chi tiết). */
  onDecline?: () => void;
  confirming?: boolean;
}

const MAX_SCALE = 1.3;
const BRAND = '#6027D2';

const TONES = {
  warn: { fg: '#A35A00', bg: '#FFF4E0' },
  info: { fg: '#1D5FB8', bg: '#E8F1FC' },
  ok: { fg: '#15803D', bg: '#E8F6EE' },
  brand: { fg: BRAND, bg: '#F1EBFD' },
  bad: { fg: '#B42318', bg: '#FEE4E2' },
  grey: { fg: '#4A5568', bg: '#EDF2F7' },
};
type Tone = keyof typeof TONES;

const DECISION: Record<string, { label: string; tone: Tone }> = {
  ACCEPT: { label: 'Nhận', tone: 'ok' },
  ADJUST: { label: 'Nhận', tone: 'ok' },
  ACCEPT_HIGH_RISK: { label: 'Nhận, rủi ro cao', tone: 'warn' },
  REJECT: { label: 'Từ chối', tone: 'bad' },
};

export const HandoverRecordSheet: React.FC<Props> = ({
  visible,
  kind,
  order,
  onClose,
  onConfirm,
  onDecline,
  confirming,
}) => {
  const [preview, setPreview] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { width } = useWindowDimensions();
  const narrow = width < 360;
  const isTablet = width >= 600;
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [visible]);

  const record = kind === 'IN' ? order.handover : order.returnHandover;
  const assessments = (record?.assessments ?? []) as Array<{
    plantId: string;
    note?: string | null;
    assessedAt?: string;
    checklist?: Record<string, any>;
    photos?: Array<{ photoUrl: string; caption?: string | null }>;
  }>;
  // Biên bản trả cây: chỉ cây vườn đã nhận chăm — cây bị từ chối lúc nhận vẫn ở nhà khách, không có gì để trả.
  const plants = (order.plants ?? []).filter((p) => kind === 'IN' || p.handoverDecision !== 'REJECT');
  const lastAssessedAt = assessments
    .map((a) => a.assessedAt)
    .filter(Boolean)
    .sort()
    .pop();
  const dueAt = record?.customerConfirmDueAt ? new Date(record.customerConfirmDueAt).getTime() : null;

  // Đang chờ khách trả lời biên bản này?
  const awaiting =
    !order.isOverdue &&
    (kind === 'IN'
      ? order.status === 'HANDOVER_AWAITING_CONFIRM' && record?.status === 'AWAITING_CUSTOMER'
      : order.status === 'RETURN_AWAITING_CONFIRM');

  // Chip trạng thái biên bản (ngắn, 1 dòng).
  let chip: { text: string; tone: Tone };
  if (kind === 'IN') {
    chip =
      record?.status === 'AWAITING_CUSTOMER'
        ? { text: 'Chờ bạn trả lời', tone: 'warn' }
        : record?.status === 'AWAITING_DEPOSIT'
          ? { text: 'Chờ vườn nộp tiền bảo đảm', tone: 'info' }
          : record?.status === 'CONFIRMED'
            ? { text: 'Đã hoàn tất bàn giao', tone: 'ok' }
            : record?.status === 'CANCELLED'
              ? { text: 'Biên bản đã huỷ', tone: 'grey' }
              : { text: 'Vườn đang thẩm định', tone: 'brand' };
  } else {
    chip = order.returnHandover?.confirmedAt
      ? { text: 'Bạn đã nhận lại cây', tone: 'ok' }
      : order.status === 'RETURN_AWAITING_CONFIRM'
        ? { text: 'Chờ bạn xác nhận', tone: 'warn' }
        : { text: 'Vườn đang kiểm tra cây', tone: 'brand' };
  }

  const decided = plants.filter((p) => p.handoverDecision);
  const kept = decided.filter((p) => p.handoverDecision !== 'REJECT').length;
  const title =
    kind === 'IN'
      ? decided.length > 0
        ? `Vườn nhận ${kept}/${plants.length} cây`
        : 'Biên bản nhận cây'
      : `Trả lại ${plants.length} cây`;

  const ct = TONES[chip.tone];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.safe}>
        <View style={styles.bar}>
          <TouchableOpacity
            onPress={onClose}
            style={styles.back}
            accessibilityLabel="Đóng biên bản"
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="arrow-back" size={22} color="#1A202C" />
          </TouchableOpacity>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.barTitle} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
              {kind === 'IN' ? 'Biên bản nhận cây' : 'Biên bản trả cây'}
            </Text>
            <Text style={styles.barCode} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
              #{order.orderCode}
            </Text>
          </View>
        </View>

        <ScrollView contentContainerStyle={[styles.body, isTablet && styles.bodyTablet]}>
          {/* Tóm tắt: trả lời ngay câu khách cần — vườn nhận mấy cây, còn bao lâu để trả lời. */}
          <View style={styles.card}>
            <View style={styles.top}>
              <View style={[styles.chip, { backgroundColor: ct.bg }]}>
                <View style={[styles.dot, { backgroundColor: ct.fg }]} />
                <Text style={[styles.chipText, { color: ct.fg }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                  {chip.text}
                </Text>
              </View>
              {awaiting && dueAt ? (
                <View style={styles.due}>
                  <Ionicons name="time-outline" size={13} color={TONES.warn.fg} />
                  <Text style={styles.dueText} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                    Còn {formatRemaining(dueAt - now)}
                  </Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.title, narrow && { fontSize: 17 }]} maxFontSizeMultiplier={MAX_SCALE}>
              {title}
            </Text>
            <View style={{ gap: 4, marginTop: 4 }}>
              <Row label="Vườn thẩm định lúc" value={formatDateTime(lastAssessedAt, true) || '—'} />
              {awaiting && dueAt ? (
                <Row
                  label={kind === 'IN' ? 'Hạn trả lời' : 'Hạn xác nhận'}
                  value={formatDateTime(record?.customerConfirmDueAt, true)}
                  strong
                />
              ) : null}
              {kind === 'OUT' && order.returnHandover?.confirmedAt ? (
                <Row label="Bạn xác nhận lúc" value={formatDateTime(order.returnHandover.confirmedAt, true)} />
              ) : null}
            </View>
          </View>

          {plants.map((plant) => {
            const a = assessments.find((x) => x.plantId === plant.id);
            const decision = kind === 'IN' && plant.handoverDecision ? DECISION[plant.handoverDecision] : null;
            const dt = decision ? TONES[decision.tone] : TONES.grey;
            const mine = plant.initialPhotos?.[0]?.photoUrl;
            const theirs = a?.photos?.[0]?.photoUrl;
            const check = a?.checklist ?? {};
            return (
              <View key={plant.id} style={styles.card}>
                <View style={styles.plantHead}>
                  <Text style={[styles.plantName, { flex: 1 }]} numberOfLines={2} maxFontSizeMultiplier={MAX_SCALE}>
                    {plant.name}
                    {plant.speciesName ? <Text style={styles.muted}> ({plant.speciesName})</Text> : null}
                  </Text>
                  {decision || !a ? (
                    <Text
                      style={[styles.plantChip, { color: dt.fg, backgroundColor: dt.bg }]}
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.2}
                    >
                      {decision ? decision.label : 'Chưa thẩm định'}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.photos}>
                  <Photo label={kind === 'IN' ? 'Lúc bạn gửi' : 'Lúc gửi'} url={mine} onPress={setPreview} />
                  <Photo label={kind === 'IN' ? 'Lúc vườn nhận' : 'Lúc vườn trả'} url={theirs} onPress={setPreview} />
                </View>

                {kind === 'OUT' && (check.leaf || check.root || check.pest !== undefined) ? (
                  <View style={{ gap: 2 }}>
                    {check.leaf ? <Text style={styles.note}>Lá: {String(check.leaf)}</Text> : null}
                    {check.root ? <Text style={styles.note}>Rễ: {String(check.root)}</Text> : null}
                    {check.pest !== undefined ? (
                      <Text style={styles.note}>Sâu bệnh: {check.pest ? 'Có' : 'Không'}</Text>
                    ) : null}
                  </View>
                ) : null}
                {a?.note ? <Text style={styles.note}>Ghi chú vườn: {a.note}</Text> : null}
                {kind === 'IN' && plant.handoverDecision === 'REJECT' ? (
                  <Text style={[styles.note, { color: TONES.bad.fg }]}>Cây này vườn không nhận, không tính tiền.</Text>
                ) : null}
              </View>
            );
          })}
        </ScrollView>

        {awaiting && onConfirm ? (
          <View style={styles.footer}>
            <View style={[styles.footerInner, isTablet && styles.bodyTablet]}>
              {kind === 'IN' && onDecline ? (
                <TouchableOpacity
                  style={styles.btnSec}
                  onPress={onDecline}
                  disabled={confirming}
                  accessibilityRole="button"
                >
                  <Text style={styles.btnSecText} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
                    Không giao cây
                  </Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity style={styles.btnPri} onPress={onConfirm} disabled={confirming} accessibilityRole="button">
                {confirming ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <Text
                    style={[styles.btnPriText, narrow && { fontSize: 14 }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                    maxFontSizeMultiplier={MAX_SCALE}
                  >
                    {kind === 'IN' ? 'Xác nhận bàn giao' : 'Xác nhận đã nhận lại cây'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        <Modal visible={!!preview} transparent animationType="fade" onRequestClose={() => setPreview(null)}>
          <TouchableOpacity style={styles.previewBg} activeOpacity={1} onPress={() => setPreview(null)}>
            {preview ? <Image source={{ uri: preview }} style={styles.previewImg} resizeMode="contain" /> : null}
            <Text style={styles.previewHint}>Chạm để đóng</Text>
          </TouchableOpacity>
        </Modal>
      </SafeAreaView>
    </Modal>
  );
};

const Row: React.FC<{ label: string; value: string; strong?: boolean }> = ({ label, value, strong }) => (
  <View style={styles.row}>
    <Text style={styles.rowLabel} maxFontSizeMultiplier={MAX_SCALE}>
      {label}
    </Text>
    <Text style={[styles.rowValue, strong && { color: BRAND }]} maxFontSizeMultiplier={MAX_SCALE}>
      {value}
    </Text>
  </View>
);

/** Ảnh 4:3, nhãn nằm đè góc dưới trái ảnh; bấm để xem lớn. */
const Photo: React.FC<{ label: string; url?: string; onPress: (u: string) => void }> = ({ label, url, onPress }) => (
  <View style={{ flex: 1, minWidth: 0 }}>
    {url ? (
      <TouchableOpacity activeOpacity={0.85} onPress={() => onPress(url)} accessibilityLabel={`Xem ảnh ${label}`}>
        <Image source={{ uri: url }} style={styles.photo} />
      </TouchableOpacity>
    ) : (
      <View style={[styles.photo, styles.photoEmpty]}>
        <Ionicons name="image-outline" size={20} color="#A0AEC0" />
      </View>
    )}
    <Text style={styles.photoLabel} numberOfLines={1} maxFontSizeMultiplier={1.15} pointerEvents="none">
      {label}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F5FA' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#ECE9F3',
  },
  back: { padding: 4 },
  barTitle: { fontSize: 17, fontWeight: '700', color: '#1A202C' },
  barCode: { fontSize: 12, color: '#6B6680', marginTop: 1, letterSpacing: 0.3 },
  body: { padding: 16, gap: 12, paddingBottom: 32 },
  bodyTablet: { width: '100%', maxWidth: 640, alignSelf: 'center' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: '#ECE9F3', padding: 14, gap: 10 },
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    flexShrink: 1,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { fontSize: 12, fontWeight: '700', flexShrink: 1 },
  due: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  dueText: { fontSize: 12, color: TONES.warn.fg, fontWeight: '700', flexShrink: 1 },
  title: { fontSize: 19, fontWeight: '700', color: '#1B1530', lineHeight: 25 },
  plantName: { fontSize: 15, fontWeight: '700', color: '#1B1530', lineHeight: 21 },
  muted: { fontWeight: '400', color: '#6B6680' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  rowLabel: { fontSize: 13, color: '#6B6680' },
  rowValue: { fontSize: 13, fontWeight: '600', color: '#1B1530', flexShrink: 1, textAlign: 'right' },
  plantHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  plantChip: {
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: 'hidden',
    flexShrink: 0,
  },
  photos: { flexDirection: 'row', gap: 8 },
  photo: { width: '100%', aspectRatio: 4 / 3, borderRadius: 12, backgroundColor: '#EFEAFB' },
  photoEmpty: { alignItems: 'center', justifyContent: 'center' },
  photoLabel: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    maxWidth: '90%',
    fontSize: 11,
    fontWeight: '700',
    color: '#1B1530',
    backgroundColor: 'rgba(255,255,255,0.9)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  note: { fontSize: 13, color: '#4A5568', lineHeight: 19 },
  footer: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#ECE9F3',
  },
  footerInner: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  btnPri: {
    flex: 1,
    minWidth: 0,
    height: 48,
    paddingHorizontal: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: BRAND,
  },
  btnPriText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  btnSec: {
    flexShrink: 0,
    height: 48,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#F3CDBE',
    backgroundColor: '#FFFFFF',
  },
  btnSecText: { color: '#C2410C', fontWeight: '700', fontSize: 14 },
  previewBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  previewImg: { width: '100%', height: '80%' },
  previewHint: { color: '#E2E8F0', marginTop: 12, fontSize: 12 },
});
