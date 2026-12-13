import React, { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiClient } from '../config/api';
import { CARE_TASK_LABELS, CARE_TASK_STYLE, PackageCareCalendar } from '../types/carePlan';

/** Lịch chăm dự kiến của 1 gói đang bán (GET /providers/packages/:packageId/care-calendar, công khai). */
export const CareCalendarSheet: React.FC<{ packageId: string | null; packageName?: string; onClose: () => void }> = ({
  packageId,
  packageName,
  onClose,
}) => {
  const [cal, setCal] = useState<PackageCareCalendar | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!packageId) return;
    setCal(null);
    setError(false);
    apiClient
      .get<PackageCareCalendar>(`/providers/packages/${packageId}/care-calendar`)
      .then((r) => setCal(r.data))
      .catch(() => setError(true));
  }, [packageId]);

  return (
    <Modal visible={!!packageId} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <View style={styles.sheet}>
          <View style={styles.head}>
            <View style={styles.flex}>
              <Text style={styles.title}>Lịch chăm dự kiến</Text>
              {packageName ? <Text style={styles.sub} numberOfLines={1}>{packageName}</Text> : null}
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="close" size={22} color="#4A5568" />
            </TouchableOpacity>
          </View>
          {error ? (
            <Text style={styles.empty}>Không tải được lịch chăm.</Text>
          ) : !cal ? (
            <ActivityIndicator color="#6027D2" style={{ marginTop: 24 }} />
          ) : !cal.configured ? (
            <Text style={styles.empty}>Vườn chưa khai lộ trình cho gói này.</Text>
          ) : (
            <FlatList
              data={cal.days}
              keyExtractor={(d) => String(d.day)}
              ListHeaderComponent={
                <View>
                  <Text style={styles.summary}>
                    {cal.durationDays} ngày · báo cáo mỗi {cal.reportFrequencyDays} ngày
                  </Text>
                  {(cal.reportRequirements ?? []).length > 0 && (
                    <View style={styles.reqBox}>
                      <Text style={styles.reqTitle}>Mỗi kỳ báo cáo có</Text>
                      {cal.reportRequirements.map((q) => (
                        <View key={q.code} style={styles.reqRow}>
                          <Ionicons name="checkmark" size={13} color={q.source === 'PACKAGE' ? '#6027D2' : '#94A3B8'} style={styles.reqIcon} />
                          <Text style={[styles.reqText, styles.flex]}>{q.label}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              }
              renderItem={({ item }) => (
                <View style={styles.row}>
                  <Text style={styles.day}>Ngày {item.day}</Text>
                  <View style={[styles.flex, styles.chips]}>
                    {item.tasks.map((t, i) => {
                      const st = CARE_TASK_STYLE[t.category];
                      return (
                        <View key={i} style={[styles.chip, { backgroundColor: st.bg }]}>
                          <Ionicons name={st.icon as any} size={12} color={st.color} />
                          <Text style={[styles.chipText, { color: st.color }]}>{CARE_TASK_LABELS[t.category]}</Text>
                        </View>
                      );
                    })}
                    {item.isReportDay && (
                      <View style={[styles.chip, styles.reportChip]}>
                        <Ionicons name="document-text-outline" size={12} color="#FFFFFF" />
                        <Text style={[styles.chipText, { color: '#FFFFFF' }]}>Báo cáo</Text>
                      </View>
                    )}
                  </View>
                </View>
              )}
              ListFooterComponent={<Text style={styles.note}>{cal.note}</Text>}
            />
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  scrim: { flex: 1, backgroundColor: 'rgba(26,32,44,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#FFFFFF', borderTopLeftRadius: 18, borderTopRightRadius: 18, height: '80%', paddingHorizontal: 16, paddingTop: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  title: { fontSize: 16, fontWeight: '700', color: '#1A202C' },
  sub: { fontSize: 12, color: '#718096' },
  summary: { fontSize: 12, color: '#718096', marginBottom: 6 },
  row: { flexDirection: 'row', gap: 10, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#EDF2F7', alignItems: 'flex-start' },
  day: { width: 62, fontSize: 13, fontWeight: '700', color: '#2D3748', paddingTop: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  chipText: { fontSize: 12, fontWeight: '600' },
  reportChip: { backgroundColor: '#6027D2' },
  empty: { textAlign: 'center', color: '#718096', marginTop: 24 },
  reqBox: { backgroundColor: '#F8F7FD', borderRadius: 10, padding: 10, marginBottom: 8, gap: 3 },
  reqTitle: { fontSize: 12.5, fontWeight: '700', color: '#2D3748', marginBottom: 2 },
  reqRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  reqIcon: { marginTop: 2 },
  reqText: { fontSize: 12, color: '#4A5568', lineHeight: 17 },
  note: { fontSize: 11.5, color: '#718096', marginVertical: 12, lineHeight: 17 },
});
