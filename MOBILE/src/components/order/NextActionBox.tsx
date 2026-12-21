import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { NextAction } from '../../services/orderService';
import { formatRemaining } from './orderMoney';

/**
 * "Việc của bạn" (BE nextAction) ở đầu màn chi tiết đơn cho các trạng thái chưa có OrderStatusHero:
 * thay dải "Trạng thái: …" bằng khung cùng kiểu thẻ trạng thái — chip trạng thái + "còn …" + câu BE + quá hạn thì sao.
 * Ở các trạng thái có OrderStatusHero, câu BE được đưa thẳng vào tiêu đề thẻ đó (không thêm thẻ).
 */

const MUT = '#6B6680';
const WARN = '#A35A00';

// Người xem là khách: màu chip theo ai đang phải làm.
const ACTOR_TONE: Record<NextAction['actor'], { fg: string; bg: string }> = {
  YOU: { fg: '#6027D2', bg: '#F1EBFD' },
  OTHER_PARTY: { fg: '#1D5FB8', bg: '#E8F1FC' },
  ADMIN: { fg: WARN, bg: '#FFF4E0' },
  SYSTEM: { fg: MUT, bg: '#F1F0F5' },
};

const HOT_MS = 2 * 3600000;

/** Giờ + ngày trong câu BE ("03:10 22/12") không bị tách 2 dòng trên máy hẹp. */
export const keepTime = (s: string) => s.replace(/(\d{2}:\d{2}) (\d{2}\/\d{2})/g, '$1 $2');

/** "còn …" cho hạn của nextAction; quá hạn / không có hạn → null. hot = việc của mình còn dưới 2 giờ. */
export const nextActionDue = (na: NextAction, now: number): { text: string; hot: boolean } | null => {
  if (!na.dueAt) return null;
  const left = new Date(na.dueAt).getTime() - now;
  if (left <= 0) return null;
  return { text: `còn ${formatRemaining(left)}`, hot: na.actor === 'YOU' && left < HOT_MS };
};

export const NextActionBox: React.FC<{ na: NextAction; statusLabel: string }> = ({ na, statusLabel }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!na.dueAt) return;
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [na.dueAt]);
  const tone = ACTOR_TONE[na.actor] ?? ACTOR_TONE.SYSTEM;
  const due = nextActionDue(na, now);
  return (
    <View style={s.card}>
      <View style={s.top}>
        <View style={[s.chip, { backgroundColor: tone.bg }]}>
          <View style={[s.dot, { backgroundColor: tone.fg }]} />
          <Text style={[s.chipText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
            {statusLabel}
          </Text>
        </View>
        {due ? (
          <View style={s.due}>
            <Ionicons name="time-outline" size={13} color={due.hot ? WARN : MUT} />
            <Text style={[s.dueText, due.hot && { color: WARN, fontWeight: '700' }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
              {due.text}
            </Text>
          </View>
        ) : null}
      </View>
      <Text style={s.title} maxFontSizeMultiplier={1.3}>
        {keepTime(na.message)}
      </Text>
      {na.onTimeout ? (
        <Text style={s.sub} maxFontSizeMultiplier={1.3}>
          {na.onTimeout}
        </Text>
      ) : null}
    </View>
  );
};

const s = StyleSheet.create({
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: '#ECE9F3', padding: 14, marginBottom: 12 },
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { fontSize: 12, fontWeight: '700', flexShrink: 1 },
  due: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  dueText: { fontSize: 12, color: MUT, flexShrink: 1 },
  title: { fontSize: 17, fontWeight: '700', color: '#1B1530', lineHeight: 23, marginTop: 10 },
  sub: { fontSize: 13, color: MUT, lineHeight: 18, marginTop: 2 },
});
