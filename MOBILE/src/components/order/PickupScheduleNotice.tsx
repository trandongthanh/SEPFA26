import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem } from '../../services/orderService';

/**
 * Thẻ "Lịch lấy cây" cho khách — đơn PAID / HANDOVER_IN_PROGRESS. Tiêu đề + 1–2 ý ngắn, cùng mốc, cùng định dạng
 * giờ và đếm ngược với khung nhắc của vườn (FE provider/components/OrderDeadline.tsx), câu chữ viết cho khách:
 *   trước giờ hẹn − 3 giờ     → giờ hẹn, huỷ miễn phí tới đâu;
 *   giờ hẹn − 3 giờ → hẹn     → giờ hẹn, huỷ lúc này vườn giữ phí lấy cây;
 *   hẹn → hẹn + 30 phút       → vườn đang trễ trong ân hạn: huỷ lúc này vườn vẫn giữ phí, từ +30 phút hoàn 100%;
 *   hẹn + 30 phút → + 24 giờ  → báo vườn không tới (hoàn 100%) hoặc chờ, quá hạn hệ thống tự huỷ;
 *   sau hẹn + 24 giờ          → bộ quét (1 phút/lần) đang huỷ đơn.
 * Mốc lấy theo BE orders/cancel-rules.ts (freeCancelUntil, noShowFrom, noShowAutoCancelAt).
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
const fmt = (ms: number) => {
  const d = new Date(ms);
  return `${hhmm(ms)} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
};

const remaining = (ms: number) => {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return h ? `${d} ngày ${h} giờ` : `${d} ngày`;
  if (h > 0) return m ? `${h} giờ ${m} phút` : `${h} giờ`;
  return `${m} phút`;
};

const TONES = {
  warn: { fg: '#92400E', bg: '#FFFBEB', border: '#FDE68A' },
  bad: { fg: '#991B1B', bg: '#FEF2F2', border: '#FECACA' },
};

const B: React.FC<{ children: React.ReactNode }> = ({ children }) => <Text style={styles.b}>{children}</Text>;

export const PickupScheduleNotice: React.FC<{ order: OrderItem }> = ({ order }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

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
  const left = (ms: number) => remaining(ms - now);
  const paid = order.status === 'PAID';

  let tone: keyof typeof TONES = 'bad';
  let title: React.ReactNode;
  let points: React.ReactNode[] = [];

  if (now >= autoCancelAt) {
    title = `Đã quá hạn (${due})`;
    points = ['Hệ thống đang huỷ đơn, bạn sẽ được hoàn 100%.'];
  } else if (now < pickupAt) {
    tone = pickupAt - now < URGENT_MS ? 'bad' : 'warn';
    title = `Lịch hẹn lấy cây: ${fmt(pickupAt)} (còn ${left(pickupAt)})`;
    if (paid) {
      points = [
        now < freeUntil ? (
          <>
            Huỷ miễn phí tới <B>{fmt(freeUntil)}</B>.
          </>
        ) : (
          <>
            Đã qua <B>{hhmm(freeUntil)}</B>, huỷ lúc này vườn giữ phí lấy cây.
          </>
        ),
      ];
    }
  } else if (!paid) {
    title = 'Vườn đang bàn giao, đã quá giờ hẹn';
    points = [
      <>
        Nếu chưa hoàn tất trước <B>{due}</B> (còn {left(autoCancelAt)}), hệ thống tự huỷ, hoàn 100%.
      </>,
    ];
  } else if (now < graceUntil) {
    title = `Vườn đang trễ hẹn, được trễ tối đa 30 phút (tới ${grace}, còn ${left(graceUntil)})`;
    points = [
      <>
        Huỷ trước <B>{grace}</B>: vườn vẫn giữ phí lấy cây.
      </>,
      <>
        Từ <B>{grace}</B>: bạn huỷ được và hoàn 100%.
      </>,
    ];
  } else {
    title = 'Vườn đã trễ quá 30 phút';
    points = [
      <>
        Bấm <B>"Báo vườn không tới"</B> để huỷ ngay, hoàn 100%.
      </>,
      <>
        Hoặc chờ vườn: nếu chưa nhận cây trước <B>{due}</B> (còn {left(autoCancelAt)}), hệ thống tự huỷ, hoàn 100%.
      </>,
    ];
  }

  const t = TONES[tone];
  return (
    <View style={[styles.card, { backgroundColor: t.bg, borderColor: t.border }]}>
      <View style={styles.header}>
        <Ionicons name="time-outline" size={18} color={t.fg} style={styles.icon} />
        <Text style={[styles.title, { color: t.fg }]}>{title}</Text>
      </View>
      {points.map((p, i) => (
        <View key={i} style={styles.point}>
          <Text style={[styles.text, { color: t.fg }]}>•</Text>
          <Text style={[styles.text, styles.pointText, { color: t.fg }]}>{p}</Text>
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
