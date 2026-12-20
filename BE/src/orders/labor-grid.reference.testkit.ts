// Đuôi `.testkit.ts`: tsconfig.build.json loại khỏi bản build (không lọt vào dist), jest vẫn import được.
// Máy tính đối chiếu — CHỈ dùng trong test. Cố ý viết ngây thơ: dựng mảng ô thật rồi đếm từng ô.
// KHÔNG import hàm thật nào (countUsedDays, periodDayRange, unionDayCount, feedbackGap, laborFactsFrom,
// computeDisputeSettlement) — hai cách viết độc lập mà ra cùng số thì mới đáng tin.
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface RefFault {
  // Chỉ số cây 0..plantCount-1.
  plant: number;
  // Kỳ bị phản ánh (1..số kỳ).
  period: number;
  // F — lúc dòng thành lỗi vườn.
  faultAtMs: number;
  appealed: boolean;
  adminDueAtMs: number | null;
  resolvedAtMs: number | null;
}

// Dòng phản ánh còn chờ (chờ vườn trả lời / chờ Admin), không kháng, không hạn Admin.
export interface RefPending {
  plant: number;
  period: number;
}

// Mốc luật "bỏ 1 kỳ → gạch ở mọi đơn" viết lại độc lập (không import hằng thật): 11:20 19/12/2026 giờ VN.
export const REF_STRIKE_FROM_MS = Date.UTC(2026, 11, 19, 4, 20, 0, 0);

export interface RefScenario {
  plantCount: number;
  durationDays: number;
  reportFrequencyDays: number;
  careStartedAtMs: number;
  // T — lúc khách bấm lấy về; null = chăm đủ gói.
  serviceEndAtMs: number | null;
  // Kỳ bỏ lỡ báo cáo (care_report_misses.period_index).
  missedPeriods: number[];
  // Lúc bấm, chuỗi kỳ bỏ lỡ liên tiếp đã đủ 6 ngày (cửa mở do bỏ báo cáo).
  missedDoorOpen: boolean;
  faults: RefFault[];
  // Công chốt (chưa gồm add-on, phí).
  finalTotal: bigint;
  // Giá gói khách đã trả (≥ finalTotal; phần chênh = cây bị từ chối / khách giữ lại).
  packagePaid: bigint;
  // Phí 6% của gói đã thu.
  packageFeeCollected: bigint;
  pickupFee: bigint;
  // Add-on đã làm xong: giá + phí 6% đã thu của từng cái.
  addons: Array<{ amount: bigint; customerFee: bigint }>;
  // Hoàn thêm do tranh chấp (không có = 0n).
  extraRefund: bigint;
  // Admin phán ≥ 1 cây lỗi trong tranh chấp của đơn dừng sớm.
  verdictPickupToCustomer: boolean;
  // Lúc đặt đơn: từ REF_STRIKE_FROM_MS kỳ bỏ lỡ luôn gạch ô; trước đó chỉ gạch khi lấy về qua cửa.
  createdAtMs: number;
  // Đơn có luật giám sát — không có thì kỳ bỏ lỡ không gạch ô nào.
  monitored: boolean;
  // Dòng còn chờ + cách xử khi tính: NOT_FAULT = như không lỗi · FAULT = như lỗi, F ở vô cùng.
  pending: RefPending[];
  pendingAs: 'NOT_FAULT' | 'FAULT';
}

export interface RefResult {
  usedDays: number;
  // grid[cây][ngày − 1]: true = ô được trả công.
  grid: boolean[][];
  paidCells: number[];
  faultExit: boolean;
  labor: bigint;
  perPlantLabor: bigint[];
  customer: bigint;
  provider: bigint;
  platform: bigint;
  totalPaid: bigint;
}

function halfUp(amount: bigint, percent: bigint): bigint {
  return (amount * percent + 50n) / 100n;
}

export function referenceSettle(sc: RefScenario): RefResult {
  const n = sc.plantCount;
  const D = sc.durationDays;
  const T = sc.serviceEndAtMs;
  const careDueAtMs = sc.careStartedAtMs + D * DAY_MS;

  // 1. Ngày đã chăm: đếm từng khối 24 giờ ĐÃ BẮT ĐẦU trước T (đúng mốc tròn chưa sang ngày mới), 1..D.
  let usedDays = D;
  if (T !== null) {
    usedDays = 1;
    while (usedDays < D && sc.careStartedAtMs + usedDays * DAY_MS < T) {
      usedDays += 1;
    }
  }

  // 2. Dựng lịch ô: ngày đã chăm = ✓, ngày chưa chăm = không tính.
  const grid: boolean[][] = [];
  for (let p = 0; p < n; p += 1) {
    const row: boolean[] = [];
    for (let day = 1; day <= D; day += 1) {
      row.push(day <= usedDays);
    }
    grid.push(row);
  }

  // 3. Ngày báo cáo từng kỳ: tần suất, 2 × tần suất, …; kỳ cuối luôn là ngày cuối gói.
  const reportDays: number[] = [];
  for (
    let day = sc.reportFrequencyDays;
    day < D;
    day += sc.reportFrequencyDays
  ) {
    reportDays.push(day);
  }
  reportDays.push(D);
  const firstDay = (period: number) =>
    period === 1 ? 1 : reportDays[period - 2] + 1;
  const lastDay = (period: number) => reportDays[period - 1];

  // 4. Lấy về qua cửa "vườn có lỗi"? Dòng chờ coi như lỗi: F ở vô cùng → chỉ cần T trước hạn chăm.
  const inRight = (fault: RefFault) =>
    T !== null && T < careDueAtMs && T <= fault.faultAtMs + 48 * HOUR_MS;
  const pendingFaults = sc.pendingAs === 'FAULT' ? sc.pending : [];
  const pendingInRight = T !== null && T < careDueAtMs;
  const faultExit =
    T !== null &&
    (sc.missedDoorOpen ||
      sc.faults.some(inRight) ||
      (pendingFaults.length > 0 && pendingInRight));

  // 5. Kỳ bỏ lỡ báo cáo → gạch ô của MỌI cây (đơn có luật giám sát; đơn trước mốc chỉ khi qua cửa).
  const strikesAlways = sc.createdAtMs >= REF_STRIKE_FROM_MS;
  if (sc.monitored && (strikesAlways || faultExit)) {
    for (const period of sc.missedPeriods) {
      for (let p = 0; p < n; p += 1) {
        for (let day = firstDay(period); day <= lastDay(period); day += 1) {
          grid[p][day - 1] = false;
        }
      }
    }
  }

  // 6. Phản ánh thành lỗi vườn → gạch ô của ĐÚNG cây đó.
  for (const fault of sc.faults) {
    let last = lastDay(fault.period);
    if (inRight(fault)) {
      last = D;
      const ruledLate =
        fault.appealed &&
        fault.resolvedAtMs !== null &&
        fault.adminDueAtMs !== null &&
        fault.resolvedAtMs > fault.adminDueAtMs;
      if (ruledLate && fault.adminDueAtMs !== null) {
        let capDay = 1;
        while (
          capDay < D &&
          sc.careStartedAtMs + capDay * DAY_MS < fault.adminDueAtMs
        ) {
          capDay += 1;
        }
        last = Math.max(lastDay(fault.period), capDay);
      }
    }
    for (let day = firstDay(fault.period); day <= Math.min(last, D); day += 1) {
      grid[fault.plant][day - 1] = false;
    }
  }

  // 6b. Dòng chờ coi như lỗi → gạch dài s..U khi T trước hạn chăm, ngược lại gạch ngắn s..e.
  for (const row of pendingFaults) {
    const last = pendingInRight ? D : lastDay(row.period);
    for (let day = firstDay(row.period); day <= Math.min(last, D); day += 1) {
      grid[row.plant][day - 1] = false;
    }
  }

  // 7. Đếm ô ✓ rồi mới nhân tiền (một phép chia lấy phần nguyên trên tổng).
  const paidCells = grid.map((row) => row.filter((cell) => cell).length);
  const allCells = BigInt(D * n);
  const totalPaidCells = paidCells.reduce((sum, cells) => sum + cells, 0);
  const labor = (sc.finalTotal * BigInt(totalPaidCells)) / allCells;
  const perPlantLabor = paidCells.map(
    (cells) => (sc.finalTotal * BigInt(cells)) / allCells,
  );

  // 8. Chia ba bên.
  const addonTotal = sc.addons.reduce((sum, a) => sum + a.amount, 0n);
  const addonFees = sc.addons.reduce((sum, a) => sum + a.customerFee, 0n);
  const refund = sc.finalTotal - labor + sc.extraRefund;
  const refundBase = sc.packagePaid - sc.finalTotal + refund;
  const feeCollected = sc.packageFeeCollected + addonFees;
  let feeBack = halfUp(refundBase, 6n);
  if (feeBack > feeCollected) {
    feeBack = feeCollected;
  }
  const pickupToCustomer =
    faultExit || sc.verdictPickupToCustomer ? sc.pickupFee : 0n;
  const customer = refundBase + feeBack + pickupToCustomer;
  const kept = sc.finalTotal + addonTotal - refund;
  const providerFee =
    refund === 0n
      ? sc.addons.reduce(
          (sum, a) => sum + halfUp(a.amount, 12n),
          halfUp(sc.finalTotal, 12n),
        )
      : halfUp(kept, 12n);
  const provider = kept - providerFee + sc.pickupFee - pickupToCustomer;
  const totalPaid =
    sc.packagePaid +
    sc.packageFeeCollected +
    sc.pickupFee +
    addonTotal +
    addonFees;
  return {
    usedDays,
    grid,
    paidCells,
    faultExit,
    labor,
    perPlantLabor,
    customer,
    provider,
    platform: totalPaid - customer - provider,
    totalPaid,
  };
}

// ----- Bộ sinh kịch bản ngẫu nhiên có seed cố định (không cần thư viện) -----
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomScenario(rand: () => number): RefScenario {
  const int = (min: number, max: number) =>
    min + Math.floor(rand() * (max - min + 1));
  const pick = <V>(values: readonly V[]): V =>
    values[int(0, values.length - 1)];
  const plantCount = int(1, 5);
  const durationDays = pick([7, 14, 30, 60, 90]);
  const reportFrequencyDays = int(1, Math.min(10, durationDays));
  const periodCount = Math.ceil(durationDays / reportFrequencyDays);
  // 00:00 01/12/2026 giờ VN + phút ngẫu nhiên trong ngày (cả trước và sau 12:00 trưa).
  const careStartedAtMs =
    Date.UTC(2026, 10, 30, 17, 0, 0) + int(0, 1439) * 60_000;
  let serviceEndAtMs: number | null = null;
  if (rand() < 0.8) {
    serviceEndAtMs = careStartedAtMs + int(0, (durationDays + 3) * DAY_MS);
    if (rand() < 0.25) {
      // Đúng mốc tròn ngày, lệch −1 / 0 / +1 mili-giây.
      serviceEndAtMs = Math.max(
        careStartedAtMs,
        careStartedAtMs + int(0, durationDays + 1) * DAY_MS + pick([-1, 0, 1]),
      );
    }
  }
  const missedPeriods: number[] = [];
  for (let period = 1; period <= periodCount; period += 1) {
    if (rand() < 0.2) {
      missedPeriods.push(period);
    }
  }
  const faults: RefFault[] = [];
  const faultCount = int(0, 3);
  for (let i = 0; i < faultCount; i += 1) {
    let faultAtMs = careStartedAtMs + int(0, (durationDays + 6) * DAY_MS);
    if (serviceEndAtMs !== null && rand() < 0.35) {
      // Sát mốc 48 giờ: T = F + 48 giờ lệch −1 / 0 / +1 mili-giây.
      faultAtMs = serviceEndAtMs - 48 * HOUR_MS + pick([-1, 0, 1]);
    }
    const appealed = rand() < 0.5;
    faults.push({
      plant: int(0, plantCount - 1),
      period: int(1, periodCount),
      faultAtMs,
      appealed,
      // Kháng: hạn Admin nằm trước hoặc sau lúc phán (phán trễ / đúng hạn).
      adminDueAtMs: appealed
        ? Math.max(careStartedAtMs, faultAtMs + int(-6 * DAY_MS, 3 * DAY_MS))
        : null,
      resolvedAtMs: appealed ? faultAtMs : null,
    });
  }
  const finalTotal = BigInt(
    pick([400_000, 300_000, 200_000, 600_000, 123_457, 999_999, 1, 0]),
  );
  const rejected = BigInt(pick([0, 0, 200_000, 150_000]));
  const packagePaid = finalTotal + rejected;
  const addons =
    rand() < 0.3 ? [{ amount: 100_000n, customerFee: 6_000n }] : [];
  return {
    plantCount,
    durationDays,
    reportFrequencyDays,
    careStartedAtMs,
    serviceEndAtMs,
    missedPeriods,
    missedDoorOpen: serviceEndAtMs !== null && rand() < 0.3,
    faults,
    finalTotal,
    packagePaid,
    packageFeeCollected: halfUp(packagePaid, 6n),
    pickupFee: BigInt(pick([60_000, 0, 35_000])),
    addons,
    extraRefund: 0n,
    verdictPickupToCustomer: false,
    // Nơi gọi chạy cả đơn trước mốc lẫn từ mốc (ghi đè createdAtMs).
    createdAtMs: REF_STRIKE_FROM_MS,
    monitored: rand() < 0.85,
    pending: Array.from({ length: pick([0, 0, 1, 2]) }, () => ({
      plant: int(0, plantCount - 1),
      period: int(1, periodCount),
    })),
    pendingAs: pick(['NOT_FAULT', 'FAULT'] as const),
  };
}
