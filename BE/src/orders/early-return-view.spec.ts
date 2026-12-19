import { type EntityManager, FindOperator } from 'typeorm';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { escrowBalance } from '../payments/escrow-balance';
import {
  buildEarlyReturnPreview,
  buildEarlyReturnView,
  buildExitPreviews,
  buildProviderFaultPreview,
  buildSettlementPreview,
} from './early-return-view';
import { AddonProposal } from './entities/addon-proposal.entity';
import type { ServiceOrder } from './entities/service-order.entity';

jest.mock('../payments/escrow-balance', () => ({ escrowBalance: jest.fn() }));

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) =>
    expected instanceof FindOperator
      ? (expected.value as unknown[]).includes(row[key])
      : row[key] === expected,
  );
}

// Đơn mẫu: 2 cây × 200.000, gói 30 ngày, phí 6% 24.000, phí lấy cây 60.000 (sổ đơn 484.000),
// khai giá 300.000, bảo đảm 3.400.000, bắt đầu chăm 08:00 01/12 (giờ Việt Nam).
const CARE_START = new Date('2026-12-01T01:00:00.000Z');
const CARE_DUE = new Date('2026-12-31T01:00:00.000Z');
// 14:00 10/12 — ngày chăm thứ 10.
const DAY_10 = new Date('2026-12-10T07:00:00.000Z');

const order = (patch: Partial<ServiceOrder> = {}) =>
  ({
    id: 'order-1',
    status: 'IN_CARE',
    finalTotal: '400000',
    provisionalTotal: '400000',
    pickupFeeSnapshot: '60000',
    durationDaysSnapshot: 30,
    careStartedAt: CARE_START,
    careDueAt: CARE_DUE,
    serviceEndAt: null,
    customerAbsentCount: 0,
    ...patch,
  }) as ServiceOrder;

const packageRow = (patch: Row = {}): Row => ({
  serviceOrderId: 'order-1',
  componentType: 'PACKAGE_PRICE',
  addonId: null,
  amount: '400000',
  customerFee: '24000',
  status: 'PAID',
  ...patch,
});

const addonRow = (patch: Row = {}): Row => ({
  serviceOrderId: 'order-1',
  componentType: 'ADD_ON',
  addonId: 'addon-1',
  amount: '100000',
  customerFee: '6000',
  status: 'PAID',
  ...patch,
});

const proposal = (patch: Row = {}): Row => ({
  id: 'addon-1',
  serviceOrderId: 'order-1',
  title: 'Thay giá thể',
  price: '100000',
  customerFee: '6000',
  status: 'PAID',
  ...patch,
});

function setup(seed: {
  components?: Row[];
  proposals?: Row[];
  balances?: Partial<Record<'ORDER' | 'SECURITY' | 'DECLARED', bigint>>;
}) {
  const components = seed.components ?? [packageRow()];
  const proposals = seed.proposals ?? [];
  const balances = {
    ORDER: 484_000n,
    SECURITY: 3_400_000n,
    DECLARED: 300_000n,
    ...seed.balances,
  };
  (escrowBalance as jest.Mock).mockImplementation(
    (_manager: unknown, _orderId: string, book: keyof typeof balances) =>
      Promise.resolve(balances[book ?? 'ORDER']),
  );
  const find = jest.fn((entity: unknown, options: { where: Row }) => {
    const rows =
      entity === PaymentComponent
        ? components
        : entity === AddonProposal
          ? proposals
          : [];
    return Promise.resolve(rows.filter((row) => matches(row, options.where)));
  });
  return { manager: { find } as unknown as EntityManager, find };
}

describe('buildEarlyReturnPreview', () => {
  it('đơn mẫu mở màn 14:00 10/12 → đúng khối contract: 10/30 · 133.333 · 266.667 · 16.000 · 282.667', async () => {
    const { manager } = setup({});
    expect(await buildEarlyReturnPreview(manager, order(), DAY_10)).toEqual({
      reason: 'CUSTOMER_EARLY',
      usedDays: 10,
      missedDaysDeducted: 0,
      paidDays: 10,
      durationDays: 30,
      usedAmount: '133333',
      refundAmount: '266667',
      feeRefund: '16000',
      pickupFeeRefunded: '0',
      customerReceives: '282667',
      customerTotalRefund: '282667',
      reasons: [],
      pendingFeedback: false,
      ifFault: null,
      feedbackExitUntil: null,
      labor: {
        usedDays: 10,
        durationDays: 30,
        plantCount: 1,
        paidPlantDays: 10,
        totalPlantDays: 30,
        usedAmount: '133333',
        autoRefund: '266667',
        pickupFeeToCustomer: false,
        plants: [
          {
            plantId: 'order-1',
            paidDays: 10,
            unpaidDays: 0,
            usedAmount: '133333',
            gaps: [],
          },
        ],
      },
      declaredDepositReturned: '300000',
      // Bấm bây giờ → hạn vườn trả 14:00 11/12.
      returnDueAt: new Date('2026-12-11T07:00:00.000Z'),
      paidAddons: [],
    });
  });

  it('bấm sau 2 giờ → 1 ngày: 13.333 / 386.667 / 23.200 / 409.867', async () => {
    const { manager } = setup({});
    const preview = await buildEarlyReturnPreview(
      manager,
      order(),
      new Date('2026-12-01T03:00:00.000Z'),
    );
    expect(preview).toMatchObject({
      usedDays: 1,
      usedAmount: '13333',
      refundAmount: '386667',
      feeRefund: '23200',
      customerReceives: '409867',
    });
  });

  it('24 giờ cuối của gói (09:00 30/12) → vẫn trả khối, hoàn "0"', async () => {
    const { manager } = setup({});
    const preview = await buildEarlyReturnPreview(
      manager,
      order(),
      new Date('2026-12-30T02:00:00.000Z'),
    );
    expect(preview).toMatchObject({
      usedDays: 30,
      usedAmount: '400000',
      refundAmount: '0',
      feeRefund: '0',
      customerReceives: '0',
    });
  });

  it('add-on đã trả mà vườn chưa làm → liệt kê ở paidAddons (giá + 6%), số xem trước không đổi', async () => {
    const { manager } = setup({
      components: [packageRow(), addonRow()],
      proposals: [proposal()],
      balances: { ORDER: 590_000n },
    });
    const preview = await buildEarlyReturnPreview(manager, order(), DAY_10);
    expect(preview?.paidAddons).toEqual([
      { addonId: 'addon-1', title: 'Thay giá thể', amount: '106000' },
    ]);
    expect(preview).toMatchObject({
      refundAmount: '266667',
      feeRefund: '16000',
      customerReceives: '282667',
    });
  });

  it('add-on vườn đã làm xong (DONE) không nằm trong paidAddons', async () => {
    const { manager } = setup({
      components: [packageRow(), addonRow()],
      proposals: [proposal({ status: 'DONE' })],
      balances: { ORDER: 590_000n },
    });
    const preview = await buildEarlyReturnPreview(manager, order(), DAY_10);
    expect(preview?.paidAddons).toEqual([]);
    expect(preview?.customerReceives).toBe('282667');
  });

  it('đơn có 1 cây bị từ chối lúc nhận (trả 600.000, chốt 400.000): chỉ tính phần do lấy sớm, ba số vẫn cộng khớp', async () => {
    const { manager } = setup({
      components: [packageRow({ amount: '600000', customerFee: '36000' })],
      balances: { ORDER: 696_000n },
    });
    const preview = await buildEarlyReturnPreview(manager, order(), DAY_10);
    // Cây bị từ chối đằng nào cũng hoàn 212.000 → không lẫn vào số lấy sớm.
    expect(preview).toMatchObject({
      usedAmount: '133333',
      refundAmount: '266667',
      feeRefund: '16000',
      customerReceives: '282667',
    });
  });

  it.each([
    ['đơn không ở IN_CARE', { status: 'RETURN_IN_PROGRESS' }, DAY_10],
    ['đã bấm lấy sớm rồi', { serviceEndAt: DAY_10 }, DAY_10],
    ['đã có lần vườn báo vắng', { customerAbsentCount: 1 }, DAY_10],
    ['đúng lúc hết hạn chăm', {}, CARE_DUE],
    ['thiếu mốc bắt đầu chăm', { careStartedAt: null }, DAY_10],
  ] as const)('%s → null', async (_name, patch, now) => {
    const { manager, find } = setup({});
    expect(
      await buildEarlyReturnPreview(
        manager,
        order(patch as Partial<ServiceOrder>),
        now,
      ),
    ).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it('1 mili-giây trước hạn chăm vẫn có khối; đọc sổ lỗi → null (không làm hỏng màn chi tiết)', async () => {
    const { manager, find } = setup({});
    expect(
      await buildEarlyReturnPreview(
        manager,
        order(),
        new Date(CARE_DUE.getTime() - 1),
      ),
    ).not.toBeNull();
    find.mockRejectedValueOnce(new Error('db'));
    expect(await buildEarlyReturnPreview(manager, order(), DAY_10)).toBeNull();
  });
});

describe('buildEarlyReturnPreview — lệch đồng hồ, tính một lần cho 2 thẻ', () => {
  it('máy chủ chậm hơn mốc bắt đầu chăm 3 ms (vừa nhận cây) → vẫn có thẻ, tính như bấm đúng lúc nhận: 1 ngày · 409.867', async () => {
    const { manager } = setup({});
    // Như EarlyReturnService.exit: T = max(now, careStartedAt) — trước đây countUsedDays ném RangeError, thẻ biến mất.
    const preview = await buildEarlyReturnPreview(
      manager,
      order(),
      new Date(CARE_START.getTime() - 3),
    );
    expect(preview).toMatchObject({
      usedDays: 1,
      usedAmount: '13333',
      customerReceives: '409867',
    });
  });

  it('buildExitPreviews: 1 lượt đọc cho cả 2 thẻ, cùng kết quả như gọi riêng từng hàm', async () => {
    const { manager, find } = setup({});
    const both = await buildExitPreviews(manager, order(), DAY_10);
    const callsOnce = find.mock.calls.length;
    find.mockClear();
    const early = await buildEarlyReturnPreview(manager, order(), DAY_10);
    const fault = await buildProviderFaultPreview(manager, order(), DAY_10);
    // Gọi riêng = 2 lượt đọc → gọi chung đọc đúng một nửa.
    expect(find.mock.calls.length).toBe(callsOnce * 2);
    expect(both).toEqual({
      earlyReturnPreview: early,
      providerFaultPreview: fault,
    });
    // Cửa "vườn có lỗi" đóng (đơn không luật giám sát) → chỉ thẻ thường.
    expect(both.earlyReturnPreview?.customerReceives).toBe('282667');
    expect(both.providerFaultPreview).toBeNull();
    // Đọc sổ lỗi → cả 2 thẻ null, không ném.
    find.mockRejectedValueOnce(new Error('db'));
    expect(await buildExitPreviews(manager, order(), DAY_10)).toEqual({
      earlyReturnPreview: null,
      providerFaultPreview: null,
    });
  });
});

describe('buildEarlyReturnView', () => {
  it('chưa bấm → null', async () => {
    const { manager, find } = setup({});
    expect(await buildEarlyReturnView(manager, order(), DAY_10)).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it('đã bấm 14:00 10/12 → đúng khối contract, số tính tại lúc bấm', async () => {
    const { manager } = setup({});
    expect(
      await buildEarlyReturnView(
        manager,
        order({ serviceEndAt: DAY_10 }),
        DAY_10,
      ),
    ).toEqual({
      requestedAt: DAY_10,
      faultExitAt: null,
      reason: 'CUSTOMER_EARLY',
      reasons: [],
      usedDays: 10,
      missedDaysDeducted: 0,
      paidDays: 10,
      durationDays: 30,
      usedAmount: '133333',
      refundAmount: '266667',
      feeRefund: '16000',
      pickupFeeRefunded: '0',
      customerReceives: '282667',
      customerTotalRefund: '282667',
      pendingFeedback: false,
      ifFault: null,
      // Đơn không có cây nào vườn nhận (object test) → cả đơn là 1 cây.
      labor: {
        usedDays: 10,
        durationDays: 30,
        plantCount: 1,
        paidPlantDays: 10,
        totalPlantDays: 30,
        usedAmount: '133333',
        autoRefund: '266667',
        pickupFeeToCustomer: false,
        plants: [
          {
            plantId: 'order-1',
            paidDays: 10,
            unpaidDays: 0,
            usedAmount: '133333',
            gaps: [],
          },
        ],
      },
    });
  });

  it('đơn đã chia tiền (dòng hoá đơn RELEASED, đơn COMPLETED) → số vẫn đứng yên', async () => {
    const { manager } = setup({
      components: [packageRow({ status: 'RELEASED' })],
      balances: { ORDER: 0n, SECURITY: 0n, DECLARED: 0n },
    });
    expect(
      await buildEarlyReturnView(
        manager,
        order({ status: 'COMPLETED', serviceEndAt: DAY_10 }),
        DAY_10,
      ),
    ).toMatchObject({
      refundAmount: '266667',
      feeRefund: '16000',
      customerReceives: '282667',
    });
  });

  it('dữ liệu lệch (có serviceEndAt mà thiếu careStartedAt) → null', async () => {
    const { manager } = setup({});
    expect(
      await buildEarlyReturnView(
        manager,
        order({ serviceEndAt: DAY_10, careStartedAt: null }),
        DAY_10,
      ),
    ).toBeNull();
  });
});

describe('buildSettlementPreview', () => {
  it('đơn khách đã bấm lấy sớm ngày 10: khách 282.667 · vườn 177.333 · nền tảng 24.000', async () => {
    const { manager } = setup({});
    expect(
      await buildSettlementPreview(
        manager,
        order({ serviceEndAt: DAY_10 }),
        new Date('2026-12-14T02:00:00.000Z'),
      ),
    ).toEqual({
      customerReceives: '282667',
      providerReceives: '177333',
      platformFee: '24000',
      declaredDepositReturned: '300000',
      securityDepositReturned: '3400000',
      pendingFeedback: false,
    });
  });

  it('đơn thường bỏ cây: khách 0 · vườn 412.000 · nền tảng 72.000', async () => {
    const { manager } = setup({});
    expect(await buildSettlementPreview(manager, order(), new Date())).toEqual({
      customerReceives: '0',
      providerReceives: '412000',
      platformFee: '72000',
      declaredDepositReturned: '300000',
      securityDepositReturned: '3400000',
      pendingFeedback: false,
    });
  });

  it('add-on đã trả chưa làm → hoàn trọn 106.000 cho khách, vườn và nền tảng không đổi; tổng = sổ đơn', async () => {
    const { manager } = setup({
      components: [packageRow(), addonRow()],
      proposals: [proposal()],
      balances: { ORDER: 590_000n },
    });
    const preview = await buildSettlementPreview(manager, order(), new Date());
    expect(preview).toMatchObject({
      customerReceives: '106000',
      providerReceives: '412000',
      platformFee: '72000',
    });
    expect(
      BigInt(preview!.customerReceives) +
        BigInt(preview!.providerReceives) +
        BigInt(preview!.platformFee),
    ).toBe(590_000n);
  });

  it('add-on vườn đã làm xong → tính công cho vườn: vườn 500.000 · nền tảng 90.000', async () => {
    const { manager } = setup({
      components: [packageRow(), addonRow()],
      proposals: [proposal({ status: 'DONE' })],
      balances: { ORDER: 590_000n },
    });
    expect(
      await buildSettlementPreview(manager, order(), new Date()),
    ).toMatchObject({
      customerReceives: '0',
      providerReceives: '500000',
      platformFee: '90000',
    });
  });

  it('đơn đã COMPLETED / sổ đơn không đủ tiền → null', async () => {
    const done = setup({});
    expect(
      await buildSettlementPreview(
        done.manager,
        order({ status: 'COMPLETED' }),
        new Date(),
      ),
    ).toBeNull();
    const short = setup({ balances: { ORDER: 483_999n } });
    expect(
      await buildSettlementPreview(short.manager, order(), new Date()),
    ).toBeNull();
  });
});
