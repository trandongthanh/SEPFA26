import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiClient } from '../../config/api';
import { CARE_TASK_LABELS, CARE_TASK_STYLE, OrderCareCalendar, ddmm } from '../../types/carePlan';

type Report = NonNullable<OrderCareCalendar['days'][number]['report']>;

/**
 * Nhãn kỳ báo cáo cho khách. Kỳ CANCELLED (BE: chưa nộp, không tính): nhãn "Không tính" + lý do ở dòng dưới,
 * viết theo góc nhìn của khách (EARLY_RETURN = chính khách bấm lấy sớm).
 */
// fault = khách chấm dứt do vườn vi phạm: BE vẫn trả cancelReason EARLY_RETURN cho các kỳ sau lúc chấm dứt.
const statusView = (r: Report, fault = false): { label: string; color: string; bg: string; note?: string } => {
  switch (r.status) {
    case 'SUBMITTED':
      return { label: r.isLate ? 'Đã nộp (trễ)' : 'Đã nộp', color: '#16A34A', bg: '#DCFCE7' };
    case 'OPEN':
      return { label: 'Đang chờ vườn nộp', color: '#6027D2', bg: '#F3E8FF' };
    case 'MISSED':
      return { label: 'Vườn bỏ lỡ', color: '#DC2626', bg: '#FEE2E2' };
    case 'OVERDUE':
      return { label: 'Quá hạn', color: '#DC2626', bg: '#FEE2E2' };
    case 'CANCELLED':
      return {
        label: 'Không tính',
        color: '#64748B',
        bg: '#F1F5F9',
        note:
          r.cancelReason === 'EARLY_RETURN'
            ? fault
              ? 'Do bạn lấy cây về vì vườn có lỗi'
              : 'Do bạn lấy cây về sớm'
            : 'Đơn đã kết thúc trước hạn nộp',
      };
    default:
      return { label: 'Sắp tới', color: '#64748B', bg: '#F1F5F9' };
  }
};

/** Lịch chăm của đơn (GET /orders/:id/care-calendar): các kỳ báo cáo + việc vườn làm hôm nay / sắp tới. */
export const OrderCareCalendarCard: React.FC<{ orderId: string; refreshKey?: unknown; fault?: boolean }> = ({
  orderId,
  refreshKey,
  fault = false,
}) => {
  const [cal, setCal] = useState<OrderCareCalendar | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    apiClient
      .get<OrderCareCalendar>(`/orders/${orderId}/care-calendar`)
      .then((r) => alive && setCal(r.data))
      .catch(() => alive && setCal(null));
    return () => {
      alive = false;
    };
  }, [orderId, refreshKey]);

  if (!cal) return null;
  const periods = cal.days.filter((d) => d.report);
  const todayDay = cal.today?.day ?? null;
  // Ngày có việc, bỏ các ngày sau mốc khách lấy sớm (isCancelled).
  const taskDays = cal.days.filter((d) => d.tasks.length > 0 && !d.isCancelled);
  const upcoming = todayDay === null ? taskDays.slice(0, 3) : taskDays.filter((d) => d.day >= todayDay).slice(0, 3);
  const shown = showAll ? taskDays : upcoming;

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Lịch chăm sóc</Text>

      <Text style={styles.h}>Kỳ báo cáo</Text>
      {periods.map((d) => {
        const r = d.report!;
        const v = statusView(r, fault);
        return (
          <View key={d.day} style={styles.periodRow}>
            <View style={styles.flex}>
              <Text style={styles.periodName}>Kỳ {r.periodIndex} · ngày {d.day}</Text>
              <Text style={styles.muted}>
                Hạn nộp {r.openDate === r.closeDate ? ddmm(r.closeDate) : `${ddmm(r.openDate)} – ${ddmm(r.closeDate)}`}
              </Text>
              {r.periodCode ? <Text style={[styles.muted, styles.code]} numberOfLines={1}>Mã kỳ {r.periodCode}</Text> : null}
              {v.note ? (
                <Text style={styles.muted} numberOfLines={1}>
                  {v.note}
                </Text>
              ) : null}
            </View>
            <View style={[styles.pill, { backgroundColor: v.bg }]}>
              <Text style={[styles.pillText, { color: v.color }]} numberOfLines={1}>
                {v.label}
              </Text>
            </View>
          </View>
        );
      })}

      {/* Gói có cam kết thêm: hiện đủ danh sách mỗi kỳ vườn phải nộp, mục của gói gắn nhãn */}
      {(cal.reportRequirements ?? []).some((q) => q.source === 'PACKAGE') && (
        <>
          <Text style={styles.h}>Mỗi kỳ vườn phải nộp</Text>
          {cal.reportRequirements.map((q) => (
            <View key={q.code} style={styles.reqRow}>
              <Ionicons name="checkmark-circle-outline" size={15} color={q.source === 'PACKAGE' ? '#6027D2' : '#94A3B8'} style={styles.taskIcon} />
              <Text style={[styles.body, styles.flex]}>{q.label}</Text>
              {q.source === 'PACKAGE' ? <Text style={styles.reqTag}>Gói cam kết</Text> : null}
            </View>
          ))}
        </>
      )}

      {cal.configured ? (
        <>
          <View style={styles.rowBetween}>
            <Text style={styles.h}>
              {showAll ? `Lộ trình ${cal.durationDays} ngày` : todayDay ? `Hôm nay là ngày ${todayDay}` : 'Những ngày đầu'}
            </Text>
            <TouchableOpacity onPress={() => setShowAll((v) => !v)} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
              <Text style={styles.link}>{showAll ? 'Thu gọn' : 'Xem cả lộ trình'}</Text>
            </TouchableOpacity>
          </View>
          {shown.map((d) => (
            <View key={d.day} style={[styles.dayRow, d.isToday && styles.today, d.isPast && styles.past]}>
              <View style={styles.dayCol}>
                <Text style={styles.dayName}>{d.isToday ? 'Hôm nay' : `Ngày ${d.day}`}</Text>
                <Text style={styles.muted}>{ddmm(d.date)}</Text>
              </View>
              <View style={styles.flex}>
                {d.tasks.map((t, i) => {
                  const st = CARE_TASK_STYLE[t.category];
                  return (
                    <View key={i} style={styles.taskLine}>
                      <Ionicons name={st.icon as any} size={14} color={st.color} style={styles.taskIcon} />
                      <Text style={[styles.body, styles.flex]}>
                        <Text style={[styles.taskName, { color: st.color }]}>{CARE_TASK_LABELS[t.category]}: </Text>
                        {t.detail}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
          {shown.length === 0 && <Text style={styles.muted}>Không còn việc nào sắp tới.</Text>}
          {/* BE: câu này phải in kèm lịch (CARE_CALENDAR_NOTE) */}
          <Text style={styles.note}>{cal.note}</Text>
        </>
      ) : (
        <Text style={styles.note}>Đơn đặt trước khi gói có lộ trình chi tiết, nên chỉ có lịch báo cáo.</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, padding: 16, borderWidth: 1, borderColor: '#EDF2F7', gap: 6 },
  title: { fontSize: 16, fontWeight: '700', color: '#1A202C', marginBottom: 2 },
  h: { fontSize: 13, fontWeight: '700', color: '#2D3748', marginTop: 6 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 },
  link: { fontSize: 13, fontWeight: '700', color: '#6027D2' },
  periodRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  periodName: { fontSize: 13, fontWeight: '600', color: '#1E293B' },
  muted: { fontSize: 11.5, color: '#94A3B8' },
  pill: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, maxWidth: 170 },
  pillText: { fontSize: 11.5, fontWeight: '700' },
  dayRow: { flexDirection: 'row', gap: 10, paddingVertical: 8, paddingHorizontal: 8, borderRadius: 10 },
  today: { backgroundColor: '#FAF5FF' },
  past: { opacity: 0.55 },
  dayCol: { width: 64 },
  dayName: { fontSize: 13, fontWeight: '700', color: '#1E293B' },
  taskLine: { flexDirection: 'row', gap: 6, alignItems: 'flex-start', marginBottom: 2 },
  taskIcon: { marginTop: 2 },
  taskName: { fontWeight: '700' },
  body: { fontSize: 13, color: '#475569', lineHeight: 19 },
  code: { fontWeight: '700', color: '#6027D2' },
  reqRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start', paddingVertical: 2 },
  reqTag: { fontSize: 10.5, fontWeight: '700', color: '#6027D2', backgroundColor: '#F3E8FF', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, overflow: 'hidden' },
  note: { fontSize: 11.5, color: '#94A3B8', lineHeight: 17, marginTop: 4 },
});
