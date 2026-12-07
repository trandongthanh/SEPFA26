import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { CARE_TASK_LABELS, COMMITTED_METRIC_LABELS, PackageCarePlan, fmtNum } from '../../types/carePlan';

// Câu BE in đầu Phụ lục (CARE_CALENDAR_NOTE trong BE/src/providers/care-plan.ts).
const CARE_CALENDAR_NOTE =
  'Lộ trình dự kiến: nhà vườn được dời mỗi việc ±1 ngày theo thời tiết hoặc tình trạng cây; lệch nhiều hơn phải ghi trong báo cáo kỳ kế tiếp.';

/**
 * "PHỤ LỤC – LỘ TRÌNH CHĂM SÓC" của hợp đồng — vẽ từ contract.carePlan (GET /orders/:id/agreement/contract).
 * Chép đúng thứ tự, tiêu đề và cách ghi của renderCarePlanAppendix trong BE. Hợp đồng cũ (carePlan = null) → không hiện.
 */
export const ContractCarePlanAppendix: React.FC<{ plan: PackageCarePlan | null | undefined; titleStyle: any; cardStyle: any }> = ({
  plan,
  titleStyle,
  cardStyle,
}) => {
  if (!plan) return null;
  const env = plan.careEnvironment;
  const List = ({ items }: { items: string[] | null | undefined }) =>
    items && items.length ? (
      <View style={styles.list}>
        {items.map((t, i) => (
          <View key={i} style={styles.li}>
            <Text style={styles.bullet}>•</Text>
            <Text style={[styles.body, styles.flex]}>{t}</Text>
          </View>
        ))}
      </View>
    ) : (
      <Text style={styles.none}>Không có</Text>
    );

  return (
    <View style={cardStyle}>
      <View style={styles.titleRow}>
        <Ionicons name="document-attach-outline" size={16} color="#6027D2" />
        <Text style={titleStyle}>PHỤ LỤC – LỘ TRÌNH CHĂM SÓC</Text>
      </View>
      <Text style={styles.note}>{CARE_CALENDAR_NOTE}</Text>

      <Text style={styles.h}>1. Lộ trình (ngày 1 = ngày nhận cây; nhận cây từ 12:00 trở đi thì ngày 1 là ngày kế tiếp)</Text>
      {plan.careSchedule.map((t, i) => (
        <View key={i} style={styles.task}>
          <View style={styles.taskHead}>
            <Text style={styles.taskName}>{CARE_TASK_LABELS[t.category] ?? t.category}</Text>
            <Text style={styles.taskRepeat}>
              {t.everyDays === null ? `1 lần – ngày ${t.startDay}` : `Mỗi ${t.everyDays} ngày, từ ngày ${t.startDay}`}
            </Text>
          </View>
          <Text style={styles.body}>{t.detail}</Text>
        </View>
      ))}

      <Text style={styles.h}>2. Gói gồm</Text>
      <List items={plan.inclusions} />
      <Text style={styles.h}>3. Không gồm</Text>
      <List items={plan.exclusions} />
      <Text style={styles.h}>4. Điều kiện nhận cây</Text>
      <List items={plan.acceptanceConditions} />

      <Text style={styles.h}>5. Môi trường cam kết</Text>
      <View style={styles.envBox}>
        <EnvRow label="Nhiệt độ" value={`${env.tempMinC} – ${env.tempMaxC} °C`} />
        <EnvRow label="Độ ẩm" value={`${env.humidityMinPct} – ${env.humidityMaxPct} %`} />
        <EnvRow label="Ánh sáng" value={`${fmtNum(env.lightMinLux)} – ${fmtNum(env.lightMaxLux)} lux`} last />
      </View>

      <Text style={styles.h}>6. Chỉ số sinh trưởng đo trong mỗi báo cáo kỳ</Text>
      <List items={plan.committedMetrics.map((m) => COMMITTED_METRIC_LABELS[m] ?? m)} />
      <Text style={styles.h}>7. Loại lan phù hợp (tham khảo)</Text>
      <List items={(plan.suitableSpecies ?? []).map((s) => s.name)} />
    </View>
  );
};

const EnvRow: React.FC<{ label: string; value: string; last?: boolean }> = ({ label, value, last }) => (
  <View style={[styles.envRow, last && styles.envRowLast]}>
    <Text style={styles.envLabel}>{label}</Text>
    <Text style={styles.envValue} numberOfLines={1}>
      {value}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  note: { fontSize: 11.5, fontStyle: 'italic', color: '#6B7280', lineHeight: 17 },
  h: { fontSize: 12.5, fontWeight: '700', color: '#2D3748', marginTop: 12, marginBottom: 4, lineHeight: 18 },
  body: { fontSize: 12.5, color: '#4A5568', lineHeight: 18 },
  none: { fontSize: 12.5, color: '#9CA3AF', fontStyle: 'italic' },
  list: { gap: 3 },
  li: { flexDirection: 'row', gap: 6 },
  bullet: { fontSize: 12.5, color: '#6027D2', lineHeight: 18 },
  task: { paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  taskHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 2 },
  taskName: { fontSize: 12.5, fontWeight: '700', color: '#1A202C' },
  taskRepeat: { fontSize: 12, color: '#6027D2', fontWeight: '600' },
  envBox: { borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 8, paddingHorizontal: 10 },
  envRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  envRowLast: { borderBottomWidth: 0 },
  envLabel: { fontSize: 12.5, color: '#6B7280' },
  envValue: { fontSize: 12.5, fontWeight: '700', color: '#1F2937' },
});
