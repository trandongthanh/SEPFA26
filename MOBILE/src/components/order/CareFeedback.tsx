import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { CareReportItem } from '../../services/careReportService';
import { getApiErrorMessage } from '../../config/api';
import {
  careFeedbackService,
  FEEDBACK_MAX_PER_ORDER,
  FEEDBACK_WINDOW_MS,
  type CareFeedback,
  type FeedbackOutcome,
  type FeedbackPart,
} from '../../services/careFeedbackService';
import { formatDateTime } from './orderMoney';

/**
 * Phản ánh báo cáo kỳ (BE 76b5603) — nằm cuối thẻ báo cáo trong tab Báo cáo của đơn.
 * Nút "Phản ánh báo cáo này" chỉ hiện ở báo cáo mới nhất, còn trong 48 giờ, đơn đang chăm, chưa có phản ánh chờ
 * vườn trả lời và chưa đủ 3 phản ánh — đúng các điều kiện BE kiểm. Đã phản ánh → hiện kết quả từng cây + vườn trả lời.
 */

export const FEEDBACK_PART_LABEL: Record<FeedbackPart, string> = { LEAF: 'Lá', STEM: 'Thân', ROOT: 'Rễ' };
const PARTS: FeedbackPart[] = ['LEAF', 'STEM', 'ROOT'];
const EV: Record<string, string> = { OVERVIEW: 'Toàn cảnh', LEAF: 'Lá', STEM: 'Thân', ROOT: 'Rễ', SUBSTRATE: 'Giá thể' };
const OUTCOME: Record<FeedbackOutcome, { label: string; fg: string; bg: string }> = {
  PENDING_REPLY: { label: 'Chờ vườn trả lời', fg: '#B54708', bg: '#FFFAEB' },
  NO_DEDUCTION: { label: 'Không trừ', fg: '#475467', bg: '#F2F4F7' },
  FAULT: { label: 'Lỗi vườn', fg: '#B42318', bg: '#FEF3F2' },
  PENDING_ADMIN: { label: 'Chờ Admin phán', fg: '#B54708', bg: '#FFFAEB' },
  NOT_FAULT: { label: 'Không lỗi', fg: '#067647', bg: '#ECFDF3' },
};

export const hoursLeftText = (untilMs: number) => `còn ${Math.max(0, Math.ceil((untilMs - Date.now()) / 3600_000))} giờ`;

/** Phản ánh của đơn — gọi 1 lần ở màn chi tiết đơn, truyền xuống các thẻ báo cáo. */
export function useCareFeedbacks(orderId: string | undefined, refreshKey?: unknown) {
  const [list, setList] = useState<CareFeedback[]>([]);
  const reload = useCallback(() => {
    if (!orderId) return;
    careFeedbackService
      .listForOrder(orderId)
      .then(setList)
      .catch(() => setList([]));
  }, [orderId]);
  useEffect(reload, [reload, refreshKey]);
  return { list, reload };
}

/** Ảnh vườn trả lời xếp theo cây — đọc tên cây ở đầu chú thích "Tên cây · Bộ phận" (quy ước FE, BE chưa có plantId). */
function groupPhotos(fb: CareFeedback) {
  const used = new Set<string>();
  const groups = fb.plants.map((r) => {
    const name = r.plantName ?? '';
    const list = name ? fb.photos.filter((p) => p.caption?.startsWith(`${name} ·`)) : [];
    list.forEach((p) => used.add(p.id));
    return { key: r.plantId, name, list };
  });
  return [...groups, { key: '__rest', name: 'Ảnh khác', list: fb.photos.filter((p) => !used.has(p.id)) }].filter(
    (g) => g.list.length > 0,
  );
}

const FeedbackResult: React.FC<{ fb: CareFeedback; onPhoto: (u: string) => void }> = ({ fb, onPhoto }) => (
  <View style={s.result}>
    <View style={s.resultHead}>
      <Ionicons name="chatbox-ellipses-outline" size={16} color="#6027D2" />
      <Text style={s.resultTitle} numberOfLines={1}>
        Bạn đã phản ánh kỳ {fb.periodIndex}
      </Text>
      {fb.awaitingReply && (
        <Text style={s.resultDue} numberOfLines={1}>
          Vườn trả lời {hoursLeftText(new Date(fb.replyDueAt).getTime())}
        </Text>
      )}
    </View>
    {fb.plants.map((r) => {
      const o = OUTCOME[r.outcome];
      return (
        <View key={r.plantId} style={s.resultRow}>
          <Text style={s.resultPlant} numberOfLines={1}>
            {r.plantName ?? 'Cây'} · {r.parts.map((p) => FEEDBACK_PART_LABEL[p]).join(', ')}
          </Text>
          <View style={[s.pill, { backgroundColor: o.bg }]}>
            <Text style={[s.pillText, { color: o.fg }]} numberOfLines={1}>
              {o.label}
            </Text>
          </View>
        </View>
      );
    })}
    {fb.plants.some((r) => r.outcome === 'NO_DEDUCTION') && (
      <Text style={s.hint}>Không trừ: bộ phận này đã ghi lúc vườn nhận cây.</Text>
    )}
    {fb.silent && <Text style={s.hint}>Vườn không trả lời đúng hạn nên tính là lỗi vườn.</Text>}
    {fb.repliedAt && (
      <View style={s.reply}>
        <Text style={s.replyLabel}>Vườn trả lời · {formatDateTime(fb.repliedAt)}</Text>
        {!!fb.replyNote && <Text style={s.replyText}>{fb.replyNote}</Text>}
        {groupPhotos(fb).map((g) => (
          <View key={g.key} style={{ gap: 4 }}>
            <Text style={s.photoGroup} numberOfLines={1}>
              {g.name}
            </Text>
            <View style={s.photoRow}>
              {g.list.map((p) => (
                <TouchableOpacity key={p.id} onPress={() => onPhoto(p.photoUrl)} style={{ alignItems: 'center', gap: 2 }}>
                  <Image source={{ uri: p.photoUrl }} style={s.thumb} />
                  <Text style={s.photoPart}>{EV[p.evidenceType] ?? p.evidenceType}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ))}
      </View>
    )}
    {Array.from(new Set(fb.plants.map((r) => r.adminNote).filter((n): n is string => !!n))).map((n) => (
      <Text key={n} style={s.hint}>
        Admin: {n}
      </Text>
    ))}
  </View>
);

const FeedbackSheet: React.FC<{ visible: boolean; report: CareReportItem; onClose: () => void; onSent: () => void }> = ({
  visible,
  report,
  onClose,
  onSent,
}) => {
  const [sel, setSel] = useState<Record<string, FeedbackPart[]>>({});
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (visible) {
      setSel({});
      setNote('');
    }
  }, [visible]);

  const toggle = (plantId: string, p: FeedbackPart) =>
    setSel((prev) => {
      const cur = prev[plantId] ?? [];
      return { ...prev, [plantId]: cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p] };
    });
  const chosen = Object.entries(sel).filter(([, v]) => v.length > 0);

  const send = async () => {
    setSending(true);
    try {
      await careFeedbackService.create(report.id, {
        plants: chosen.map(([plantId, parts]) => ({ plantId, parts })),
        note: note.trim() || undefined,
      });
      Alert.alert('Đã gửi phản ánh', 'Vườn có 48 giờ để trả lời. Bạn sẽ thấy kết quả ngay dưới báo cáo này.');
      onSent();
    } catch (err) {
      Alert.alert('Lỗi', getApiErrorMessage(err) || 'Không gửi được phản ánh. Vui lòng thử lại.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={() => !sending && onClose()}>
      <View style={s.overlay}>
        <View style={s.sheet}>
          <View style={s.sheetHeader}>
            <Text style={s.sheetTitle}>Phản ánh báo cáo kỳ {report.periodIndex}</Text>
            <TouchableOpacity onPress={onClose} disabled={sending}>
              <Ionicons name="close-circle" size={24} color="#A0AEC0" />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ gap: 12 }}>
            <Text style={s.groupLabel}>Cây nào, bộ phận nào xấu đi?</Text>
            {report.plants.map((e) => (
              <View key={e.plant.id} style={s.plantBox}>
                <Text style={s.plantName} numberOfLines={1}>
                  {e.plant.name ?? 'Cây'}
                  {e.plant.tagCode ? <Text style={s.tag}>  {e.plant.tagCode}</Text> : null}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {PARTS.map((p) => {
                    const on = (sel[e.plant.id] ?? []).includes(p);
                    return (
                      <TouchableOpacity
                        key={p}
                        style={[s.chip, on && s.chipOn]}
                        onPress={() => toggle(e.plant.id, p)}
                        accessibilityState={{ selected: on }}
                      >
                        {on && <Ionicons name="checkmark" size={14} color="#4E1BA8" />}
                        <Text style={[s.chipText, on && s.chipTextOn]}>{FEEDBACK_PART_LABEL[p]}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            ))}
            <Text style={s.groupLabel}>Ghi chú cho vườn</Text>
            <TextInput
              style={s.input}
              value={note}
              onChangeText={setNote}
              placeholder="VD: rễ thâm hơn kỳ trước"
              placeholderTextColor="#A0AEC0"
              multiline
              maxLength={500}
            />
          </ScrollView>
          <View style={s.footer}>
            <TouchableOpacity style={s.cancelBtn} onPress={onClose} disabled={sending}>
              <Text style={s.cancelText}>Để sau</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.confirmBtn, (chosen.length === 0 || sending) && { opacity: 0.5 }]}
              disabled={chosen.length === 0 || sending}
              onPress={send}
            >
              {sending ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={s.confirmText} numberOfLines={1}>
                  {chosen.length > 0 ? `Gửi phản ánh · ${chosen.length} cây` : 'Gửi phản ánh'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

/** Cuối thẻ báo cáo: kết quả phản ánh của báo cáo này, hoặc nút phản ánh khi còn được phản ánh. */
export const FeedbackInReport: React.FC<{
  report: CareReportItem;
  latest: boolean;
  canFeedback: boolean;
  feedbacks: CareFeedback[];
  onSent: () => void;
  onPhoto: (u: string) => void;
}> = ({ report, latest, canFeedback, feedbacks, onSent, onPhoto }) => {
  const [open, setOpen] = useState(false);
  const fb = feedbacks.find((f) => f.careReportId === report.id);
  if (fb) return <FeedbackResult fb={fb} onPhoto={onPhoto} />;
  const until = new Date(report.submittedAt).getTime() + FEEDBACK_WINDOW_MS;
  const blocked = feedbacks.some((f) => f.awaitingReply) || feedbacks.length >= FEEDBACK_MAX_PER_ORDER;
  if (!latest || !canFeedback || until <= Date.now() || blocked) return null;
  return (
    <>
      <TouchableOpacity style={s.fbBtn} onPress={() => setOpen(true)} activeOpacity={0.85} accessibilityRole="button">
        <Ionicons name="flag-outline" size={16} color="#B42318" />
        <Text style={s.fbBtnText} numberOfLines={1}>
          Phản ánh báo cáo này
        </Text>
        <Text style={s.fbBtnDue} numberOfLines={1}>
          {hoursLeftText(until)}
        </Text>
      </TouchableOpacity>
      <FeedbackSheet
        visible={open}
        report={report}
        onClose={() => setOpen(false)}
        onSent={() => {
          setOpen(false);
          onSent();
        }}
      />
    </>
  );
};

const s = StyleSheet.create({
  fbBtn: {
    marginTop: 10,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#FECDCA',
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 6,
  },
  fbBtnText: { flex: 1, color: '#B42318', fontWeight: '700', fontSize: 14 },
  fbBtnDue: { color: '#B54708', fontSize: 12, fontWeight: '600' },
  result: { marginTop: 10, backgroundColor: '#FFFFFF', borderRadius: 12, borderWidth: 1, borderColor: '#E4DDF7', padding: 12, gap: 8 },
  resultHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  resultTitle: { flex: 1, fontSize: 13.5, fontWeight: '700', color: '#1A202C' },
  resultDue: { fontSize: 12, color: '#B54708', fontWeight: '600' },
  resultRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  resultPlant: { flex: 1, fontSize: 13, color: '#2D3748' },
  pill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  pillText: { fontSize: 11.5, fontWeight: '700' },
  hint: { fontSize: 12, color: '#718096', lineHeight: 17 },
  reply: { borderTopWidth: 1, borderTopColor: '#EDF2F7', paddingTop: 8, gap: 6 },
  replyLabel: { fontSize: 12, fontWeight: '700', color: '#4A5568' },
  replyText: { fontSize: 13, color: '#2D3748', lineHeight: 18 },
  photoGroup: { fontSize: 12, fontWeight: '600', color: '#4A5568' },
  photoRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  photoPart: { fontSize: 10, color: '#718096' },
  thumb: { width: 56, height: 56, borderRadius: 8, backgroundColor: '#EDF2F7' },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, maxHeight: '90%' },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: '#1A202C' },
  groupLabel: { fontSize: 13, fontWeight: '700', color: '#4A5568' },
  plantBox: { borderWidth: 1, borderColor: '#ECE7FA', borderRadius: 12, padding: 12, gap: 10 },
  plantName: { fontSize: 14, fontWeight: '700', color: '#1A202C' },
  tag: { fontSize: 12, color: '#6027D2', fontWeight: '600' },
  chip: {
    flex: 1,
    minHeight: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  chipOn: { borderWidth: 2, borderColor: '#6027D2', backgroundColor: '#F5F3FF' },
  chipText: { fontSize: 13.5, fontWeight: '600', color: '#4A5568' },
  chipTextOn: { color: '#4E1BA8', fontWeight: '700' },
  input: {
    minHeight: 72,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    padding: 10,
    fontSize: 14,
    color: '#1A202C',
    textAlignVertical: 'top',
  },
  footer: { flexDirection: 'row', gap: 10, marginTop: 12 },
  cancelBtn: { flex: 1, paddingVertical: 12, borderRadius: 10, backgroundColor: '#EDF2F7', alignItems: 'center' },
  cancelText: { fontWeight: '700', color: '#4A5568' },
  confirmBtn: { flex: 1.4, paddingVertical: 12, borderRadius: 10, backgroundColor: '#6027D2', alignItems: 'center' },
  confirmText: { fontWeight: '700', color: '#FFFFFF' },
});
