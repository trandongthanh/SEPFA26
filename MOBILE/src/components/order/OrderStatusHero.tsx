import React, { useEffect, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem } from '../../services/orderService';
import { formatDateTime, formatRemaining, formatVnd } from './orderMoney';
import { SchedulePoint, SchedulePointText, pickupSchedule } from './PickupScheduleNotice';
import { customerCancelKind } from './CustomerCancelSection';
import { keepTime, nextActionDue } from './NextActionBox';

// Lý do vườn từ chối cây (BE rejectReason).
const REJECT_REASON_LABEL: Record<string, string> = {
  POOR_CONDITION: 'Cây yếu',
  WRONG_PLANT: 'Không đúng cây bạn đăng',
  CANNOT_CARE: 'Vườn không chăm được',
};

/**
 * Thẻ trạng thái đầu màn chi tiết đơn cho chặng ký → thanh toán → lấy cây → bàn giao:
 * chip trạng thái + hạn, tiêu đề việc cần làm, phần riêng của từng bước, thanh 5 bước.
 * Nút chính (ký / thanh toán / xác nhận bàn giao) không nằm ở đây mà ở thanh ghim đáy màn (OrderDetailScreen).
 * Chỉ đọc dữ liệu GET /orders/:id đang có: deadlines.agreementDueAt / paymentDueAt, handover (status, hạn trả lời,
 * assessments), plants[].handoverDecision, giờ hẹn + mốc huỷ (pickupSchedule).
 */

export const C = {
  brand: '#6027D2',
  soft: '#F1EBFD',
  ink: '#1B1530',
  mut: '#6B6680',
  line: '#ECE9F3',
  bg: '#F6F5FA',
  danger: '#C2410C',
};
// Chữ to quá (cỡ chữ hệ thống lớn) làm vỡ thẻ trên máy hẹp — giới hạn phóng to.
export const MAX_SCALE = 1.3;

const TONES = {
  warn: { fg: '#A35A00', bg: '#FFF4E0' },
  info: { fg: '#1D5FB8', bg: '#E8F1FC' },
  ok: { fg: '#15803D', bg: '#E8F6EE' },
  brand: { fg: C.brand, bg: C.soft },
  bad: { fg: '#B42318', bg: '#FEE4E2' },
};
type Tone = keyof typeof TONES;

// 6 bước: nhãn ngắn để máy 320px không cắt chữ ("Thanh toán" bị cắt thành "Thanh t…").
const STEPS = ['Ký HĐ', 'Trả tiền', 'Lấy cây', 'Bàn giao', 'Chăm sóc', 'Trả cây'];
const WEEKDAYS = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

const DECISION: Record<string, { label: string; tone: Tone }> = {
  ACCEPT: { label: 'Nhận', tone: 'ok' },
  ADJUST: { label: 'Nhận', tone: 'ok' },
  ACCEPT_HIGH_RISK: { label: 'Nhận, rủi ro cao', tone: 'warn' },
  REJECT: { label: 'Từ chối', tone: 'bad' },
};

const isAwaitingDeposit = (order: OrderItem) =>
  order.status === 'HANDOVER_AWAITING_CONFIRM' &&
  (order.handoverStatus === 'AWAITING_DEPOSIT' || order.handover?.status === 'AWAITING_DEPOSIT');

/** Thẻ này thay cho dải trạng thái + thẻ hành động cũ ở các trạng thái sau. */
export const heroApplies = (order: OrderItem): boolean => {
  switch (order.status) {
    case 'AGREEMENT_PENDING':
    case 'AWAITING_PAYMENT':
    case 'HANDOVER_AWAITING_CONFIRM':
      return !order.isOverdue;
    case 'PAID':
    case 'HANDOVER_IN_PROGRESS':
    case 'RETURN_AWAITING_CONFIRM':
      return true;
    default:
      return false;
  }
};

/** Bước đang chờ khách bấm nút chính ở thanh ghim đáy (ký / thanh toán / xác nhận bàn giao). */
export const heroPrimaryAction = (order: OrderItem): 'sign' | 'pay' | 'confirm' | 'confirmReturn' | null => {
  if (order.isOverdue) return null;
  if (order.status === 'AGREEMENT_PENDING') return 'sign';
  if (order.status === 'AWAITING_PAYMENT') return 'pay';
  if (order.status === 'HANDOVER_AWAITING_CONFIRM' && !isAwaitingDeposit(order)) return 'confirm';
  if (order.status === 'RETURN_AWAITING_CONFIRM') return 'confirmReturn';
  return null;
};

interface Props {
  order: OrderItem;
  /** Tổng tạm tính đang hiện ở khối Chi tiết giá (null = không hiện dòng số tiền). */
  payAmount: number | null;
  onOpenRecord: () => void;
  /** Mở biên bản TRẢ cây (bước chờ khách xác nhận nhận lại cây). */
  onOpenReturnRecord?: () => void;
  onOpenClaim: () => void;
  /** Nút huỷ (CustomerCancelSection trigger="link") — chỉ dùng ở đơn đã thanh toán. */
  cancelNode?: React.ReactNode;
}

export const OrderStatusHero: React.FC<Props> = ({ order, payAmount, onOpenRecord, onOpenReturnRecord, onOpenClaim, cancelNode }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  const { width } = useWindowDimensions();
  const narrow = width < 360;

  if (!heroApplies(order)) return null;

  const plants = order.plants ?? [];
  const deposit = isAwaitingDeposit(order);
  const schedule = pickupSchedule(order, now);

  let chip = '';
  let tone: Tone = 'brand';
  let due: { text: string; hot?: boolean } | null = null;
  let title = '';
  let sub = '';
  let step = 0;
  let body: React.ReactNode = null;

  const dueChip = (iso: string | null | undefined, prefix: string) =>
    iso ? { text: `${prefix} ${formatDateTime(iso, true)}`, hot: new Date(iso).getTime() - now < 2 * 3600000 } : null;

  switch (order.status) {
    case 'AGREEMENT_PENDING':
      chip = 'Chờ ký hợp đồng';
      tone = 'warn';
      step = 0;
      due = dueChip(order.deadlines?.agreementDueAt, 'Hạn ký');
      title = 'Ký hợp đồng để tiếp tục';
      sub = 'Nhà vườn đã nhận đơn. Ký xong là tới bước thanh toán.';
      break;

    case 'AWAITING_PAYMENT':
      chip = 'Chờ thanh toán';
      tone = 'info';
      step = 1;
      due = dueChip(order.deadlines?.paymentDueAt, 'Hạn');
      title = 'Thanh toán đơn';
      sub = 'Quét VietQR để thanh toán.';
      body = (
        <>
          {payAmount !== null && (
            <View style={styles.amount}>
              <Text style={styles.mut} maxFontSizeMultiplier={MAX_SCALE}>Tổng tạm tính</Text>
              <Text style={styles.amountValue} maxFontSizeMultiplier={MAX_SCALE}>{formatVnd(payAmount)}</Text>
            </View>
          )}
          <TouchableOpacity style={styles.linkRow} onPress={onOpenClaim} activeOpacity={0.7} accessibilityRole="button">
            <Text style={styles.linkText} maxFontSizeMultiplier={MAX_SCALE}>Đã chuyển khoản mà đơn chưa cập nhật?</Text>
            <Ionicons name="chevron-forward" size={16} color={C.brand} />
          </TouchableOpacity>
        </>
      );
      break;

    case 'PAID': {
      chip = 'Đã thanh toán';
      tone = 'ok';
      step = 2;
      const canCancel = !!customerCancelKind(order) && !!cancelNode;
      if (!schedule || schedule.phase === 'before') {
        title = 'Chờ vườn đến lấy cây';
        const at = schedule ? new Date(schedule.pickupAt) : null;
        body = (
          <>
            {at && schedule && (
              <View style={[styles.timeTile, schedule.tone === 'bad' && { backgroundColor: TONES.warn.bg }]}>
                <Text
                  style={[styles.timeBig, narrow && { fontSize: 24 }, schedule.tone === 'bad' && { color: TONES.warn.fg }]}
                  maxFontSizeMultiplier={1.15}
                >
                  {`${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`}
                </Text>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.timeDay} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
                    {WEEKDAYS[at.getDay()]}, {formatDateTime(at, true).split(' · ')[1]}
                  </Text>
                  <Text style={styles.mut} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
                    còn {formatRemaining(schedule.pickupAt - now)}
                  </Text>
                </View>
              </View>
            )}
            {order.pickupAddress ? (
              <View style={styles.addrRow}>
                <Ionicons name="location-outline" size={16} color={C.brand} style={{ marginTop: 1 }} />
                <Text style={styles.addrText} numberOfLines={2} maxFontSizeMultiplier={MAX_SCALE}>
                  {order.pickupAddress}
                </Text>
              </View>
            ) : null}
            {(schedule?.points.length || canCancel) ? (
              <>
                <View style={styles.hr} />
                <View style={styles.cancelRow}>
                  {schedule?.points[0] ? (
                    <SchedulePointText point={schedule.points[0]} style={[styles.mut, { flex: 1 }]} />
                  ) : (
                    <View style={{ flex: 1 }} />
                  )}
                  {canCancel ? cancelNode : null}
                </View>
              </>
            ) : null}
          </>
        );
      } else {
        // Vườn trễ hẹn / quá hạn: giữ nguyên câu chữ và mốc của lịch lấy cây.
        tone = schedule.phase === 'expired' ? 'bad' : 'ok';
        title = schedule.title;
        body = (
          <>
            <Points points={schedule.points} />
            {canCancel ? <View style={[styles.cancelRow, { justifyContent: 'flex-end' }]}>{cancelNode}</View> : null}
          </>
        );
      }
      break;
    }

    case 'HANDOVER_IN_PROGRESS': {
      chip = 'Đang bàn giao';
      tone = 'brand';
      step = 3;
      title = 'Vườn đang kiểm tra từng cây';
      sub = 'Xong sẽ có biên bản để bạn xác nhận.';
      const assessed = new Set((order.handover?.assessments ?? []).map((a) => a.plantId)).size;
      const late = schedule && (schedule.phase === 'handoverLate' || schedule.phase === 'expired');
      body = (
        <>
          {plants.length > 0 && (
            <>
              <View style={[styles.kv, { marginTop: 10 }]}>
                <Text style={styles.mut} maxFontSizeMultiplier={MAX_SCALE}>Đã kiểm tra</Text>
                <Text style={styles.kvValue} maxFontSizeMultiplier={MAX_SCALE}>
                  {Math.min(assessed, plants.length)}/{plants.length} cây
                </Text>
              </View>
              <View style={styles.prog}>
                <View style={[styles.progFill, { width: `${(Math.min(assessed, plants.length) / plants.length) * 100}%` }]} />
              </View>
            </>
          )}
          {order.scheduledPickupAt ? (
            <View style={[styles.kv, { marginTop: 8 }]}>
              <Text style={styles.mut} maxFontSizeMultiplier={MAX_SCALE}>Hẹn lấy cây</Text>
              <Text style={styles.kvValue} maxFontSizeMultiplier={MAX_SCALE}>{formatDateTime(order.scheduledPickupAt)}</Text>
            </View>
          ) : null}
          {late && schedule ? (
            <View style={[styles.alert, { backgroundColor: TONES.bad.bg }]}>
              <Text style={[styles.alertTitle, { color: TONES.bad.fg }]} maxFontSizeMultiplier={MAX_SCALE}>{schedule.title}</Text>
              {schedule.points.map((p, i) => (
                <SchedulePointText key={i} point={p} style={[styles.alertText, { color: TONES.bad.fg }]} />
              ))}
            </View>
          ) : null}
        </>
      );
      break;
    }

    case 'HANDOVER_AWAITING_CONFIRM': {
      step = 3;
      const recordLink = (
        <TouchableOpacity style={styles.linkRow} onPress={onOpenRecord} activeOpacity={0.7} accessibilityRole="button">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
            <Ionicons name="reader-outline" size={16} color={C.brand} />
            <Text style={styles.linkText} maxFontSizeMultiplier={MAX_SCALE}>Xem biên bản nhận cây</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={C.brand} />
        </TouchableOpacity>
      );
      if (deposit) {
        chip = 'Chờ vườn nộp tiền bảo đảm';
        tone = 'info';
        title = 'Bạn đã xác nhận bàn giao';
        sub = 'Vườn có 2 giờ để nộp tiền bảo đảm. Xong là bắt đầu chăm sóc.';
        body = recordLink;
        break;
      }
      chip = 'Chờ xác nhận bàn giao';
      tone = 'warn';
      const dueIso = order.handover?.customerConfirmDueAt;
      if (dueIso) due = { text: `Còn ${formatRemaining(new Date(dueIso).getTime() - now)}`, hot: true };
      const decided = plants.filter((p) => p.handoverDecision);
      const kept = decided.filter((p) => p.handoverDecision !== 'REJECT');
      // Cây bạn giữ lại (excludedBy CUSTOMER) không phải vườn từ chối.
      const rejected = decided.filter((p) => p.handoverDecision === 'REJECT' && p.excludedBy !== 'CUSTOMER');
      const keptByMe = decided.filter((p) => p.excludedBy === 'CUSTOMER');
      title = `Vườn nhận ${kept.length}/${plants.length} cây`;
      sub = dueIso
        ? `Xem biên bản rồi xác nhận trước ${formatDateTime(dueIso, true)} để bắt đầu chăm sóc.`
        : 'Xem biên bản rồi xác nhận để bắt đầu chăm sóc.';
      // Ảnh toàn cảnh vườn chụp (OVERVIEW); bản ghi cũ không có loại ảnh → ảnh đầu.
      const photoOf = (plantId: string) => {
        const photos = order.handover?.assessments?.find((a) => a.plantId === plantId)?.photos ?? [];
        return (photos.find((ph) => ph.evidenceType === 'OVERVIEW') ?? photos[0])?.photoUrl;
      };
      const many = plants.length > 2;
      const thumbs = plants.map((p) => {
        const d = p.handoverDecision ? DECISION[p.handoverDecision] : null;
        const url = photoOf(p.id) || p.initialPhotos?.[0]?.photoUrl;
        return (
          <View key={p.id} style={[styles.thumb, many ? { width: 128 } : { flex: 1 }]}>
            <View style={styles.thumbImgWrap}>
              {url ? (
                <Image source={{ uri: url }} style={styles.thumbImg} />
              ) : (
                <View style={[styles.thumbImg, styles.thumbEmpty]}>
                  <Ionicons name="leaf-outline" size={20} color="#9C86D8" />
                </View>
              )}
              {d ? (
                <Text style={[styles.thumbChip, { color: TONES[d.tone].fg, backgroundColor: TONES[d.tone].bg }]} maxFontSizeMultiplier={1.15}>
                  {d.label}
                </Text>
              ) : null}
            </View>
            <Text style={styles.thumbName} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
              {p.name}
            </Text>
          </View>
        );
      });
      body = (
        <>
          {rejected.length > 0 && (
            <Text style={[styles.note, { color: TONES.bad.fg }]} maxFontSizeMultiplier={MAX_SCALE}>
              Không nhận: {rejected
                .map((p) => {
                  const r =
                    order.handover?.assessments?.find((a) => a.plantId === p.id)?.rejectReason ?? p.rejectReason;
                  return r ? `${p.name} (${REJECT_REASON_LABEL[r] ?? r})` : p.name;
                })
                .join(', ')}
              . Không tính tiền.
            </Text>
          )}
          {keptByMe.length > 0 && (
            <Text style={styles.note} maxFontSizeMultiplier={MAX_SCALE}>
              Bạn giữ lại: {keptByMe.map((p) => p.name).join(', ')} (không tính tiền).
            </Text>
          )}
          {plants.length > 0 &&
            (many ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbs}>
                {thumbs}
              </ScrollView>
            ) : (
              <View style={styles.thumbs}>{thumbs}</View>
            ))}
          {recordLink}
        </>
      );
      break;
    }

    // Vườn đã chốt biên bản trả cây → khách kiểm tra cây rồi xác nhận (BE tự xác nhận khi quá hạn).
    case 'RETURN_AWAITING_CONFIRM': {
      step = 5;
      chip = 'Chờ xác nhận nhận lại cây';
      tone = 'warn';
      const dueIso = order.returnHandover?.customerConfirmDueAt;
      if (dueIso) due = { text: `Còn ${formatRemaining(new Date(dueIso).getTime() - now)}`, hot: true };
      const kept = plants.filter((p) => p.handoverDecision !== 'REJECT');
      title = `Vườn đã trả ${kept.length} cây`;
      sub = dueIso
        ? `Kiểm tra cây, xem biên bản rồi xác nhận trước ${formatDateTime(dueIso, true)}.`
        : 'Kiểm tra cây, xem biên bản rồi xác nhận.';
      const returnPhotoOf = (plantId: string) =>
        order.returnHandover?.assessments?.find((a) => a.plantId === plantId)?.photos?.[0]?.photoUrl;
      const many = kept.length > 2;
      const thumbs = kept.map((p) => {
        const url = returnPhotoOf(p.id);
        return (
          <View key={p.id} style={[styles.thumb, many ? { width: 128 } : { flex: 1 }]}>
            {url ? (
              <Image source={{ uri: url }} style={styles.thumbImg} />
            ) : (
              <View style={[styles.thumbImg, styles.thumbEmpty]}>
                <Ionicons name="leaf-outline" size={20} color="#9C86D8" />
              </View>
            )}
            <Text style={styles.thumbName} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
              {p.name}
            </Text>
          </View>
        );
      });
      body = (
        <>
          {kept.length > 0 &&
            (many ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbs}>
                {thumbs}
              </ScrollView>
            ) : (
              <View style={styles.thumbs}>{thumbs}</View>
            ))}
          <TouchableOpacity style={styles.linkRow} onPress={onOpenReturnRecord} activeOpacity={0.7} accessibilityRole="button">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
              <Ionicons name="reader-outline" size={16} color={C.brand} />
              <Text style={styles.linkText} maxFontSizeMultiplier={MAX_SCALE}>Xem biên bản trả cây</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={C.brand} />
          </TouchableOpacity>
        </>
      );
      break;
    }
  }

  // "Việc của bạn" (BE nextAction): câu BE thay tiêu đề + dòng phụ tự viết, "còn …" thay hạn — cùng 1 nguồn với web.
  const na = order.nextAction;
  if (na) {
    title = keepTime(na.message);
    sub = na.onTimeout ?? '';
    due = nextActionDue(na, now);
  }

  const t = TONES[tone];
  return (
    <View style={styles.card}>
      <View style={styles.top}>
        <View style={[styles.chip, { backgroundColor: t.bg }]}>
          <View style={[styles.dot, { backgroundColor: t.fg }]} />
          <Text style={[styles.chipText, { color: t.fg }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
            {chip}
          </Text>
        </View>
        {due ? (
          <View style={styles.due}>
            <Ionicons name="time-outline" size={13} color={due.hot ? TONES.warn.fg : C.mut} />
            <Text
              style={[styles.dueText, due.hot && { color: TONES.warn.fg, fontWeight: '700' }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
            >
              {due.text}
            </Text>
          </View>
        ) : null}
      </View>
      <Text style={[styles.title, narrow && { fontSize: 16 }]} maxFontSizeMultiplier={MAX_SCALE}>
        {title}
      </Text>
      {sub ? (
        <Text style={styles.sub} maxFontSizeMultiplier={MAX_SCALE}>
          {sub}
        </Text>
      ) : null}
      {body}
      <Stepper current={step} narrow={narrow} />
    </View>
  );
};

const Points: React.FC<{ points: SchedulePoint[] }> = ({ points }) => (
  <View style={{ gap: 4, marginTop: 6 }}>
    {points.map((p, i) => (
      <View key={i} style={{ flexDirection: 'row', gap: 6 }}>
        <Text style={styles.mut}>•</Text>
        <SchedulePointText point={p} style={[styles.mut, { flex: 1 }]} />
      </View>
    ))}
  </View>
);

/** Thanh 5 bước: đã xong (tím, dấu tích) · đang ở (vòng tím) · chưa tới (xám). */
const Stepper: React.FC<{ current: number; narrow: boolean }> = ({ current, narrow }) => (
  <View style={styles.steps} accessibilityLabel={`Bước ${current + 1}/${STEPS.length}: ${STEPS[current]}`}>
    {STEPS.map((label, i) => {
      const done = i < current;
      const cur = i === current;
      return (
        <View key={label} style={styles.step}>
          <View style={styles.stepTrack}>
            <View style={[styles.stepLine, { opacity: i === 0 ? 0 : 1 }, (done || cur) && styles.stepLineOn]} />
            <View style={[styles.stepDot, done && styles.stepDotDone, cur && styles.stepDotCur]}>
              {done ? <Ionicons name="checkmark" size={11} color="#FFFFFF" /> : cur ? <View style={styles.stepDotInner} /> : null}
            </View>
            <View
              style={[styles.stepLine, { opacity: i === STEPS.length - 1 ? 0 : 1 }, done && styles.stepLineOn]}
            />
          </View>
          <Text
            style={[styles.stepLabel, narrow && { fontSize: 9.5 }, cur && styles.stepLabelCur]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            maxFontSizeMultiplier={1.15}
          >
            {label}
          </Text>
        </View>
      );
    })}
  </View>
);

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.line,
    padding: 14,
    marginBottom: 12,
  },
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
  dueText: { fontSize: 12, color: C.mut, flexShrink: 1 },
  title: { fontSize: 18, fontWeight: '700', color: C.ink, lineHeight: 24, marginTop: 10 },
  sub: { fontSize: 13.5, color: C.mut, lineHeight: 19, marginTop: 2 },
  mut: { fontSize: 13, color: C.mut, lineHeight: 18 },
  note: { fontSize: 12.5, lineHeight: 18, marginTop: 6, fontWeight: '600' },
  amount: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: C.bg,
  },
  amountValue: { fontSize: 18, fontWeight: '700', color: C.ink },
  linkRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 12 },
  linkText: { fontSize: 13, fontWeight: '600', color: C.brand, flexShrink: 1 },
  timeTile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: C.soft,
  },
  timeBig: { fontSize: 28, fontWeight: '700', color: C.brand, fontVariant: ['tabular-nums'] },
  timeDay: { fontSize: 13.5, fontWeight: '700', color: C.ink },
  addrRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
  addrText: { flex: 1, fontSize: 13, color: C.ink, lineHeight: 18 },
  hr: { height: 1, backgroundColor: C.line, marginTop: 12, marginBottom: 10 },
  cancelRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  kv: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  kvValue: { fontSize: 13, fontWeight: '600', color: C.ink, flexShrink: 1, textAlign: 'right' },
  prog: { height: 6, borderRadius: 3, backgroundColor: C.line, overflow: 'hidden', marginTop: 6 },
  progFill: { height: '100%', borderRadius: 3, backgroundColor: C.brand },
  alert: { borderRadius: 10, padding: 10, marginTop: 10, gap: 4 },
  alertTitle: { fontSize: 13, fontWeight: '700' },
  alertText: { fontSize: 12.5, lineHeight: 18 },
  thumbs: { flexDirection: 'row', gap: 8, marginTop: 12 },
  thumb: { borderRadius: 12, borderWidth: 1, borderColor: C.line, overflow: 'hidden', backgroundColor: '#FFFFFF' },
  thumbImgWrap: { position: 'relative' },
  thumbImg: { width: '100%', aspectRatio: 4 / 3, backgroundColor: '#EFEAFB' },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  thumbChip: {
    position: 'absolute',
    top: 6,
    right: 6,
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  thumbName: { fontSize: 12, fontWeight: '500', color: C.ink, paddingHorizontal: 8, paddingVertical: 6 },
  steps: { flexDirection: 'row', marginTop: 14 },
  step: { flex: 1, alignItems: 'center', gap: 4, minWidth: 0 },
  stepTrack: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
  stepLine: { flex: 1, height: 2, backgroundColor: C.line },
  stepLineOn: { backgroundColor: C.brand },
  stepDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: C.line,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepDotDone: { backgroundColor: C.brand, borderColor: C.brand },
  stepDotCur: { borderColor: C.brand },
  stepDotInner: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.brand },
  stepLabel: { fontSize: 10.5, color: C.mut, paddingHorizontal: 1 },
  stepLabelCur: { color: C.brand, fontWeight: '700' },
});
