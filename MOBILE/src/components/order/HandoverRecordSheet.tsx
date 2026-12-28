import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import {
  HANDOVER_OBJECTION_MAX_PHOTOS,
  HANDOVER_OBJECTION_NOTE_MAX,
  OrderItem,
} from '../../services/orderService';
import { uploadService } from '../../services/uploadService';
import { formatDateTime, formatRemaining } from './orderMoney';

/**
 * Biên bản bàn giao cho khách — dùng chung cho NHẬN cây (order.handover) và TRẢ cây (order.returnHandover).
 * Dữ liệu lấy sẵn từ GET /orders/:id (orders.service getOrderDetail): quyết định từng cây (plants[].handoverDecision),
 * lần thẩm định mới nhất của vườn mỗi cây (assessments: ghi chú, ảnh, giờ), hạn trả lời / giờ xác nhận.
 * Biên bản nhận (BE c123795): mỗi cây có phiếu chấm Lá / Thân / Rễ, ảnh cận bộ phận chấm Xấu, bộ phận rủi ro;
 * cây gắn cờ có ô "Giữ lại cây này, không giao" → gửi keepPlantIds khi xác nhận.
 * Cuối biên bản nhận: ô gập "Biên bản chưa đúng? Ghi ý kiến" → objectionNote + objectionPhotos khi xác nhận.
 * Đang chờ khách trả lời thì nút Không giao cây / Xác nhận nằm ghim cuối biên bản (gọi lại đúng hàm của màn chi tiết).
 */
type Kind = 'IN' | 'OUT';

interface Props {
  visible: boolean;
  kind: Kind;
  order: OrderItem;
  onClose: () => void;
  /** Chờ khách trả lời: IN = xác nhận bàn giao (kèm cây gắn cờ khách giữ lại), OUT = xác nhận đã nhận lại cây. */
  onConfirm?: (keepPlantIds?: string[], objection?: { note: string; photos: string[] }) => void;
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

// Phiếu chấm lúc nhận cây (cùng thang báo cáo kỳ) + tên bộ phận ghi trên cờ rủi ro.
const PARTS = [
  { key: 'LEAF', field: 'leafCondition', label: 'Lá', lower: 'lá' },
  { key: 'STEM', field: 'stemCondition', label: 'Thân', lower: 'thân' },
  { key: 'ROOT', field: 'rootCondition', label: 'Rễ', lower: 'rễ' },
] as const;
const COND: Record<string, { label: string; tone: Tone }> = {
  GOOD: { label: 'Tốt', tone: 'ok' },
  NORMAL: { label: 'Bình thường', tone: 'grey' },
  POOR: { label: 'Xấu', tone: 'bad' },
};
const PART_LABEL: Record<string, string> = { LEAF: 'Lá', STEM: 'Thân', ROOT: 'Rễ' };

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
  // Cây gắn cờ khách chọn giữ lại (gửi keepPlantIds khi xác nhận bàn giao).
  const [keep, setKeep] = useState<string[]>([]);
  const toggleKeep = (id: string) => setKeep((k) => (k.includes(id) ? k.filter((x) => x !== id) : [...k, id]));
  // Ý kiến khách khi vẫn giao cây nhưng không đồng ý chỗ vườn ghi (khoá cùng biên bản).
  const [objOpen, setObjOpen] = useState(false);
  const [objNote, setObjNote] = useState('');
  const [objPhotos, setObjPhotos] = useState<string[]>([]);
  const [objUploading, setObjUploading] = useState(false);
  const addObjPhoto = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (result.canceled || !result.assets?.[0]?.uri) return;
      setObjUploading(true);
      const url = await uploadService.uploadDocumentImage(result.assets[0].uri);
      setObjPhotos((p) => [...p, url].slice(0, HANDOVER_OBJECTION_MAX_PHOTOS));
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Không tải được ảnh. Vui lòng thử lại.';
      Alert.alert('Tải ảnh', Array.isArray(msg) ? msg.join('\n') : msg);
    } finally {
      setObjUploading(false);
    }
  };
  const [now, setNow] = useState(() => Date.now());
  const { width } = useWindowDimensions();
  const narrow = width < 360;
  const isTablet = width >= 600;
  useEffect(() => {
    if (!visible) return;
    // Mở lại biên bản: bỏ lựa chọn giữ lại cũ (đơn có thể đã đổi).
    setKeep([]);
    setObjOpen(false);
    setObjNote('');
    setObjPhotos([]);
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
    leafCondition?: string | null;
    stemCondition?: string | null;
    rootCondition?: string | null;
    riskParts?: string[] | null;
    rejectReason?: string | null;
    photos?: Array<{ photoUrl: string; caption?: string | null; evidenceType?: string | null }>;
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

  // Bộ phận ghi trên cờ: lấy ở cây (plants[].riskParts), thiếu thì ở lần thẩm định.
  const riskOf = (plantId: string): string[] =>
    plants.find((p) => p.id === plantId)?.riskParts ??
    assessments.find((x) => x.plantId === plantId)?.riskParts ??
    [];
  // Chỉ giữ lại được cây gắn cờ CÓ ghi bộ phận (đơn theo luật mới; đơn cũ BE báo KEEP_PLANTS_NOT_SUPPORTED).
  const canKeep = (plantId: string) =>
    kind === 'IN' &&
    awaiting &&
    plants.find((p) => p.id === plantId)?.handoverDecision === 'ACCEPT_HIGH_RISK' &&
    riskOf(plantId).length > 0;
  const acceptedCount = plants.filter((p) => p.handoverDecision && p.handoverDecision !== 'REJECT').length;
  const giveCount = acceptedCount - keep.length;
  // Giữ lại hết số cây vườn nhận = không giao cây (BE: ALL_PLANTS_WITHDRAWN → dùng "Không giao cây").
  const keepAll = kind === 'IN' && keep.length > 0 && giveCount === 0;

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
            // Cây gắn cờ bạn giữ lại: đang tick trên biên bản, hoặc đã xác nhận (BE ghi excludedBy CUSTOMER).
            const keptByMe = kind === 'IN' && (keep.includes(plant.id) || plant.excludedBy === 'CUSTOMER');
            const decision = keptByMe
              ? { label: 'Bạn giữ lại', tone: 'grey' as Tone }
              : kind === 'IN' && plant.handoverDecision
                ? DECISION[plant.handoverDecision]
                : null;
            const dt = decision ? TONES[decision.tone] : TONES.grey;
            const mine = plant.initialPhotos?.[0]?.photoUrl;
            // Ảnh "lúc vườn nhận" = ảnh toàn cảnh (OVERVIEW); bản ghi cũ không có loại ảnh → ảnh đầu.
            const main = a?.photos?.find((p) => p.evidenceType === 'OVERVIEW') ?? a?.photos?.[0];
            const theirs = main?.photoUrl;
            const closeUps =
              kind === 'IN'
                ? (a?.photos ?? []).filter((p) => p.evidenceType && p.evidenceType !== 'OVERVIEW')
                : [];
            // Biên bản trả: vườn có thể chụp nhiều ảnh mỗi cây → ảnh đầu so sánh cạnh "Lúc gửi", các ảnh còn lại xếp dưới.
            const moreOut = kind === 'OUT' ? (a?.photos ?? []).filter((p) => p !== main) : [];
            const scores =
              kind === 'IN' && a
                ? PARTS.map((part) => ({ part, cond: COND[a[part.field] ?? ''] })).filter((s) => !!s.cond)
                : [];
            const risk = kind === 'IN' && plant.handoverDecision === 'ACCEPT_HIGH_RISK' ? riskOf(plant.id) : [];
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
                {moreOut.length > 0 ? (
                  <View style={styles.closeUps}>
                    {moreOut.map((p, i) => (
                      <View key={`${p.photoUrl}-${i}`} style={styles.closeUp}>
                        <Photo label={`Ảnh ${i + 2}`} url={p.photoUrl} onPress={setPreview} />
                      </View>
                    ))}
                  </View>
                ) : null}

                {kind === 'OUT' && (check.leaf || check.root || check.pest !== undefined) ? (
                  <View style={{ gap: 2 }}>
                    {check.leaf ? <Text style={styles.note}>Lá: {String(check.leaf)}</Text> : null}
                    {check.root ? <Text style={styles.note}>Rễ: {String(check.root)}</Text> : null}
                    {check.pest !== undefined ? (
                      <Text style={styles.note}>Sâu bệnh: {check.pest ? 'Có' : 'Không'}</Text>
                    ) : null}
                  </View>
                ) : null}
                {scores.length > 0 ? (
                  <View style={styles.scores}>
                    {scores.map(({ part, cond }) => (
                      <View key={part.key} style={[styles.score, { backgroundColor: TONES[cond.tone].bg }]}>
                        <Text
                          style={[styles.scoreText, { color: TONES[cond.tone].fg }]}
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.2}
                        >
                          {part.label}: {cond.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {closeUps.length > 0 ? (
                  <View style={styles.closeUps}>
                    {closeUps.map((p, i) => (
                      <View key={`${p.photoUrl}-${i}`} style={styles.closeUp}>
                        <Photo
                          label={`Cận ${PARTS.find((x) => x.key === p.evidenceType)?.lower ?? ''}`}
                          url={p.photoUrl}
                          onPress={setPreview}
                        />
                      </View>
                    ))}
                  </View>
                ) : null}
                {risk.length > 0 && !keptByMe ? (
                  <Text style={[styles.note, styles.riskText]} maxFontSizeMultiplier={MAX_SCALE}>
                    Rủi ro: {risk.map((r) => PART_LABEL[r] ?? r).join(', ')}
                  </Text>
                ) : null}
                {a?.note ? <Text style={styles.note}>Ghi chú vườn: {a.note}</Text> : null}
                {canKeep(plant.id) ? (
                  <TouchableOpacity
                    style={styles.keepRow}
                    onPress={() => toggleKeep(plant.id)}
                    activeOpacity={0.8}
                    disabled={confirming}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: keep.includes(plant.id) }}
                  >
                    <Ionicons
                      name={keep.includes(plant.id) ? 'checkbox' : 'square-outline'}
                      size={20}
                      color={keep.includes(plant.id) ? BRAND : '#8A8499'}
                    />
                    <Text style={styles.keepText} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
                      Giữ lại cây này, không giao
                    </Text>
                  </TouchableOpacity>
                ) : null}
                {keptByMe ? (
                  <Text style={styles.note} maxFontSizeMultiplier={MAX_SCALE}>
                    Cây này bạn giữ lại, không tính tiền.
                  </Text>
                ) : kind === 'IN' && plant.handoverDecision === 'REJECT' ? (
                  <Text style={[styles.note, { color: TONES.bad.fg }]}>
                    Vườn không nhận cây này
                    {a?.rejectReason
                      ? `: ${({ POOR_CONDITION: 'cây yếu', WRONG_PLANT: 'không đúng cây bạn đăng', CANNOT_CARE: 'vườn không chăm được' } as Record<string, string>)[a.rejectReason] ?? a.rejectReason}`
                      : ''}
                    . Không tính tiền.
                  </Text>
                ) : null}
              </View>
            );
          })}
          {kind === 'IN' && awaiting && onConfirm ? (
            <View style={styles.card}>
              <TouchableOpacity
                style={styles.objHead}
                onPress={() => setObjOpen((o) => !o)}
                accessibilityRole="button"
                accessibilityState={{ expanded: objOpen }}
              >
                <Ionicons name="chatbubble-ellipses-outline" size={18} color={BRAND} />
                <Text style={styles.objHeadText} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
                  Biên bản chưa đúng? Ghi ý kiến
                </Text>
                <Ionicons name={objOpen ? 'chevron-up' : 'chevron-down'} size={18} color="#8A8499" />
              </TouchableOpacity>
              {objOpen ? (
                <View style={{ gap: 8 }}>
                  <TextInput
                    style={styles.objInput}
                    value={objNote}
                    onChangeText={setObjNote}
                    multiline
                    maxLength={HANDOVER_OBJECTION_NOTE_MAX}
                    editable={!confirming}
                    placeholder="Ví dụ: lá cây tím 2 lúc giao còn xanh"
                    placeholderTextColor="#A09AB5"
                    maxFontSizeMultiplier={MAX_SCALE}
                  />
                  <View style={styles.objPhotos}>
                    {objPhotos.map((u, i) => (
                      <View key={`${u}-${i}`} style={styles.objThumb}>
                        <TouchableOpacity activeOpacity={0.85} onPress={() => setPreview(u)} accessibilityLabel="Xem ảnh">
                          <Image source={{ uri: u }} style={styles.objThumbImg} />
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.objX}
                          onPress={() => setObjPhotos((p) => p.filter((_, j) => j !== i))}
                          disabled={confirming}
                          accessibilityLabel="Bỏ ảnh"
                          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        >
                          <Ionicons name="close" size={12} color="#FFFFFF" />
                        </TouchableOpacity>
                      </View>
                    ))}
                    {objPhotos.length < HANDOVER_OBJECTION_MAX_PHOTOS ? (
                      <TouchableOpacity
                        style={[styles.objThumb, styles.objAdd]}
                        onPress={addObjPhoto}
                        disabled={objUploading || confirming}
                        accessibilityLabel="Thêm ảnh"
                      >
                        {objUploading ? (
                          <ActivityIndicator color={BRAND} size="small" />
                        ) : (
                          <>
                            <Ionicons name="camera-outline" size={20} color={BRAND} />
                            <Text style={styles.objAddText} numberOfLines={1} maxFontSizeMultiplier={1.1}>
                              Thêm ảnh
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <Text style={styles.objHint} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
                    Dùng làm bằng chứng nếu tranh chấp khi trả cây.
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </ScrollView>

        {awaiting && onConfirm ? (
          <View style={styles.footer}>
            <View style={[styles.footerInner, isTablet && styles.bodyTablet]}>
              {kind === 'IN' && onDecline && !keepAll ? (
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
              <TouchableOpacity
                style={styles.btnPri}
                onPress={() =>
                  keepAll && onDecline
                    ? onDecline()
                    : kind === 'IN'
                      ? onConfirm(keep.length > 0 ? keep : undefined, { note: objNote, photos: objPhotos })
                      : onConfirm()
                }
                disabled={confirming || objUploading}
                accessibilityRole="button"
              >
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
                    {kind === 'IN'
                      ? keepAll
                        ? 'Không giao cây'
                        : keep.length > 0
                          ? `Xác nhận giao ${giveCount} cây`
                          : 'Xác nhận bàn giao'
                      : 'Xác nhận đã nhận lại cây'}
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
  scores: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  score: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999 },
  scoreText: { fontSize: 12, fontWeight: '700' },
  closeUps: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  closeUp: { width: '31%' },
  riskText: { color: TONES.warn.fg, fontWeight: '700' },
  keepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E3DCF6',
    backgroundColor: '#FAF8FF',
  },
  keepText: { fontSize: 14, fontWeight: '600', color: '#1B1530', flexShrink: 1 },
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
  objHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  objHeadText: { flex: 1, fontSize: 14, fontWeight: '600', color: '#1B1530' },
  objInput: {
    minHeight: 84,
    borderWidth: 1,
    borderColor: '#E3DCF6',
    borderRadius: 12,
    padding: 12,
    fontSize: 14,
    color: '#1B1530',
    textAlignVertical: 'top',
    backgroundColor: '#FFFFFF',
  },
  objPhotos: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  objThumb: { width: 64, height: 64, borderRadius: 10, overflow: 'hidden' },
  objThumbImg: { width: '100%', height: '100%' },
  objX: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  objAdd: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#C9B8F2',
    backgroundColor: '#FAF8FF',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  objAddText: { fontSize: 10, fontWeight: '600', color: BRAND },
  objHint: { fontSize: 12, color: '#6B6680' },
  previewBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  previewImg: { width: '100%', height: '80%' },
  previewHint: { color: '#E2E8F0', marginTop: 12, fontSize: 12 },
});
