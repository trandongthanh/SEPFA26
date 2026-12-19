import { periodDayRange } from '../care-reports/report-windows';
import { computeDisputeSettlement } from '../payments/settlement';
import { orderLaborTerms } from './early-return';
import {
  type FeedbackRowFact,
  laborFactsFrom,
  missesStrikeAlwaysFor,
} from './labor-facts';
import {
  assertProviderScreenAddsUp,
  assertSplitInvariants,
} from './labor-grid.invariants.testkit';
import {
  REF_STRIKE_FROM_MS,
  type RefScenario,
  mulberry32,
  randomScenario,
  referenceSettle,
} from './labor-grid.reference.testkit';

// Test đối chiếu: máy tính ngây thơ (dựng mảng ô rồi đếm, labor-grid.reference.testkit.ts) so với đường thật
// laborFactsFrom → orderLaborTerms → computeDisputeSettlement trên 10 seed × 2.000 kịch bản × 2 lúc đặt đơn (1 ms
// trước mốc 19/12 / đúng mốc — mốc qua missesStrikeAlwaysFor thật). Kịch bản có cả đơn không luật giám sát và dòng
// phản ánh còn chờ tính như không lỗi / như lỗi.
const SEEDS = [20261219, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const PER_SEED = 2_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const toJson = (sc: RefScenario) =>
  JSON.stringify(sc, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );

// Kịch bản → đầu vào hàm thật (dòng lỗi đều đã là FAULT; cây đặt mã P0..Pn-1).
function realFacts(sc: RefScenario, now: Date) {
  const plantIds = Array.from({ length: sc.plantCount }, (_, i) => `P${i}`);
  const pendingRows: FeedbackRowFact[] = sc.pending.map((row, index) => {
    const range = periodDayRange(
      sc.durationDays,
      sc.reportFrequencyDays,
      row.period,
    );
    if (!range) throw new Error(`kỳ ${row.period} không có`);
    return {
      feedbackId: `W${index}`,
      plantId: plantIds[row.plant],
      periodIndex: row.period,
      periodFromDay: range.fromDay,
      periodToDay: range.toDay,
      state: 'PENDING',
      faultAt: null,
      appealed: false,
      adminDueAt: null,
      resolvedAt: null,
    };
  });
  const rows: FeedbackRowFact[] = sc.faults.map((fault, index) => {
    const range = periodDayRange(
      sc.durationDays,
      sc.reportFrequencyDays,
      fault.period,
    );
    if (!range) throw new Error(`kỳ ${fault.period} không có`);
    return {
      feedbackId: `F${index}`,
      plantId: plantIds[fault.plant],
      periodIndex: fault.period,
      periodFromDay: range.fromDay,
      periodToDay: range.toDay,
      state: 'FAULT',
      faultAt: new Date(fault.faultAtMs),
      appealed: fault.appealed,
      adminDueAt:
        fault.adminDueAtMs === null ? null : new Date(fault.adminDueAtMs),
      resolvedAt:
        fault.resolvedAtMs === null ? null : new Date(fault.resolvedAtMs),
    };
  });
  return laborFactsFrom({
    durationDays: sc.durationDays,
    reportFrequencyDays: sc.reportFrequencyDays,
    careStartedAt: new Date(sc.careStartedAtMs),
    careDueAt: new Date(sc.careStartedAtMs + sc.durationDays * DAY_MS),
    serviceEndAt:
      sc.serviceEndAtMs === null ? null : new Date(sc.serviceEndAtMs),
    monitored: sc.monitored,
    plantIds,
    missedPeriods: sc.missedPeriods,
    missedDoorOpen: sc.missedDoorOpen,
    rows: [...rows, ...pendingRows],
    pendingAs: sc.pendingAs,
    missesStrikeAlways: missesStrikeAlwaysFor(new Date(sc.createdAtMs)),
    now,
  });
}

function realSettle(sc: RefScenario) {
  // Lúc chia = sau T (hoặc sau hạn chăm) 1 giờ — dòng nào cũng đã phán xong.
  const settleAt = new Date(
    (sc.serviceEndAtMs ?? sc.careStartedAtMs + sc.durationDays * DAY_MS) +
      HOUR_MS,
  );
  const facts = realFacts(sc, settleAt);
  const labor = orderLaborTerms({
    finalTotal: sc.finalTotal,
    durationDays: sc.durationDays,
    careStartedAt: new Date(sc.careStartedAtMs),
    serviceEndAt:
      sc.serviceEndAtMs === null ? null : new Date(sc.serviceEndAtMs),
    plantIds: facts.plantIds,
    orderGaps: facts.orderGaps,
    plantGaps: facts.plantGaps,
    faultExit: facts.faultExit,
  });
  const settlement = computeDisputeSettlement({
    packagePaid: sc.packagePaid,
    packageFeeCollected: sc.packageFeeCollected,
    finalTotal: sc.finalTotal,
    addons: sc.addons,
    pickupFee: sc.pickupFee,
    refund: labor.refund + sc.extraRefund,
    pickupFeeToCustomer:
      labor.pickupFeeToCustomer || sc.verdictPickupToCustomer,
  });
  return { settleAt, facts, labor, settlement };
}

// Phần sự việc quyết định tiền — phải đứng yên khi mở lại màn về sau (bất biến 7 ở mức thuần).
// So bằng chuỗi JSON (nhanh hơn toEqual trong vòng 40.000 lượt); lệch thì toEqual in chỗ khác.
const moneyFacts = (facts: ReturnType<typeof laborFactsFrom>) =>
  JSON.stringify({
    orderGaps: facts.orderGaps,
    plantGaps: facts.plantGaps,
    faultExit: facts.faultExit,
    reasons: facts.reasons,
    pending: facts.pending,
  });
const sameNumbers = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  toJsonValue(a) === toJsonValue(b);
const toJsonValue = (value: unknown) =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === 'bigint' ? `${inner}n` : inner,
  );

describe('lịch ô — đối chiếu máy tính ngây thơ trên 40.000 lượt (seed cố định)', () => {
  it('U, cờ qua cửa, ô ✓ từng cây, tiền công, khách / vườn / sàn khớp từng đồng; bất biến đứng vững', () => {
    const stats = {
      compared: 0,
      exit: 0,
      late: 0,
      zero: 0,
      unmonitored: 0,
      pendingFault: 0,
      pendingClear: 0,
      oldStrikeDiffers: 0,
    };
    for (const seed of SEEDS) {
      const rand = mulberry32(seed);
      for (let index = 0; index < PER_SEED; index += 1) {
        const base = randomScenario(rand);
        let newOrderMoney = '';
        for (const createdAtMs of [
          REF_STRIKE_FROM_MS,
          REF_STRIKE_FROM_MS - 1,
        ]) {
          const missesStrikeAlways = createdAtMs >= REF_STRIKE_FROM_MS;
          const sc: RefScenario = { ...base, createdAtMs };
          const ref = referenceSettle(sc);
          const { settleAt, facts, labor, settlement } = realSettle(sc);
          const real = {
            usedDays: labor.usedDays,
            faultExit: facts.faultExit,
            paidCells: labor.plants.map((plant) => plant.paidDays),
            labor: labor.used,
            perPlantLabor: labor.plants.map((plant) => plant.used),
            customer: settlement.customerRefund,
            provider: settlement.providerReceives,
            platform: settlement.platformFee,
            totalPaid: settlement.totalPaid,
          };
          const expected = {
            usedDays: ref.usedDays,
            faultExit: ref.faultExit,
            paidCells: ref.paidCells,
            labor: ref.labor,
            perPlantLabor: ref.perPlantLabor,
            customer: ref.customer,
            provider: ref.provider,
            platform: ref.platform,
            totalPaid: ref.totalPaid,
          };
          try {
            if (!sameNumbers(real, expected)) {
              expect(real).toEqual(expected);
            }
            assertSplitInvariants({
              totalPaid: settlement.totalPaid,
              customer: settlement.customerRefund,
              provider: settlement.providerReceives,
              platform: settlement.platformFee,
              finalTotal: sc.finalTotal,
              labor,
            });
            // Màn tiền vườn dựng đúng như loadProviderSettlement: công chốt − tự hoàn − hoàn tranh chấp + add-on, phí 12% đã ghi,
            // phí lấy cây mất cho khách → cộng ra đúng số vườn nhận.
            const addonAmount = sc.addons.reduce(
              (sum, a) => sum + a.amount,
              0n,
            );
            assertProviderScreenAddsUp(
              {
                serviceAmount: (
                  sc.finalTotal -
                  labor.refund -
                  sc.extraRefund +
                  addonAmount
                ).toString(),
                providerFee: settlement.providerFee.toString(),
                pickupFee: sc.pickupFee.toString(),
                pickupFeeForfeited: settlement.pickupFeeRefunded.toString(),
                providerReceives: settlement.providerReceives.toString(),
              },
              settlement.providerReceives,
            );
            // Mở lại màn sau khi chia: cùng sự việc tiền ở +0, +1 giờ, +49 giờ, +73 giờ, +40 ngày.
            const atSettle = moneyFacts(facts);
            for (const later of [
              0,
              HOUR_MS,
              49 * HOUR_MS,
              73 * HOUR_MS,
              40 * DAY_MS,
            ]) {
              const reopened = moneyFacts(
                realFacts(sc, new Date(settleAt.getTime() + later)),
              );
              if (reopened !== atSettle) {
                expect(JSON.parse(reopened)).toEqual(JSON.parse(atSettle));
              }
            }
          } catch (error) {
            throw new Error(
              `Lệch ở seed ${seed}, kịch bản #${index}, đặt đơn ${new Date(createdAtMs).toISOString()}\n` +
                `${toJson(sc)}\n${(error as Error).message}`,
            );
          }
          stats.compared += 1;
          const moneyKey = `${real.customer}:${real.provider}`;
          if (missesStrikeAlways) {
            newOrderMoney = moneyKey;
            if (!sc.monitored) stats.unmonitored += 1;
            if (sc.pending.length > 0) {
              if (sc.pendingAs === 'FAULT') stats.pendingFault += 1;
              else stats.pendingClear += 1;
            }
          } else if (moneyKey !== newOrderMoney) {
            stats.oldStrikeDiffers += 1;
          }
          if (missesStrikeAlways) {
            if (ref.faultExit) stats.exit += 1;
            if (ref.labor === 0n) stats.zero += 1;
            if (
              sc.faults.some(
                (fault) =>
                  fault.appealed &&
                  fault.resolvedAtMs !== null &&
                  fault.adminDueAtMs !== null &&
                  fault.resolvedAtMs > fault.adminDueAtMs,
              )
            ) {
              stats.late += 1;
            }
          }
        }
      }
    }
    expect(stats.compared).toBe(SEEDS.length * PER_SEED * 2);
    // In số ca để báo cáo (chạy riêng file với --silent=false).
    console.info('lịch ô — đối chiếu ngẫu nhiên', stats);
    // Tự kiểm bộ sinh: đủ ca khó (lần chạy thử: 10.832 · 7.769 · 6.280).
    expect(stats.exit).toBeGreaterThanOrEqual(1_000);
    expect(stats.late).toBeGreaterThanOrEqual(1_000);
    expect(stats.zero).toBeGreaterThanOrEqual(500);
    // Đủ ca của phần mới: đơn không luật giám sát, dòng chờ (2 cách xử), đơn trước mốc ra số khác đơn mới.
    expect(stats.unmonitored).toBeGreaterThanOrEqual(1_000);
    expect(stats.pendingFault).toBeGreaterThanOrEqual(1_000);
    expect(stats.pendingClear).toBeGreaterThanOrEqual(1_000);
    expect(stats.oldStrikeDiffers).toBeGreaterThanOrEqual(500);
  });
});
