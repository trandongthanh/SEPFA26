import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  EarlyReturnAddonDecision,
  EarlyReturnPreview,
  OrderItem,
  ProviderFaultPreview,
  orderService,
} from '../../services/orderService';
import { formatDateTime, formatVnd, toNumber } from './orderMoney';
import { FEEDBACK_PART_LABEL, hoursLeftText, useCareFeedbacks } from './CareFeedback';

/**
 * Khách lấy cây về sớm — khớp BE (orders/early-return.service.ts, early-return-view.ts):
 *  - Nút chỉ hiện khi chi tiết đơn có `earlyReturnPreview` (BE chỉ trả cho khách, chỉ khi bấm được:
 *    IN_CARE, chưa bấm, chưa tới hạn chăm, chưa bị báo vắng). App không tự đoán điều kiện.
 *  - Mở bảng → tải lại chi tiết để lấy số mới nhất (số tính tại lúc tải, khối 24 giờ có thể sang ngày mới).
 *  - Add-on đã trả mà vườn chưa làm (`paidAddons`): mỗi cái bắt buộc chọn KEEP / CANCEL (thiếu → 400 ADDON_DECISION_REQUIRED).
 *    CANCEL → hoàn ngay đúng số `amount`. Đề xuất đang chờ đồng ý / chờ thanh toán → BE tự đóng.
 *  - Sau khi bấm: khối `earlyReturn` (đứng yên) + hạn vườn trả `returnSchedule.returnDueAt` (24 giờ).
 * Lấy cây về vì vườn có lỗi (BE f7549c2 + 0d061a8):
 *  - Cửa mở khi vườn bỏ báo cáo kỳ liền nhau ≥ 6 ngày, hoặc phản ánh báo cáo kỳ thành lỗi vườn (còn trong 48 giờ, trước
 *    hạn chăm) → BE trả `providerFaultPreview` với `reasons` + `feedbackExitUntil`. Có khối này thì thẻ đỏ THAY thẻ lấy sớm.
 *  - Lấy về thường mà còn phản ánh chờ vườn / chờ Admin → `pendingFeedback` + `ifFault` = số nhận nếu là lỗi vườn.
 *  - POST /orders/:id/provider-fault-termination, cùng body addonDecisions; sau khi bấm `earlyReturn.reason` = PROVIDER_FAULT.
 *  - Tổng khách nhận lại = customerReceives + tiền bảo đảm khai giá trả lại — cùng một số ở bảng xác nhận, thông báo, thẻ sau khi bấm.
 */

type Decisions = Record<string, EarlyReturnAddonDecision | undefined>;

// Mã lỗi nghĩa là đơn đã đổi ở nơi khác → đóng bảng, tải lại đơn.
const STALE_CODES = [
  'PROVIDER_FAULT_NOT_REACHED',
  'PROVIDER_FAULT_NOT_SUPPORTED',
  'ADDON_DECISION_REQUIRED',
  'EARLY_RETURN_ALREADY_REQUESTED',
  'CARE_ALREADY_DUE',
  'RETURN_ABSENCE_PENDING',
  'INVALID_STATE_TRANSITION',
];

function remaining(ms: number): string {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} giờ ${m} phút` : `${m} phút`;
}

interface Props {
  order: OrderItem;
  onChanged: () => void;
}

type Kind = 'EARLY' | 'FAULT';

export const EarlyReturnSection: React.FC<Props> = ({ order, onChanged }) => {
  const [visible, setVisible] = useState(false);
  const [kind, setKind] = useState<Kind>('EARLY');
  const [opening, setOpening] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [preview, setPreview] = useState<EarlyReturnPreview | ProviderFaultPreview | null>(null);
  const [decisions, setDecisions] = useState<Decisions>({});
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const er = order.earlyReturn;
  // Lý do "phản ánh của bạn là lỗi vườn" cần tên cây + bộ phận → đọc phản ánh của đơn (chỉ khi cửa mở vì phản ánh).
  const fp = order.providerFaultPreview;
  const fbOpen = !er && !!fp?.reasons?.includes('CARE_FEEDBACK_FAULT');
  const feedbacks = useCareFeedbacks(fbOpen ? order.id : undefined, fp);

  // ----- Đã bấm lấy sớm: thẻ thông tin + hạn vườn trả -----
  if (er) {
    const fault = er.reason === 'PROVIDER_FAULT';
    const declaredBack = toNumber(order.declaredDepositTotal);
    const dueAt = order.returnSchedule?.returnDueAt ?? null;
    const returning = order.status === 'IN_CARE' || order.status === 'RETURN_IN_PROGRESS';
    const leftMs = dueAt ? new Date(dueAt).getTime() - now : null;
    const late = returning && (order.returnSchedule?.isLate || (leftMs !== null && leftMs <= 0));
    // Đang chờ chọn giờ giao lại / chờ Admin → khối khách vắng lo phần hạn (hạn trả đã dừng).
    const absent = (order.returnSchedule?.absentCount ?? order.customerAbsentCount ?? 0) > 0;
    return (
      <View style={[styles.doneCard, fault && styles.faultDone]}>
        <View style={styles.headRow}>
          <View style={[styles.iconBox, fault && styles.iconBoxFault]}>
            <Ionicons
              name={fault ? 'alert-circle-outline' : 'return-down-back-outline'}
              size={fault ? 20 : 18}
              color={fault ? DANGER : '#6027D2'}
            />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.doneTitle, fault && { color: DANGER }]}>
              {fault ? 'Bạn đã lấy cây về vì vườn có lỗi' : 'Bạn đã lấy cây về sớm'}
            </Text>
            <Text style={styles.note}>Yêu cầu lúc {formatDateTime(er.requestedAt)}</Text>
          </View>
        </View>
        <View style={styles.innerBox}>
          <Row label="Đã chăm" value={`${er.usedDays} / ${er.durationDays} ngày`} />
          {fault ? (
            <>
              {(er.missedDaysDeducted ?? 0) > 0 && (
                <Row label="Vườn bỏ báo cáo" value={`−${er.missedDaysDeducted} ngày`} danger />
              )}
              <Row label="Hoàn vì vườn có lỗi" value={formatVnd(er.customerReceives)} />
              {declaredBack > 0 && <Row label="Trả lại tiền bảo đảm khai giá" value={formatVnd(declaredBack)} />}
              <Row label="Bạn nhận lại" value={formatVnd(toNumber(er.customerReceives) + declaredBack)} total />
            </>
          ) : (
            <Row label="Được hoàn (tiền công + 6%)" value={formatVnd(er.customerReceives)} accent />
          )}
        </View>
        {!fault && er.pendingFeedback && er.ifFault && (
          <IfFaultBox amount={toNumber(er.ifFault.customerReceives) + declaredBack} />
        )}
        {returning && dueAt && !absent && (
          <View style={[styles.dueBox, late && styles.dueBoxLate]}>
            <Text style={[styles.dueTitle, late && { color: '#B42318' }]}>
              {late ? 'Nhà vườn đang trả trễ' : 'Nhà vườn trả cây'}
            </Text>
            <Text style={styles.note}>
              {late
                ? `Hạn trả là ${formatDateTime(dueAt)}. Hệ thống đã ghi nhận vườn trả trễ.`
                : `Nhà vườn sẽ mang cây tới trước ${formatDateTime(dueAt)} (còn ${remaining(leftMs ?? 0)}). Hãy có mặt ở địa chỉ nhận cây; nếu vắng, bạn sẽ phải chọn giờ giao lại.`}
            </Text>
          </View>
        )}
        <Text style={styles.note}>Tiền hoàn được chuyển khi bạn nhận lại cây và đơn hoàn tất.</Text>
      </View>
    );
  }

  // ----- Chưa bấm: chỉ hiện khi BE cho phép -----
  // Có providerFaultPreview → thẻ "vườn có lỗi" thay thẻ lấy sớm.
  const faultCard = !!order.providerFaultPreview;
  if (order.status !== 'IN_CARE' || (!faultCard && !order.earlyReturnPreview)) return null;

  const open = async (k: Kind) => {
    setOpening(true);
    try {
      // Lấy số mới nhất: số ngày tính theo khối 24 giờ tại lúc xem.
      const fresh = await orderService.getOrderDetail(order.id);
      const next = k === 'FAULT' ? fresh.providerFaultPreview : fresh.earlyReturnPreview;
      if (!next) {
        Alert.alert(
          k === 'FAULT' ? 'Không còn lấy về vì vườn có lỗi được' : 'Không còn lấy sớm được',
          'Đơn vừa thay đổi trạng thái. Màn hình sẽ tải lại.',
        );
        onChanged();
        return;
      }
      setKind(k);
      setPreview(next);
      setDecisions({});
      setVisible(true);
    } catch (err: any) {
      Alert.alert('Lỗi', err?.response?.data?.message || 'Không tải được số tiền hoàn. Vui lòng thử lại.');
    } finally {
      setOpening(false);
    }
  };

  const paidAddons = preview?.paidAddons ?? [];
  const allDecided = paidAddons.every((a) => !!decisions[a.addonId]);
  const cancelledAmount = paidAddons
    .filter((a) => decisions[a.addonId] === 'CANCEL')
    .reduce((sum, a) => sum + toNumber(a.amount), 0);

  const submit = async () => {
    if (!preview || !allDecided) return;
    setSubmitting(true);
    try {
      const body = paidAddons.map((a) => ({ addonId: a.addonId, decision: decisions[a.addonId] as EarlyReturnAddonDecision }));
      const res =
        kind === 'FAULT'
          ? await orderService.requestProviderFaultTermination(order.id, body)
          : await orderService.requestEarlyReturn(order.id, body);
      setVisible(false);
      const refunded = res.refundedAddons.reduce((sum, a) => sum + toNumber(a.amount), 0);
      let msg = `Nhà vườn sẽ trả cây trước ${formatDateTime(res.returnDueAt)}.`;
      if (res.earlyReturn)
        msg +=
          kind === 'FAULT'
            ? `\nBạn nhận lại ${formatVnd(toNumber(res.earlyReturn.customerReceives) + toNumber(preview.declaredDepositReturned))} khi nhận lại cây và đơn hoàn tất.`
            : `\nBạn được hoàn ${formatVnd(res.earlyReturn.customerReceives)} khi đơn hoàn tất.`;
      if (refunded > 0) msg += `\nĐã hoàn ngay ${formatVnd(refunded)} cho dịch vụ thêm bạn huỷ.`;
      Alert.alert(kind === 'FAULT' ? 'Đã gửi yêu cầu lấy cây về' : 'Đã gửi yêu cầu lấy cây về sớm', msg);
      onChanged();
    } catch (err: any) {
      const code = err?.response?.data?.rawCode;
      const m = err?.response?.data?.message || 'Không gửi được yêu cầu. Vui lòng thử lại.';
      Alert.alert('Lỗi', Array.isArray(m) ? m.join('\n') : m);
      if (STALE_CODES.includes(code)) {
        setVisible(false);
        onChanged();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const declared = toNumber(preview?.declaredDepositReturned);
  const total = toNumber(preview?.customerReceives) + declared;
  const pickupBack = toNumber(preview?.pickupFeeRefunded);
  const isFault = kind === 'FAULT';
  const plantName = (id: string) => (order.plants ?? []).find((p) => p.id === id)?.name ?? 'Cây';

  // Lý do cửa "vườn có lỗi" đang mở — mỗi lý do một dòng.
  const reasonLines: string[] = [];
  if (fp?.reasons?.includes('MISSED_REPORTS') || (!fp?.reasons && (fp?.missedRunDays ?? 0) > 0)) {
    reasonLines.push(`Vườn bỏ báo cáo ${fp?.missedRunDays ?? 0} ngày liền`);
  }
  if (fbOpen) {
    for (const fb of feedbacks.list) {
      for (const r of fb.plants) {
        if (r.outcome === 'FAULT' && r.exitRightUntil && new Date(r.exitRightUntil).getTime() > now) {
          reasonLines.push(
            `Phản ánh kỳ ${fb.periodIndex} · ${r.plantName ?? 'Cây'} · ${r.parts.map((p) => FEEDBACK_PART_LABEL[p]).join(', ')}`,
          );
        }
      }
    }
    if (reasonLines.length === 0 || (reasonLines.length === 1 && fp?.reasons?.includes('MISSED_REPORTS'))) {
      reasonLines.push('Phản ánh của bạn là lỗi vườn');
    }
  }
  const exitUntil = fp?.feedbackExitUntil ? new Date(fp.feedbackExitUntil).getTime() : null;
  const faultTotal = toNumber(fp?.customerReceives) + toNumber(fp?.declaredDepositReturned);

  return (
    <View style={faultCard ? styles.faultCard : styles.card}>
      {faultCard ? (
        <>
          <View style={styles.headRow}>
            <View style={[styles.iconBox, styles.iconBoxFault]}>
              <Ionicons name="alert-circle-outline" size={20} color={DANGER} />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={[styles.faultTitle, { flex: 1 }]} numberOfLines={1}>
                  Vườn có lỗi
                </Text>
                {exitUntil !== null && (
                  <View style={styles.dueChip}>
                    <Text style={styles.dueChipText} numberOfLines={1}>
                      {hoursLeftText(exitUntil)}
                    </Text>
                  </View>
                )}
              </View>
              {reasonLines.map((r) => (
                <Text key={r} style={styles.note} numberOfLines={1}>
                  • {r}
                </Text>
              ))}
            </View>
          </View>
          <View style={styles.faultMoney}>
            <Text style={styles.rowLabel} numberOfLines={1}>
              Lấy cây về ngay, bạn nhận lại
            </Text>
            <Text style={styles.faultMoneyValue}>{formatVnd(faultTotal)}</Text>
          </View>
          <TouchableOpacity
            style={styles.dangerFill}
            onPress={() => open('FAULT')}
            disabled={opening}
            activeOpacity={0.85}
            accessibilityRole="button"
          >
            {opening ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.dangerFillText} numberOfLines={1}>
                Lấy cây về vì vườn có lỗi
              </Text>
            )}
          </TouchableOpacity>
        </>
      ) : (
        <>
          <View style={{ gap: 4 }}>
            <Text style={styles.cardTitle}>Muốn nhận cây sớm hơn?</Text>
            <Text style={styles.note}>Bạn được hoàn phần công chưa dùng. Nhà vườn trả cây trong 24 giờ.</Text>
          </View>
          <TouchableOpacity style={styles.outlineBtn} onPress={() => open('EARLY')} disabled={opening} activeOpacity={0.85}>
            {opening ? (
              <ActivityIndicator size="small" color="#6027D2" />
            ) : (
              <Text style={styles.outlineBtnText}>Lấy cây về sớm</Text>
            )}
          </TouchableOpacity>
        </>
      )}

      <Modal visible={visible} transparent animationType="slide" onRequestClose={() => !submitting && setVisible(false)}>
        <View style={styles.overlay}>
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>{isFault ? 'Lấy cây về vì vườn có lỗi?' : 'Lấy cây về sớm?'}</Text>
              <TouchableOpacity onPress={() => setVisible(false)} disabled={submitting}>
                <Ionicons name="close-circle" size={24} color="#A0AEC0" />
              </TouchableOpacity>
            </View>
            {preview && (
              <ScrollView contentContainerStyle={{ gap: 12 }}>
                {isFault ? (
                  <>
                    <View style={{ gap: 6 }}>
                      <Text style={styles.groupLabel}>Số ngày</Text>
                      <View style={styles.innerBoxTinted}>
                        <Row label="Đã chăm" value={`${preview.usedDays} / ${preview.durationDays} ngày`} />
                        {preview.labor && preview.labor.plants.length > 0 ? (
                          preview.labor.plants.map((p) => (
                            <Row
                              key={p.plantId}
                              label={plantName(p.plantId)}
                              value={`trả công ${p.paidDays} ngày`}
                              danger={p.unpaidDays > 0}
                            />
                          ))
                        ) : (
                          <>
                            <Row label="Vườn bỏ báo cáo" value={`−${preview.missedDaysDeducted ?? 0} ngày`} danger />
                            <Row label="Vườn được trả công" value={`${preview.paidDays ?? 0} ngày`} />
                          </>
                        )}
                      </View>
                    </View>
                    <View style={{ gap: 6 }}>
                      <Text style={styles.groupLabel}>Bạn nhận lại</Text>
                      <View style={styles.innerBoxTinted}>
                        <Row label="Hoàn tiền công" value={formatVnd(preview.refundAmount)} />
                        <Row label="Hoàn phí dịch vụ 6%" value={formatVnd(preview.feeRefund)} />
                        {pickupBack > 0 && <Row label="Hoàn phí lấy cây" value={formatVnd(pickupBack)} />}
                        {declared > 0 && <Row label="Trả lại tiền bảo đảm khai giá" value={formatVnd(declared)} />}
                        <Row label="Tổng" value={formatVnd(total)} total />
                      </View>
                      <Text style={styles.note}>Tiền về tài khoản khi bạn nhận lại cây và đơn hoàn tất.</Text>
                    </View>
                  </>
                ) : (
                  <View style={styles.innerBoxTinted}>
                    <Row label="Đã chăm" value={`${preview.usedDays} / ${preview.durationDays} ngày`} />
                    {(preview.missedDaysDeducted ?? 0) > 0 && (
                      <Row label="Vườn bỏ báo cáo (không trả công)" value={`−${preview.missedDaysDeducted} ngày`} danger />
                    )}
                    <Row label="Hoàn tiền công" value={formatVnd(preview.refundAmount)} />
                    <Row label="Hoàn phí dịch vụ 6%" value={formatVnd(preview.feeRefund)} />
                    {declared > 0 && <Row label="Trả lại tiền bảo đảm khai giá" value={formatVnd(declared)} />}
                    <Row label="Bạn nhận lại" value={formatVnd(total)} total />
                    <Text style={styles.note}>Tiền về tài khoản của bạn khi nhận lại cây và đơn hoàn tất.</Text>
                  </View>
                )}

                {!isFault && preview.pendingFeedback && preview.ifFault && (
                  <IfFaultBox amount={toNumber(preview.ifFault.customerReceives) + declared} />
                )}

                {paidAddons.length > 0 && (
                  <View style={{ gap: 8 }}>
                    <Text style={styles.sectionLabel}>Dịch vụ thêm bạn đã trả – nhà vườn chưa làm xong</Text>
                    <Text style={styles.note}>Chọn giữ hay huỷ cho từng dịch vụ:</Text>
                    {paidAddons.map((a) => {
                      const d = decisions[a.addonId];
                      const pick = (v: EarlyReturnAddonDecision) =>
                        setDecisions((prev) => ({ ...prev, [a.addonId]: v }));
                      return (
                        <View key={a.addonId} style={styles.addonBox}>
                          <View style={styles.row}>
                            <Text style={[styles.rowValue, { flex: 1 }]}>{a.title}</Text>
                            <Text style={styles.rowValue}>{formatVnd(a.amount)}</Text>
                          </View>
                          <View style={{ flexDirection: 'row', gap: 8 }}>
                            <TouchableOpacity
                              style={[styles.choice, d === 'KEEP' && styles.choiceOn]}
                              onPress={() => pick('KEEP')}
                              accessibilityState={{ selected: d === 'KEEP' }}
                            >
                              <Text style={[styles.choiceText, d === 'KEEP' && styles.choiceTextOn]}>Giữ – vườn vẫn làm</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[styles.choice, d === 'CANCEL' && styles.choiceOn]}
                              onPress={() => pick('CANCEL')}
                              accessibilityState={{ selected: d === 'CANCEL' }}
                            >
                              <Text style={[styles.choiceText, d === 'CANCEL' && styles.choiceTextOn]}>
                                Huỷ – hoàn {formatVnd(a.amount)}
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      );
                    })}
                    {cancelledAmount > 0 && (
                      <Text style={styles.note}>Dịch vụ huỷ được hoàn ngay {formatVnd(cancelledAmount)}.</Text>
                    )}
                  </View>
                )}

                {/* Hạn 24 giờ chỉ bắt đầu khi bấm xác nhận — giờ cụ thể (res.returnDueAt) báo sau khi gửi. Mỗi ý một dòng. */}
                <View style={styles.warnBox}>
                  {(isFault
                    ? ['Vườn trả cây trong 24 giờ sau khi bạn xác nhận', 'Vườn bị ghi 1 lần bỏ đơn', 'Xác nhận xong không huỷ được']
                    : [
                        'Vườn trả cây trong 24 giờ sau khi bạn xác nhận',
                        'Báo cáo chăm sóc dừng lại',
                        'Dịch vụ thêm chưa trả tiền sẽ tự đóng',
                        'Xác nhận xong không huỷ được',
                      ]
                  ).map((t) => (
                    <Text key={t} style={styles.warnText}>
                      • {t}
                    </Text>
                  ))}
                </View>
              </ScrollView>
            )}
            <View style={styles.footer}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setVisible(false)} disabled={submitting}>
                <Text style={styles.cancelBtnText}>Để sau</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.confirmBtn,
                  isFault && { backgroundColor: DANGER },
                  (!allDecided || submitting) && { opacity: 0.5 },
                ]}
                onPress={submit}
                disabled={!allDecided || submitting}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.confirmBtnText} numberOfLines={1}>
                    {isFault ? 'Xác nhận lấy cây về' : 'Xác nhận lấy sớm'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
            {!allDecided && (
              <Text style={[styles.note, { textAlign: 'center', marginTop: 8 }]}>
                Chọn Giữ hoặc Huỷ cho mọi dịch vụ thêm để xác nhận.
              </Text>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
};

const DANGER = '#B42318';

// Lấy về thường mà phản ánh còn chờ phán: một dòng "nếu Admin phán lỗi vườn thì nhận bao nhiêu".
const IfFaultBox: React.FC<{ amount: number }> = ({ amount }) => (
  <View style={styles.ifBox}>
    <View style={styles.row}>
      <Text style={styles.ifText} numberOfLines={1}>
        Nếu phán lỗi vườn, bạn nhận
      </Text>
      <Text style={styles.ifVal}>{formatVnd(amount)}</Text>
    </View>
    <Text style={styles.ifSub}>Phản ánh đang chờ phán · gồm cả phí lấy cây</Text>
  </View>
);

const Row: React.FC<{ label: string; value: string; total?: boolean; accent?: boolean; danger?: boolean }> = ({
  label,
  value,
  total,
  accent,
  danger,
}) => (
  <View style={[styles.row, total && styles.totalRow]}>
    <Text style={total ? styles.totalLabel : styles.rowLabel}>{label}</Text>
    <Text style={total ? styles.totalValue : [styles.rowValue, accent && { color: '#6027D2' }, danger && { color: DANGER }]}>
      {value}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    gap: 12,
  },
  doneCard: {
    backgroundColor: '#FAF8FF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    gap: 12,
  },
  headRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#EEE8FD',
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneTitle: { fontSize: 15, fontWeight: '800', color: '#4E1BA8' },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#1A202C' },
  note: { fontSize: 12, color: '#4A5568', lineHeight: 17 },
  innerBox: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, gap: 6 },
  innerBoxTinted: {
    backgroundColor: '#FAF8FF',
    borderRadius: 12,
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: '#ECE7FA',
  },
  dueBox: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, gap: 4, borderWidth: 1, borderColor: '#ECE7FA' },
  dueBoxLate: { borderColor: '#FECDCA', backgroundColor: '#FEF3F2' },
  dueTitle: { fontSize: 14, fontWeight: '700', color: '#1A202C' },
  faultCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#FECDCA',
    gap: 12,
  },
  faultDone: { backgroundColor: '#FFFBFA', borderColor: '#FECDCA' },
  iconBoxFault: { backgroundColor: '#FEE4E2' },
  faultTitle: { fontSize: 15, fontWeight: '800', color: '#B42318' },
  groupLabel: { fontSize: 13, fontWeight: '700', color: '#4A5568' },
  dangerBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#B42318',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  dangerBtnText: { color: '#B42318', fontWeight: '700', fontSize: 15 },
  dangerFill: {
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: '#B42318',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  dangerFillText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  dueChip: { backgroundColor: '#FEF0C7', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  dueChipText: { color: '#B54708', fontSize: 12, fontWeight: '700' },
  faultMoney: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#FFFBFA',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#FEE4E2',
  },
  faultMoneyValue: { fontSize: 17, fontWeight: '800', color: '#B42318' },
  ifBox: { backgroundColor: '#FEF3F2', borderRadius: 10, padding: 10, gap: 2 },
  ifText: { fontSize: 13, color: '#912018', flexShrink: 1 },
  ifVal: { fontSize: 14, fontWeight: '800', color: '#B42318' },
  ifSub: { fontSize: 11.5, color: '#B42318' },
  outlineBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#6027D2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  outlineBtnText: { color: '#6027D2', fontWeight: '700', fontSize: 15 },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    maxHeight: '90%',
  },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: '#1A202C' },
  sectionLabel: { fontSize: 14, fontWeight: '700', color: '#1A202C' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  rowLabel: { fontSize: 13, color: '#718096', flexShrink: 1 },
  rowValue: { fontSize: 13, fontWeight: '600', color: '#2D3748' },
  totalRow: { borderTopWidth: 1, borderTopColor: '#E4DDF7', paddingTop: 8 },
  totalLabel: { fontSize: 14, fontWeight: '700', color: '#1A202C' },
  totalValue: { fontSize: 17, fontWeight: '800', color: '#6027D2' },
  addonBox: { borderWidth: 1, borderColor: '#ECE7FA', borderRadius: 12, padding: 12, gap: 10 },
  choice: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  choiceOn: { borderWidth: 2, borderColor: '#6027D2', backgroundColor: '#F5F3FF' },
  choiceText: { fontSize: 12.5, fontWeight: '600', color: '#4A5568', textAlign: 'center' },
  choiceTextOn: { color: '#4E1BA8', fontWeight: '700' },
  warnBox: { backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FDE68A', borderRadius: 10, padding: 10, gap: 2 },
  warnText: { fontSize: 12, color: '#78350F', lineHeight: 17 },
  footer: { flexDirection: 'row', gap: 10, marginTop: 12 },
  cancelBtn: { flex: 1, paddingVertical: 12, borderRadius: 10, backgroundColor: '#EDF2F7', alignItems: 'center' },
  cancelBtnText: { fontWeight: '700', color: '#4A5568' },
  confirmBtn: { flex: 1.4, paddingVertical: 12, borderRadius: 10, backgroundColor: '#6027D2', alignItems: 'center' },
  confirmBtnText: { fontWeight: '700', color: '#FFFFFF' },
});
