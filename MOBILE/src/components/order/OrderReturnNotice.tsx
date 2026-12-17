import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { OrderItem } from '../../services/orderService';
import { formatDateTime } from './orderMoney';

/**
 * Nhãn + dòng nhắc chặng trả cây trên thẻ đơn ở DANH SÁCH đơn của khách. Danh sách không có các khối
 * returnSchedule / earlyReturn / abandonment như chi tiết đơn → đọc thẳng cột của đơn (BE trả đủ cột).
 * Luật khớp BE: return-schedule-view.ts (chờ Admin), return-deadlines.ts (chọn giờ trước báo vắng + 45 giờ).
 */

const HOUR_MS = 3600_000;
const CHOOSE_BY_MS = 45 * HOUR_MS; // 48 giờ − 3 giờ báo trước = mốc cuối còn bấm chọn giờ được
const RETURNING = ['IN_CARE', 'RETURN_IN_PROGRESS'];

type Tone = 'action' | 'info' | 'danger' | 'ok';

export interface ReturnNotice {
  tag: string;
  tone: Tone;
  hint: string;
  // Khách cần làm gì đó ngay → thẻ đơn viền cam nổi bật.
  needsAction: boolean;
}

export function returnNoticeOf(order: OrderItem, now = Date.now()): ReturnNotice | null {
  // Admin đã chốt "khách bỏ cây" (đơn COMPLETED).
  if (order.abandonedAt) {
    if (order.plantsCollectedAt) {
      return { tag: 'Đã lấy lại cây', tone: 'ok', hint: `Bạn đã lấy cây lúc ${formatDateTime(order.plantsCollectedAt)}`, needsAction: false };
    }
    const expired = !!order.plantHoldUntil && now > new Date(order.plantHoldUntil).getTime();
    return {
      tag: 'Không nhận lại cây',
      tone: 'danger',
      hint: expired
        ? 'Đã hết thời gian nhà vườn giữ cây – hãy liên hệ nhà vườn ngay'
        : `Nhà vườn giữ cây đến ${formatDateTime(order.plantHoldUntil)} – hãy liên hệ để lấy`,
      needsAction: !expired,
    };
  }
  if (!RETURNING.includes(order.status)) return null;

  const absent = order.customerAbsentCount ?? 0;
  if (order.status === 'IN_CARE' && (order.abandonReviewAt || absent >= 2)) {
    return { tag: `Đã vắng ${absent} lần`, tone: 'danger', hint: 'Đơn đang chờ quản trị viên xử lý – hãy liên hệ nhà vườn', needsAction: false };
  }
  if (order.status === 'IN_CARE' && absent === 1 && !order.redeliveryAt) {
    const chooseBy = order.absentReportedAt ? new Date(order.absentReportedAt).getTime() + CHOOSE_BY_MS : null;
    if (chooseBy !== null && now > chooseBy) {
      return { tag: 'Bị báo vắng', tone: 'danger', hint: 'Đã quá hạn chọn giờ giao lại – đơn sắp chuyển quản trị viên', needsAction: false };
    }
    return {
      tag: 'Bị báo vắng – chọn giờ giao lại',
      tone: 'action',
      hint: chooseBy !== null ? `Chọn giờ giao lại trước ${formatDateTime(new Date(chooseBy).toISOString())}` : 'Bấm vào đơn để chọn giờ giao lại',
      needsAction: true,
    };
  }
  if (absent === 1 && order.redeliveryAt) {
    return { tag: 'Đã vắng 1 lần', tone: 'info', hint: `Nhà vườn giao lại lúc ${formatDateTime(order.redeliveryAt)}`, needsAction: false };
  }
  if (order.serviceEndAt) {
    // Khách chấm dứt do vườn bỏ báo cáo kỳ (BE f7549c2): cột faultMissedDays khác null.
    const fault = order.faultMissedDays !== null && order.faultMissedDays !== undefined;
    return {
      tag: fault ? 'Chấm dứt do vườn vi phạm' : 'Lấy cây về sớm',
      tone: fault ? 'danger' : 'info',
      hint: order.returnDueAt ? `Nhà vườn trả cây trước ${formatDateTime(order.returnDueAt)}` : 'Nhà vườn đang chuẩn bị trả cây',
      needsAction: false,
    };
  }
  return null;
}

const TONE: Record<Tone, { tagBg: string; tagFg: string; hintBg: string; hintFg: string }> = {
  action: { tagBg: '#FEF0C7', tagFg: '#93370D', hintBg: '#FFFBEB', hintFg: '#78350F' },
  info: { tagBg: '#EDE9FE', tagFg: '#5B21B6', hintBg: '#FAF8FF', hintFg: '#4E1BA8' },
  danger: { tagBg: '#FEE4E2', tagFg: '#B42318', hintBg: '#FEF3F2', hintFg: '#7A271A' },
  ok: { tagBg: '#D1FAE5', tagFg: '#047857', hintBg: '#ECFDF5', hintFg: '#065F46' },
};

export const OrderReturnNotice: React.FC<{ notice: ReturnNotice | null }> = ({ notice }) => {
  if (!notice) return null;
  const t = TONE[notice.tone];
  return (
    <View style={styles.wrap}>
      <Text style={[styles.tag, { backgroundColor: t.tagBg, color: t.tagFg }]}>{notice.tag}</Text>
      <Text style={[styles.hint, { backgroundColor: t.hintBg, color: t.hintFg }]}>{notice.hint}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { gap: 6, marginBottom: 10 },
  tag: {
    alignSelf: 'flex-start',
    fontSize: 11,
    fontWeight: '700',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    overflow: 'hidden',
  },
  hint: {
    fontSize: 12,
    fontWeight: '600',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    overflow: 'hidden',
  },
});
