import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { LaborGap, LaborView } from '../../services/orderService';
import { formatVnd } from './orderMoney';

/**
 * Công chăm theo ngày (khối `labor`, BE 0d061a8) — tab Thông tin, dưới Chi tiết giá.
 * Mỗi cây: 1 dòng tóm tắt "✓ N kỳ được trả · ✗ N kỳ bị gạch · Đang ở kỳ k/n" + các kỳ bị gạch kèm lý do.
 * Lưới ô từng kỳ ẩn sau nút "Xem từng kỳ" để gói dài (vd 100 ngày = 34 kỳ) không kéo dài màn hình.
 * Kỳ k = ngày (k−1)·f+1 … k·f (f = số ngày giữa 2 lần báo cáo; kỳ cuối cắt theo số ngày gói).
 * `elapsedDays` = số ngày đã tới: BE tính khối này như chăm đủ gói khi khách chưa bấm lấy về, nên màn chi tiết
 * truyền số ngày tính từ lúc bắt đầu chăm (đơn đã dừng / đã xong thì = labor.usedDays).
 */

type PStatus = 'PAID' | 'MISSED_REPORT' | 'CARE_FEEDBACK_FAULT' | 'CURRENT' | 'FUTURE';
interface Period {
  k: number;
  from: number;
  to: number;
  st: PStatus;
}

function periodsOf(durationDays: number, elapsed: number, f: number, gaps: LaborGap[]): Period[] {
  const freq = Math.max(1, f);
  const n = Math.ceil(durationDays / freq);
  return Array.from({ length: n }, (_, i) => {
    const from = i * freq + 1;
    const to = Math.min((i + 1) * freq, durationDays);
    let st: PStatus;
    if (from > elapsed) st = 'FUTURE';
    else {
      const g = gaps.find((x) => x.fromDay <= Math.min(to, elapsed) && x.toDay >= from);
      st = g ? g.reason : to > elapsed ? 'CURRENT' : 'PAID';
    }
    return { k: i + 1, from, to, st };
  });
}

const RED = '#D92D20';
const ORANGE = '#F79009';
const PST: Record<PStatus, { bg: string; fg: string; bd: string; mark: string }> = {
  PAID: { bg: '#ECFDF3', fg: '#067647', bd: '#ABEFC6', mark: '✓' },
  MISSED_REPORT: { bg: '#FEF3F2', fg: '#B42318', bd: '#FECDCA', mark: '✗' },
  CARE_FEEDBACK_FAULT: { bg: '#FFFAEB', fg: '#B54708', bd: '#FEDF89', mark: '✗' },
  CURRENT: { bg: '#F5F3FF', fg: '#6027D2', bd: '#C4B5FD', mark: '•' },
  FUTURE: { bg: '#F9FAFB', fg: '#98A2B3', bd: '#EAECF0', mark: '' },
};
const isBad = (x: Period) => x.st === 'MISSED_REPORT' || x.st === 'CARE_FEEDBACK_FAULT';
const rangeText = (a: number, b: number) => (a === b ? `ngày ${a}` : `ngày ${a}–${b}`);
const badText = (x: Period) =>
  `Kỳ ${x.k} (${rangeText(x.from, x.to)}): ${x.st === 'MISSED_REPORT' ? 'vườn bỏ báo cáo' : 'phản ánh của bạn là lỗi vườn'}`;

const Chip: React.FC<{ x: Period }> = ({ x }) => {
  const c = PST[x.st];
  return (
    <View style={[s.pchip, { backgroundColor: c.bg, borderColor: c.bd }]}>
      <Text style={[s.pchipK, { color: c.fg }]} numberOfLines={1}>
        {c.mark ? `${c.mark} ` : ''}Kỳ {x.k}
      </Text>
      <Text style={[s.pchipD, { color: c.fg }]} numberOfLines={1}>
        {x.from === x.to ? x.from : `${x.from}–${x.to}`}
      </Text>
    </View>
  );
};

export const LaborCard: React.FC<{
  labor: LaborView;
  names: Record<string, string>;
  reportFrequencyDays: number;
  elapsedDays: number;
  // Đơn còn đang chăm, khách chưa bấm lấy về → số tiền là dự kiến nếu chăm đủ gói.
  ongoing: boolean;
}> = ({ labor, names, reportFrequencyDays, elapsedDays, ongoing }) => {
  const [open, setOpen] = useState(false);
  const elapsed = Math.max(0, Math.min(elapsedDays, labor.durationDays));
  const periodCount = Math.ceil(labor.durationDays / Math.max(1, reportFrequencyDays));
  const hasGap = labor.plants.some((p) => p.gaps.length > 0);
  return (
    <View style={s.card}>
      <Text style={s.title}>Công chăm theo ngày</Text>
      <View style={s.sumRow}>
        <View style={{ flex: 1 }}>
          <Text style={s.sumLabel} numberOfLines={1}>
            {ongoing ? 'Vườn được trả nếu chăm đủ gói' : 'Vườn được trả công'}
          </Text>
          <Text style={s.sumValue}>{formatVnd(labor.usedAmount)}</Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={s.sumLabel}>Ngày đã chăm</Text>
          <Text style={s.sumValue2}>
            {elapsed} / {labor.durationDays}
          </Text>
        </View>
      </View>
      {labor.plants.map((p) => {
        const ps = periodsOf(labor.durationDays, elapsed, reportFrequencyDays, p.gaps);
        const bad = ps.filter(isBad);
        const paid = ps.filter((x) => x.st === 'PAID').length;
        const cur = ps.find((x) => x.st === 'CURRENT');
        return (
          <View key={p.plantId} style={s.plant}>
            <View style={s.plantHead}>
              <Text style={s.plantName} numberOfLines={1}>
                {names[p.plantId] ?? 'Cây'}
              </Text>
              {p.unpaidDays > 0 && (
                <Text style={[s.plantMeta, { color: RED }]} numberOfLines={1}>
                  Không trả {p.unpaidDays} ngày
                </Text>
              )}
            </View>
            <View style={s.fsum}>
              <Text style={[s.fsumItem, { color: '#067647' }]} numberOfLines={1}>
                ✓ {paid} kỳ được trả
              </Text>
              {bad.length > 0 && (
                <Text style={[s.fsumItem, { color: '#B42318' }]} numberOfLines={1}>
                  ✗ {bad.length} kỳ bị gạch
                </Text>
              )}
              {cur && (
                <Text style={[s.fsumItem, { color: '#6027D2' }]} numberOfLines={1}>
                  Đang ở kỳ {cur.k}/{ps.length}
                </Text>
              )}
            </View>
            {open && (
              <View style={s.pgrid}>
                {ps.map((x) => (
                  <Chip key={x.k} x={x} />
                ))}
              </View>
            )}
            {bad.map((x) => (
              <View key={x.k} style={s.badRow}>
                <View style={[s.badDot, { backgroundColor: x.st === 'MISSED_REPORT' ? RED : ORANGE }]} />
                <Text style={s.gap} numberOfLines={1}>
                  {badText(x)}
                </Text>
              </View>
            ))}
          </View>
        );
      })}
      {!hasGap && <Text style={s.gap}>Vườn được trả đủ mọi ngày đã chăm.</Text>}
      <TouchableOpacity onPress={() => setOpen((v) => !v)} style={s.toggle} accessibilityRole="button">
        <Text style={s.toggleText} numberOfLines={1}>
          {open ? 'Thu gọn' : `Xem từng kỳ (${periodCount} kỳ)`}
        </Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color="#6027D2" />
      </TouchableOpacity>
    </View>
  );
};

const s = StyleSheet.create({
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: '#EDF2F7', gap: 12 },
  title: { fontSize: 16, fontWeight: '700', color: '#1A202C' },
  sumRow: { flexDirection: 'row', gap: 8, backgroundColor: '#FAF8FF', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#ECE7FA' },
  sumLabel: { fontSize: 12, color: '#718096' },
  sumValue: { fontSize: 18, fontWeight: '800', color: '#6027D2' },
  sumValue2: { fontSize: 18, fontWeight: '800', color: '#1A202C' },
  plant: { gap: 6 },
  plantHead: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  plantName: { flex: 1, fontSize: 14, fontWeight: '700', color: '#1A202C' },
  plantMeta: { fontSize: 12.5, color: '#4A5568', fontWeight: '600' },
  gap: { flex: 1, fontSize: 12, color: '#4A5568' },
  fsum: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 },
  fsumItem: { fontSize: 12.5, fontWeight: '600' },
  badRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  badDot: { width: 8, height: 8, borderRadius: 2 },
  pgrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pchip: { width: '18.4%', borderWidth: 1, borderRadius: 8, paddingVertical: 5, alignItems: 'center' },
  pchipK: { fontSize: 11.5, fontWeight: '700' },
  pchipD: { fontSize: 10.5, fontWeight: '500' },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#F5F3FF',
  },
  toggleText: { color: '#6027D2', fontWeight: '700', fontSize: 13.5 },
});
