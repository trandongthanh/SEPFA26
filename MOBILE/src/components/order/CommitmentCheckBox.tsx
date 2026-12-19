import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { CommitmentCheckRow } from '../../services/careReportService';
import { MONITORING_COMMITMENT_SHORT } from '../../types/carePlan';

/**
 * Đối chiếu cam kết của gói trong 1 báo cáo kỳ (BE commitmentCheck): mỗi cây một nhóm, tên cây một dòng riêng,
 * mỗi mục một chip (✓ nền xanh / ✗ nền đỏ); nhóm "Nước tưới" (plantId = null, pH + EC) xếp cuối.
 * RISK_FLAG = ảnh cận bộ phận vườn ghi trên cờ rủi ro lúc nhận cây (BE c123795) → chip ghi thêm "· rủi ro".
 */
const OK = { fg: '#15803D', bg: '#E8F6EE' };
const BAD = { fg: '#B42318', bg: '#FEE4E2' };
const MAX_SCALE = 1.3;

// Khoảng trắng không ngắt: "Ảnh giá thể" không bị tách xuống dòng giữa chừng.
const label = (r: CommitmentCheckRow) =>
  `${MONITORING_COMMITMENT_SHORT[r.code] ?? r.code}${r.source === 'RISK_FLAG' ? ' · rủi ro' : ''}`.replace(/ /g, ' ');

export const CommitmentCheckBox: React.FC<{ rows: CommitmentCheckRow[] }> = ({ rows }) => {
  const groups = [...new Map(rows.map((r) => [r.plantId, r.plantName])).entries()]
    .map(([plantId, plantName]) => ({ plantId, name: plantName ?? 'Nước tưới', items: rows.filter((r) => r.plantId === plantId) }))
    .sort((a, b) => Number(a.plantId === null) - Number(b.plantId === null));
  const missed = rows.filter((r) => !r.met).length;
  const tone = missed === 0 ? OK : BAD;

  return (
    <View style={s.box}>
      <View style={s.head}>
        <Text style={s.title} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
          Đối chiếu cam kết của gói
        </Text>
        <View style={[s.sum, { backgroundColor: tone.bg }]}>
          <Ionicons name={missed === 0 ? 'checkmark-circle' : 'alert-circle'} size={13} color={tone.fg} />
          <Text style={[s.sumText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
            {missed === 0 ? `Đạt ${rows.length}/${rows.length}` : `Thiếu ${missed}`}
          </Text>
        </View>
      </View>

      {groups.map((g, gi) => (
        <View key={g.plantId ?? 'water'} style={[s.group, gi > 0 && s.sep]}>
          <Text style={s.name} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE}>
            {g.name}
          </Text>
          <View style={s.chips}>
            {g.items.map((r) => {
              const t = r.met ? OK : BAD;
              return (
                <View key={`${r.code}-${r.source ?? 'PACKAGE'}`} style={[s.chip, { backgroundColor: t.bg }]}>
                  <Ionicons name={r.met ? 'checkmark' : 'close'} size={12} color={t.fg} />
                  <Text style={[s.chipText, { color: t.fg }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                    {label(r)}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
};

const s = StyleSheet.create({
  box: { marginTop: 8, padding: 10, borderRadius: 12, backgroundColor: '#FAF9FE', borderWidth: 1, borderColor: '#ECE7FA', gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flexShrink: 1, fontSize: 12, fontWeight: '700', color: '#1B1530' },
  sum: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 999, flexShrink: 0 },
  sumText: { fontSize: 11, fontWeight: '700' },
  sep: { borderTopWidth: 1, borderTopColor: '#EEEAF7', paddingTop: 8 },
  group: { gap: 6 },
  name: { fontSize: 12, fontWeight: '600', color: '#4A5568' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  chipText: { fontSize: 12, fontWeight: '600' },
});
