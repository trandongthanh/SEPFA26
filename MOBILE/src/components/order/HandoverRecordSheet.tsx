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
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem } from '../../services/orderService';

/**
 * Biên bản bàn giao cho khách — dùng chung cho NHẬN cây (order.handover) và TRẢ cây (order.returnHandover).
 * Dữ liệu lấy sẵn từ GET /orders/:id (orders.service getOrderDetail): quyết định từng cây (plants[].handoverDecision),
 * lần thẩm định mới nhất của vườn mỗi cây (assessments: ghi chú, ảnh, giờ), hạn trả lời / giờ xác nhận.
 * Đang chờ khách trả lời thì nút Đồng ý / Không giao cây nằm cuối biên bản (gọi lại đúng hàm của màn chi tiết).
 */
type Kind = 'IN' | 'OUT';

interface Props {
  visible: boolean;
  kind: Kind;
  order: OrderItem;
  onClose: () => void;
  /** Chờ khách trả lời: IN = đồng ý biên bản nhận cây, OUT = xác nhận đã nhận lại cây. */
  onConfirm?: () => void;
  /** Chỉ biên bản nhận cây: khách không giao cây (mở hộp "Không giao cây" của màn chi tiết). */
  onDecline?: () => void;
  confirming?: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
};
const remaining = (ms: number) => {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m ? `${h} giờ ${m} phút` : `${h} giờ`;
  return `${m} phút`;
};

const DECISION: Record<string, { label: string; fg: string; bg: string }> = {
  ACCEPT: { label: 'Nhận', fg: '#166534', bg: '#DCFCE7' },
  ACCEPT_HIGH_RISK: { label: 'Nhận · rủi ro cao', fg: '#92400E', bg: '#FEF3C7' },
  REJECT: { label: 'Từ chối', fg: '#991B1B', bg: '#FEE2E2' },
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
  const plants = order.plants ?? [];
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

  let stateLine: string;
  if (kind === 'IN') {
    stateLine =
      record?.status === 'AWAITING_CUSTOMER'
        ? 'Chờ bạn đồng ý hoặc không giao cây'
        : record?.status === 'AWAITING_DEPOSIT'
          ? 'Bạn đã đồng ý · chờ vườn nộp tiền bảo đảm'
          : record?.status === 'CONFIRMED'
            ? 'Đã hoàn tất bàn giao'
            : record?.status === 'CANCELLED'
              ? 'Biên bản đã huỷ'
              : 'Vườn đang thẩm định, biên bản chưa chốt';
  } else {
    stateLine = order.returnHandover?.confirmedAt
      ? `Bạn đã xác nhận nhận lại cây lúc ${fmt(order.returnHandover.confirmedAt)}`
      : order.status === 'RETURN_AWAITING_CONFIRM'
        ? 'Chờ bạn xác nhận đã nhận lại cây'
        : 'Vườn đang kiểm tra cây trước khi trả';
  }

  const kept = plants.filter((p) => p.handoverDecision && p.handoverDecision !== 'REJECT').length;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.safe}>
        <View style={styles.bar}>
          <TouchableOpacity onPress={onClose} style={styles.back} accessibilityLabel="Đóng biên bản">
            <Ionicons name="arrow-back" size={22} color="#1A202C" />
          </TouchableOpacity>
          <Text style={styles.barTitle}>{kind === 'IN' ? 'Biên bản nhận cây' : 'Biên bản trả cây'}</Text>
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Đơn #{order.orderCode}</Text>
            <Row label="Trạng thái" value={stateLine} />
            <Row label="Vườn thẩm định lúc" value={fmt(lastAssessedAt)} />
            {awaiting && dueAt ? (
              <Row
                label={kind === 'IN' ? 'Hạn bạn trả lời' : 'Hạn xác nhận'}
                value={`${fmt(record?.customerConfirmDueAt)} (còn ${remaining(dueAt - now)})`}
                strong
              />
            ) : null}
            {kind === 'IN' ? <Row label="Vườn nhận" value={`${kept}/${plants.length} cây`} strong /> : null}
          </View>

          {plants.map((plant) => {
            const a = assessments.find((x) => x.plantId === plant.id);
            const decision = kind === 'IN' && plant.handoverDecision ? DECISION[plant.handoverDecision] : null;
            const mine = plant.initialPhotos?.[0]?.photoUrl;
            const theirs = a?.photos?.[0]?.photoUrl;
            const check = a?.checklist ?? {};
            return (
              <View key={plant.id} style={styles.card}>
                <View style={styles.plantHead}>
                  <Text style={[styles.cardTitle, { flex: 1 }]}>
                    {plant.name}
                    {plant.speciesName ? <Text style={styles.muted}> ({plant.speciesName})</Text> : null}
                  </Text>
                  {decision ? (
                    <Text style={[styles.chip, { color: decision.fg, backgroundColor: decision.bg }]}>
                      {decision.label}
                    </Text>
                  ) : !a ? (
                    <Text style={[styles.chip, { color: '#4A5568', backgroundColor: '#EDF2F7' }]}>Chưa thẩm định</Text>
                  ) : null}
                </View>

                <View style={styles.photos}>
                  <Photo label={kind === 'IN' ? 'Ảnh bạn chụp' : 'Ảnh lúc gửi'} url={mine} onPress={setPreview} />
                  <Photo
                    label={kind === 'IN' ? 'Ảnh vườn chụp khi nhận' : 'Ảnh vườn chụp khi trả'}
                    url={theirs}
                    onPress={setPreview}
                    vendor
                  />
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
                  <Text style={styles.note}>Cây này vườn không nhận, không tính tiền.</Text>
                ) : null}
              </View>
            );
          })}
        </ScrollView>

        {awaiting && onConfirm ? (
          <View style={styles.footer}>
            {kind === 'IN' && onDecline ? (
              <TouchableOpacity style={[styles.btn, styles.btnSec]} onPress={onDecline} disabled={confirming}>
                <Text style={styles.btnSecText}>Không giao cây</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity style={[styles.btn, styles.btnPri]} onPress={onConfirm} disabled={confirming}>
              {confirming ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Text style={styles.btnPriText}>{kind === 'IN' ? 'Đồng ý bàn giao' : 'Xác nhận đã nhận lại cây'}</Text>
              )}
            </TouchableOpacity>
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
    <Text style={styles.rowLabel}>{label}</Text>
    <Text style={[styles.rowValue, strong && { color: '#6027D2' }]}>{value}</Text>
  </View>
);

const Photo: React.FC<{ label: string; url?: string; vendor?: boolean; onPress: (u: string) => void }> = ({
  label,
  url,
  vendor,
  onPress,
}) => (
  <View style={{ flex: 1, gap: 4 }}>
    {url ? (
      <TouchableOpacity activeOpacity={0.85} onPress={() => onPress(url)}>
        <Image source={{ uri: url }} style={styles.photo} />
      </TouchableOpacity>
    ) : (
      <View style={[styles.photo, styles.photoEmpty]}>
        <Ionicons name="image-outline" size={20} color="#A0AEC0" />
      </View>
    )}
    <Text style={[styles.photoLabel, vendor && { color: '#166534' }]}>{label}</Text>
  </View>
);

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F5F6FA' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E8EAF0',
  },
  back: { padding: 4 },
  barTitle: { fontSize: 17, fontWeight: '700', color: '#1A202C' },
  body: { padding: 14, gap: 12, paddingBottom: 32 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#EDF2F7', padding: 14, gap: 10 },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#1A202C' },
  muted: { fontWeight: '400', color: '#718096' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  rowLabel: { fontSize: 13, color: '#718096' },
  rowValue: { fontSize: 13, fontWeight: '600', color: '#2D3748', flexShrink: 1, textAlign: 'right' },
  plantHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: { fontSize: 11.5, fontWeight: '700', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' },
  photos: { flexDirection: 'row', gap: 10 },
  photo: { width: '100%', aspectRatio: 4 / 3, borderRadius: 10, backgroundColor: '#EDF2F7' },
  photoEmpty: { alignItems: 'center', justifyContent: 'center' },
  photoLabel: { fontSize: 11.5, fontWeight: '600', color: '#6027D2' },
  note: { fontSize: 12.5, color: '#4A5568', lineHeight: 18 },
  footer: {
    flexDirection: 'row',
    gap: 10,
    padding: 14,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E8EAF0',
  },
  btn: { flex: 1, paddingVertical: 13, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  btnPri: { backgroundColor: '#6027D2' },
  btnPriText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  btnSec: { backgroundColor: '#FDEEE7', borderWidth: 1, borderColor: '#F3B49B' },
  btnSecText: { color: '#C2410C', fontWeight: '700', fontSize: 14 },
  previewBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  previewImg: { width: '100%', height: '80%' },
  previewHint: { color: '#E2E8F0', marginTop: 12, fontSize: 12 },
});
