import React from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { OrderItem } from '../../services/orderService';
import { formatDateTime, formatVnd, toNumber } from './orderMoney';

/**
 * Tên + lý do của một lệnh chi trả về khách, theo loại lệnh (BE Disbursement.type) và tình huống của đơn,
 * để khách biết LanCare chuyển khoản này vì sao.
 */
export function describeDisbursement(type: string, order: OrderItem): { title: string; reason: string } {
  const disputed = !!order.dispute;
  switch (type) {
    case 'REFUND':
      if (disputed) return { title: 'Hoàn tiền dịch vụ', reason: 'Theo kết quả tranh chấp · đã gồm phí 6%' };
      if (order.earlyReturn?.reason === 'PROVIDER_FAULT')
        return { title: 'Hoàn tiền dịch vụ', reason: 'Phần công không trả vườn và phí lấy cây (vườn vi phạm) · đã gồm phí 6%' };
      if (order.earlyReturn) return { title: 'Hoàn tiền dịch vụ', reason: 'Phần công chưa dùng khi bạn lấy cây về sớm · đã gồm phí 6%' };
      return { title: 'Hoàn tiền dịch vụ', reason: 'Cây vườn không nhận hoặc đơn bị huỷ · đã gồm phí 6%' };
    case 'COMPENSATION':
      return { title: 'Tiền đền giá trị cây', reason: 'Theo kết quả tranh chấp: cây hư hại / chết khi trả' };
    case 'DECLARED_RETURN':
      return { title: 'Trả lại tiền bảo đảm khai giá', reason: 'Tiền bạn nộp kèm lúc thanh toán đơn' };
    case 'OVERPAY_RETURN':
      return { title: 'Trả lại tiền chuyển dư', reason: 'Bạn chuyển nhiều hơn số cần trả' };
    default:
      return { title: 'Khoản hoàn', reason: '' };
  }
}

interface Props {
  order: OrderItem;
}

/**
 * Khối "Quyết toán đơn" — đọc nguyên `settlement` BE trả trong chi tiết đơn (payments/customer-settlement.ts),
 * không tính lại. BE trả null khi chưa có hoá đơn (chưa đủ 2 chữ ký) → ẩn.
 */
// Khối có hiện không. settlement.customerTotal chỉ là số PHẢI trả (BE trả cả với đơn huỷ trước khi trả),
// nên "đã trả" đọc từ `paidAt` của BE: có → đã trả; chưa có mà đang chờ thanh toán → "Cần thanh toán"; còn lại ẩn.
export const isSettlementShown = (order: OrderItem): boolean => {
  if (!order.settlement) return false;
  return !!order.paidAt || order.status === 'AWAITING_PAYMENT';
};

export const SettlementCard: React.FC<Props> = ({ order }) => {
  const s = order.settlement;
  if (!s || !isSettlementShown(order)) return null;

  const awaitingPayment = !order.paidAt;

  const payRows: Array<[string, string]> = [
    ['Giá gói', s.packageAmount],
    ['Phí dịch vụ 6%', s.customerFee],
    ['Phí lấy cây', s.pickupFee],
  ];
  if (toNumber(s.addonAmount) > 0) payRows.push(['Dịch vụ thêm', s.addonAmount]);
  if (toNumber(s.declaredDeposit) > 0) payRows.push(['Tiền bảo đảm khai giá', s.declaredDeposit]);

  const backRows: Array<[string, string]> = [];
  // Chấm dứt do vườn vi phạm: refundAmount của BE đã gồm phí lấy cây hoàn về khách (BE f7549c2).
  if (toNumber(s.refundAmount) > 0)
    backRows.push([
      order.earlyReturn?.reason === 'PROVIDER_FAULT' ? 'Tiền hoàn (gồm 6% và phí lấy cây)' : 'Tiền hoàn (đã gồm 6%)',
      s.refundAmount,
    ]);
  if (toNumber(s.compensationAmount) > 0) backRows.push(['Tiền đền giá trị cây', s.compensationAmount]);
  if (toNumber(s.declaredDepositReturned) > 0)
    backRows.push(['Tiền bảo đảm khai giá đã trả lại', s.declaredDepositReturned]);
  const backTotal = backRows.reduce((sum, [, v]) => sum + toNumber(v), 0);
  const forfeited = toNumber(s.declaredDepositForfeited);
  // Chuyển dư: tiền thừa so với số phải trả, LanCare trả lại ngay khi tiền về (không chờ hết đơn).
  // Không nằm trong "Tổng đã trả" nên hiện riêng, không cộng vào "Tổng nhận lại".
  const overpay = toNumber(s.overpayReturned);
  // Lệnh chi trả về khách (BE customerDisbursements); lệnh đã huỷ không hiện.
  const disbursements = (order.customerDisbursements ?? []).filter((d) => d.status !== 'CANCELLED');
  const pendingCount = disbursements.filter((d) => d.status !== 'PAID').length;

  return (
    <View style={styles.card}>
      <View style={styles.titleRow}>
        <Ionicons name="receipt-outline" size={18} color="#6027D2" />
        <Text style={styles.title}>Quyết toán đơn</Text>
      </View>

      <Text style={styles.sub}>{awaitingPayment ? 'Cần thanh toán' : 'Bạn đã trả'}</Text>
      {payRows.map(([label, value]) => (
        <View key={label} style={styles.row}>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.value}>{formatVnd(value)}</Text>
        </View>
      ))}
      <View style={[styles.row, styles.totalRow]}>
        <Text style={styles.totalLabel}>{awaitingPayment ? 'Tổng cần thanh toán' : 'Tổng đã trả'}</Text>
        <Text style={styles.totalValue}>{formatVnd(s.customerTotal)}</Text>
      </View>

      {overpay > 0 && (
        <View style={styles.overpayBox}>
          <View style={styles.row}>
            <Text style={[styles.label, { color: '#1E40AF', flex: 1 }]}>Tiền chuyển dư đã trả lại</Text>
            <Text style={[styles.value, { color: '#1E40AF' }]}>{formatVnd(overpay)}</Text>
          </View>
          <Text style={styles.overpayNote}>
            Bạn đã chuyển nhiều hơn số cần trả. LanCare trả lại phần dư vào tài khoản ngân hàng trong hồ sơ của bạn.
          </Text>
        </View>
      )}

      {!awaitingPayment &&
        (backRows.length > 0 ? (
          <>
            <Text style={[styles.sub, { marginTop: 12 }]}>Bạn nhận lại</Text>
            {backRows.map(([label, value]) => (
              <View key={label} style={styles.row}>
                <Text style={styles.label}>{label}</Text>
                <Text style={[styles.value, { color: '#15803D' }]}>{formatVnd(value)}</Text>
              </View>
            ))}
            <View style={[styles.row, styles.totalRow]}>
              <Text style={styles.totalLabel}>Tổng nhận lại</Text>
              <Text style={[styles.totalValue, { color: '#15803D' }]}>{formatVnd(backTotal)}</Text>
            </View>
          </>
        ) : (
          <Text style={styles.note}>Chưa có khoản nào được hoàn. Phần này cập nhật khi đơn kết thúc.</Text>
        ))}

      {disbursements.length > 0 && (
        <View style={styles.disbBox}>
          <View style={[styles.row, { alignItems: 'center' }]}>
            <Text style={styles.disbBoxTitle}>Khoản hoàn cho bạn</Text>
            <Text style={[styles.disbSummary, pendingCount > 0 ? styles.disbSummaryWait : styles.disbSummaryPaid]}>
              {pendingCount > 0 ? `Còn ${pendingCount} khoản đang chờ chuyển` : 'Đã chuyển hết'}
            </Text>
          </View>
          {disbursements.map((d) => {
            const isPaid = d.status === 'PAID';
            const { title, reason } = describeDisbursement(d.type, order);
            return (
              <View key={d.id} style={styles.disbRow}>
                <View style={styles.row}>
                  <Text style={[styles.disbTypeLabel, { flex: 1 }]}>{title}</Text>
                  <Text style={styles.disbAmountText}>{formatVnd(d.amount)}</Text>
                </View>
                {!!reason && <Text style={styles.disbReason}>{reason}</Text>}
                <View style={styles.disbStatusRow}>
                  <Ionicons
                    name={isPaid ? 'checkmark-circle' : 'time-outline'}
                    size={13}
                    color={isPaid ? '#059669' : '#D97706'}
                  />
                  <Text style={[styles.disbStatusText, { color: isPaid ? '#059669' : '#D97706' }]}>
                    {isPaid ? `Đã chuyển lúc ${formatDateTime(d.paidAt)}` : 'Đang chờ chuyển'}
                  </Text>
                  {isPaid && !!d.receiptUrl && (
                    <TouchableOpacity onPress={() => Linking.openURL(d.receiptUrl as string)} hitSlop={8}>
                      <Text style={styles.receiptLink}>Xem biên lai</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          })}
        </View>
      )}

      {forfeited > 0 && (
        <View style={[styles.row, { marginTop: 8 }]}>
          <Text style={[styles.label, { color: '#C2410C', flex: 1 }]}>Tiền bảo đảm khai giá chuyển cho vườn</Text>
          <Text style={[styles.value, { color: '#C2410C' }]}>{formatVnd(forfeited)}</Text>
        </View>
      )}

      <Text style={styles.note}>Số đọc từ hoá đơn và sổ ký quỹ của hệ thống.</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#EDF2F7',
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  title: { fontSize: 15, fontWeight: '700', color: '#1A202C' },
  sub: {
    fontSize: 11,
    fontWeight: '700',
    color: '#718096',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginTop: 4,
    marginBottom: 2,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 10, marginVertical: 3 },
  label: { fontSize: 13, color: '#718096' },
  value: { fontSize: 13, fontWeight: '600', color: '#2D3748' },
  totalRow: { borderTopWidth: 1, borderTopColor: '#EDF2F7', paddingTop: 8, marginTop: 6 },
  totalLabel: { fontSize: 14, fontWeight: '700', color: '#1A202C' },
  totalValue: { fontSize: 14, fontWeight: '700', color: '#6027D2' },
  note: { fontSize: 11, color: '#718096', marginTop: 8, lineHeight: 16 },
  overpayBox: {
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  overpayNote: { fontSize: 11, color: '#1E3A8A', lineHeight: 16, marginTop: 2 },
  disbBox: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginTop: 10,
    gap: 6,
  },
  disbBoxTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#166534',
    marginBottom: 2,
  },
  disbSummary: {
    fontSize: 11,
    fontWeight: '700',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  disbSummaryWait: { backgroundColor: '#FFF7E6', color: '#B45309' },
  disbSummaryPaid: { backgroundColor: '#DCFCE7', color: '#047857' },
  disbReason: { fontSize: 11, color: '#64748B', marginTop: 1, lineHeight: 15 },
  receiptLink: { fontSize: 11, fontWeight: '700', color: '#6027D2', textDecorationLine: 'underline', marginLeft: 6 },
  disbNote: { fontSize: 10.5, color: '#64748B', marginTop: 2 },
  disbRow: {
    paddingVertical: 4,
    borderTopWidth: 1,
    borderTopColor: '#DCFCE7',
  },
  disbTypeLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1E293B',
  },
  disbAmountText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#059669',
  },
  disbStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  disbStatusText: {
    fontSize: 11,
    fontWeight: '500',
  },
});
