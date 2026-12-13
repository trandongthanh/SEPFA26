import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  CARE_TASK_LABELS,
  CARE_TASK_STYLE,
  COMMITTED_METRIC_LABELS,
  PackageCarePlan,
  describeTask,
  fmtNum,
  MONITORING_COMMITMENTS,
  MONITORING_COMMITMENT_LABELS,
} from '../types/carePlan';

/** Nội dung gói chi tiết (trang vườn, Phụ lục hợp đồng). Dùng chung một cách hiện ở mọi nơi. */
export const CarePlanDetails: React.FC<{ plan: PackageCarePlan }> = ({ plan }) => {
  const env = plan.careEnvironment;
  return (
    <View style={styles.wrap}>
      <Text style={styles.h}>Lộ trình chăm sóc</Text>
      {plan.careSchedule.map((t, i) => {
        const st = CARE_TASK_STYLE[t.category];
        return (
          <View key={i} style={styles.taskRow}>
            <View style={[styles.taskIcon, { backgroundColor: st.bg }]}>
              <Ionicons name={st.icon as any} size={14} color={st.color} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.taskTitle}>
                {CARE_TASK_LABELS[t.category]} <Text style={styles.muted}>· {describeTask(t)}</Text>
              </Text>
              <Text style={styles.body}>{t.detail}</Text>
            </View>
          </View>
        );
      })}

      <List title="Gói gồm" icon="checkmark-circle" color="#16A34A" items={plan.inclusions} />
      <List title="Không gồm" icon="close-circle" color="#DC2626" items={plan.exclusions ?? []} />
      <List title="Điều kiện nhận cây" icon="shield-checkmark-outline" color="#6027D2" items={plan.acceptanceConditions} />

      <Text style={styles.h}>Môi trường cam kết</Text>
      <View style={styles.envRow}>
        <Env label="Nhiệt độ" value={`${env.tempMinC}–${env.tempMaxC} °C`} />
        <Env label="Độ ẩm" value={`${env.humidityMinPct}–${env.humidityMaxPct} %`} />
        <Env label="Ánh sáng" value={`${fmtNum(env.lightMinLux)}–${fmtNum(env.lightMaxLux)} lux`} />
      </View>

      {(plan.monitoringCommitments ?? []).length > 0 && (
        <>
          <Text style={styles.h}>Ảnh và số đo cam kết mỗi kỳ</Text>
          <Text style={styles.body}>{MONITORING_COMMITMENTS.filter((m) => plan.monitoringCommitments!.includes(m)).map((m) => MONITORING_COMMITMENT_LABELS[m]).join(' · ')}</Text>
        </>
      )}
      {plan.committedMetrics.length > 0 && (
        <>
          <Text style={styles.h}>Đo mỗi kỳ báo cáo</Text>
          <Text style={styles.body}>{plan.committedMetrics.map((m) => COMMITTED_METRIC_LABELS[m]).join(' · ')}</Text>
        </>
      )}
      {plan.suitableSpecies && plan.suitableSpecies.length > 0 && (
        <>
          <Text style={styles.h}>Loại lan phù hợp</Text>
          <Text style={styles.body}>{plan.suitableSpecies.map((s) => s.name).join(', ')}</Text>
        </>
      )}
    </View>
  );
};

const List: React.FC<{ title: string; icon: string; color: string; items: string[] }> = ({ title, icon, color, items }) =>
  items.length ? (
    <>
      <Text style={styles.h}>{title}</Text>
      {items.map((t, i) => (
        <View key={i} style={styles.li}>
          <Ionicons name={icon as any} size={15} color={color} style={styles.liIcon} />
          <Text style={[styles.body, styles.flex]}>{t}</Text>
        </View>
      ))}
    </>
  ) : null;

const Env: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <View style={styles.envBox}>
    <Text style={styles.envLabel}>{label}</Text>
    <Text style={styles.envValue} numberOfLines={1}>
      {value}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  flex: { flex: 1, minWidth: 0 },
  h: { fontSize: 13, fontWeight: '700', color: '#2D3748', marginTop: 8 },
  body: { fontSize: 13, color: '#4A5568', lineHeight: 19 },
  muted: { fontSize: 12, fontWeight: '400', color: '#718096' },
  taskRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingVertical: 4 },
  taskIcon: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  taskTitle: { fontSize: 13, fontWeight: '700', color: '#1A202C' },
  li: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  liIcon: { marginTop: 2 },
  envRow: { borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F7FAFC', paddingHorizontal: 10 },
  envBox: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: '#EDF2F7' },
  envLabel: { fontSize: 13, color: '#718096' },
  envValue: { fontSize: 13, fontWeight: '700', color: '#2D3748' },
});
