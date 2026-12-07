import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem } from '../../services/orderService';
import { formatDateTime, formatRemaining } from './orderMoney';

/**
 * Lịch lấy cây cho khách — đơn PAID / HANDOVER_IN_PROGRESS. Cùng mốc, cùng định dạng giờ và đếm ngược với khung
 * nhắc của vườn (FE provider/components/OrderDeadline.tsx), câu chữ viết cho khách:
 *   trước giờ hẹn − 3 giờ     → giờ hẹn, huỷ miễn phí tới đâu;
 *   giờ hẹn − 3 giờ → hẹn     → giờ hẹn, huỷ lúc này vườn giữ phí lấy cây;
 *   hẹn → hẹn + 30 phút       → vườn đang trễ trong ân hạn: huỷ lúc này vườn vẫn giữ phí, từ +30 phút hoàn 100%;
 *   hẹn + 30 phút → + 24 giờ  → báo vườn không tới (hoàn 100%) hoặc chờ, quá hạn hệ thống tự huỷ;
 *   sau hẹn + 24 giờ          → bộ quét (1 phút/lần) đang huỷ đơn.
 * Mốc lấy theo BE orders/cancel-rules.ts (freeCancelUntil, noShowFrom, noShowAutoCancelAt).
 * `pickupSchedule` trả dữ liệu để thẻ trạng thái (OrderStatusHero) tự vẽ; `PickupScheduleNotice` là bản thẻ rời.
 */
const HOUR_MS = 60 * 60 * 1000;
const NO_SHOW_AUTO_CANCEL_MS = 24 * HOUR_MS;
const FREE_CANCEL_BEFORE_MS = 3 * HOUR_MS;
const GRACE_MS = 30 * 60 * 1000;
const URGENT_MS = 2 * HOUR_MS;

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fmt = (ms: number) => formatDateTime(ms, true);

export type PickupPhase = 'before' | 'grace' | 'noShow' | 'handoverLate' | 'expired';

/** Một ý ngắn: phần chữ thường xen phần in đậm. */
export type SchedulePoint = Array<{ text: string; bold?: boolean }>;

export interface PickupSchedule {
  phase: PickupPhase;
  tone: 'warn' | 'bad';
  pickupAt: number;
  freeUntil: number;
  title: string;
  points: SchedulePoint[];
}

export const pickupSchedule = (order: OrderItem, now: number): PickupSchedule | null => {
  if (order.status !== 'PAID' && order.status !== 'HANDOVER_IN_PROGRESS') return null;
  if (!order.scheduledPickupAt) return null;

  const pickupAt = new Date(order.scheduledPickupAt).getTime();
  const freeUntil = order.deadlines?.freeCancelUntil
    ? new Date(order.deadlines.freeCancelUntil).getTime()
    : pickupAt - FREE_CANCEL_BEFORE_MS;
  const graceUntil = order.deadlines?.noShowFrom
    ? new Date(order.deadlines.noShowFrom).getTime()
    : pickupAt + GRACE_MS;
  const autoCancelAt = pickupAt + NO_SHOW_AUTO_CANCEL_MS;
  const due = fmt(autoCancelAt);
  const grace = hhmm(graceUntil);
  const left = (ms: number) => formatRemaining(ms - now);
  const paid = order.status === 'PAID';
  const base = { pickupAt, freeUntil };

  if (now >= autoCancelAt) {
    return {
      ...base,
      phase: 'expired',
      tone: 'bad',
      title: `Đã quá hạn (${due})`,
      points: [[{ text: 'Hệ thống đang huỷ đơn, bạn sẽ được hoàn 100%.' }]],
    };
  }
  if (now < pickupAt) {
    return {
      ...base,
      phase: 'before',
      tone: pickupAt - now < URGENT_MS ? 'bad' : 'warn',
      title: `Lịch hẹn lấy cây: ${fmt(pickupAt)} (còn ${left(pickupAt)})`,
      points: paid
        ? [
            now < freeUntil
              ? [{ text: 'Huỷ miễn phí tới ' }, { text: fmt(freeUntil), bold: true }, { text: '.' }]
              : [{ text: 'Đã qua ' }, { text: hhmm(freeUntil), bold: true }, { text: ', huỷ lúc này vườn giữ phí lấy cây.' }],
          ]
        : [],
    };
  }
  if (!paid) {
    return {
      ...base,
      phase: 'handoverLate',
      tone: 'bad',
      title: 'Vườn đang bàn giao, đã quá giờ hẹn',
      points: [
        [
          { text: 'Nếu chưa hoàn tất trước ' },
          { text: due, bold: true },
          { text: ` (còn ${left(autoCancelAt)}), hệ thống tự huỷ, hoàn 100%.` },
        ],
      ],
    };
  }
  if (now < graceUntil) {
    return {
      ...base,
      phase: 'grace',
      tone: 'bad',
      title: `Vườn đang trễ hẹn, được trễ tối đa 30 phút (tới ${grace}, còn ${left(graceUntil)})`,
      points: [
        [{ text: 'Huỷ trước ' }, { text: grace, bold: true }, { text: ': vườn vẫn giữ phí lấy cây.' }],
        [{ text: 'Từ ' }, { text: grace, bold: true }, { text: ': bạn huỷ được và hoàn 100%.' }],
      ],
    };
  }
  return {
    ...base,
    phase: 'noShow',
    tone: 'bad',
    title: 'Vườn đã trễ quá 30 phút',
    points: [
      [{ text: 'Bấm ' }, { text: '"Báo vườn không tới"', bold: true }, { text: ' để huỷ ngay, hoàn 100%.' }],
      [
        { text: 'Hoặc chờ vườn: nếu chưa nhận cây trước ' },
        { text: due, bold: true },
        { text: ` (còn ${left(autoCancelAt)}), hệ thống tự huỷ, hoàn 100%.` },
      ],
    ],
  };
};

/** Vẽ 1 ý (chữ thường + in đậm) trong một Text. */
export const SchedulePointText: React.FC<{ point: SchedulePoint; style?: any }> = ({ point, style }) => (
  <Text style={style}>
    {point.map((part, i) => (
      <Text key={i} style={part.bold ? styles.b : undefined}>
        {part.text}
      </Text>
    ))}
  </Text>
);

const TONES = {
  warn: { fg: '#92400E', bg: '#FFFBEB', border: '#FDE68A' },
  bad: { fg: '#991B1B', bg: '#FEF2F2', border: '#FECACA' },
};

export const PickupScheduleNotice: React.FC<{ order: OrderItem }> = ({ order }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const s = pickupSchedule(order, now);
  if (!s) return null;
  const t = TONES[s.tone];
  return (
    <View style={[styles.card, { backgroundColor: t.bg, borderColor: t.border }]}>
      <View style={styles.header}>
        <Ionicons name="time-outline" size={18} color={t.fg} style={styles.icon} />
        <Text style={[styles.title, { color: t.fg }]}>{s.title}</Text>
      </View>
      {s.points.map((p, i) => (
        <View key={i} style={styles.point}>
          <Text style={[styles.text, { color: t.fg }]}>•</Text>
          <SchedulePointText point={p} style={[styles.text, styles.pointText, { color: t.fg }]} />
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  card: { borderRadius: 12, borderWidth: 1, padding: 14, marginBottom: 14, gap: 6 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  icon: { marginTop: 1 },
  title: { flex: 1, fontSize: 14, fontWeight: '700', lineHeight: 20 },
  point: { flexDirection: 'row', gap: 8, paddingLeft: 4 },
  pointText: { flex: 1 },
  text: { fontSize: 13, lineHeight: 19 },
  b: { fontWeight: '700' },
});
