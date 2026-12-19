import request from 'supertest';
import { assertProviderScreenAddsUp } from '../../src/orders/labor-grid.invariants.testkit';
import { OrderDeadlinesService } from '../../src/orders/order-deadlines.service';
import type { AuthTestApp } from '../auth-test-app';
import type { ReturnCtx, ReturnFlow } from './return-helpers';

const API = '/api/v1';

/** Ba số chia của sổ ORDER (bảng mục 6.4 đặc tả PR2) + các kiểm tuỳ chọn. */
export interface MoneyExpected {
  customer: string;
  provider: string;
  platform: string;
  // Số xem trước chụp ngay trước khi bấm lấy về (= earlyReturn.customerReceives sau khi bấm).
  previewCustomerReceives?: string;
  // Đơn có tranh chấp đã xong: dòng "khách nhận tổng cộng" + khoản khách nhận nếu không có tranh chấp.
  disputeLine?: string;
  refundBeforeDispute?: string;
  compensation?: string;
  // Lần lấy về có được tính là qua cửa "vườn có lỗi" (fault_exit_at) + số lần bỏ đơn của vườn sau cùng.
  faultExit?: boolean;
  cancelledOrders?: number;
}

const sumOf = (rows: Record<string, any>[], type: string) =>
  rows
    .filter((row) => row.entry_type === type)
    .reduce((sum, row) => sum + BigInt(row.amount as string), 0n);

async function moneyScreens(flow: ReturnFlow, c: ReturnCtx) {
  const id = c.order.orderId;
  const customer = await flow.detail(id, c.customer.auth);
  const provider = await flow.detail(id, c.provider.auth);
  const dispute = await request(flow.http)
    .get(`${API}/orders/${id}/dispute`)
    .set(c.customer.auth);
  return {
    customer: {
      settlement: customer.settlement as unknown,
      earlyReturn: customer.earlyReturn as unknown,
      labor: customer.labor as unknown,
    },
    provider: {
      settlement: provider.settlement as unknown,
      earlyReturn: provider.earlyReturn as unknown,
      labor: provider.labor as unknown,
    },
    dispute: dispute.status === 200 ? (dispute.body as unknown) : null,
  };
}

/**
 * Bất biến tiền ở CUỐI mọi ca e2e chia tiền (đặc tả PR2 mục 6.1):
 *  1. ba sổ về 0; 2. sổ ORDER cộng đủ và ba số đúng `expected`; 3. không âm (balance_after, lệnh chi > 0);
 *  4. Σ công từng cây ≤ công cả đơn (khối `labor`); 5. xem trước = lệnh chi thật; 6. dòng "khách nhận tổng cộng"
 *  của tranh chấp = tiền thật; 7. mở lại màn (sau 1 lượt bộ quét) không đổi số; 8. fault_exit_at khớp 60.000;
 *  9. màn tiền vườn (GET đơn của vườn → settlement) cộng ra đúng lệnh chi:
 *     serviceAmount − providerFee + pickupFee − pickupFeeForfeited = providerReceives = Σ lệnh chi PAYOUT
 *     (đơn có tranh chấp hoàn công: trừ thêm disputes.refund_amount — màn chưa trừ khoản này, xem báo cáo PR2).
 */
export async function expectMoneyInvariants(
  ctx: AuthTestApp,
  flow: ReturnFlow,
  c: ReturnCtx,
  expected: MoneyExpected,
): Promise<void> {
  const id = c.order.orderId;
  // 1. Ba sổ về 0.
  await flow.expectAllBooksZero(id);

  // 2. Cộng đủ: Σ DEPOSIT = Σ REFUND + PLATFORM_FEE + PAYOUT (+ OVERPAY_RETURN).
  const ledger = await flow.ledger(id, 'ORDER');
  const deposit = sumOf(ledger, 'DEPOSIT');
  const refund = -sumOf(ledger, 'REFUND');
  const platform = -sumOf(ledger, 'PLATFORM_FEE');
  const payout = -sumOf(ledger, 'PAYOUT');
  const overpay = -sumOf(ledger, 'OVERPAY_RETURN');
  expect(deposit).toBe(refund + platform + payout + overpay);
  expect({
    customer: refund.toString(),
    provider: payout.toString(),
    platform: platform.toString(),
  }).toEqual({
    customer: expected.customer,
    provider: expected.provider,
    platform: expected.platform,
  });

  // 9. Màn tiền vườn cộng ra đúng lệnh chi PAYOUT (và đúng bút toán PAYOUT của sổ đơn).
  const providerView = await flow.detail(id, c.provider.auth);
  const screen = providerView.settlement as {
    serviceAmount: string;
    providerFee: string;
    pickupFee: string;
    pickupFeeForfeited: string;
    providerReceives: string;
  };
  const [payoutRow] = await flow.sql(
    `SELECT COALESCE(SUM(amount), 0)::text AS sum FROM disbursements
      WHERE service_order_id = $1 AND type = 'PAYOUT'`,
    [id],
  );
  const [disputeRow] = await flow.sql(
    `SELECT COALESCE(SUM(refund_amount), 0)::text AS sum FROM disputes
      WHERE service_order_id = $1 AND status = 'RESOLVED'`,
    [id],
  );
  expect(BigInt(payoutRow.sum as string)).toBe(payout);
  assertProviderScreenAddsUp(
    screen,
    BigInt(payoutRow.sum as string),
    BigInt(disputeRow.sum as string),
  );

  // 3. Không âm: mọi balance_after của ba sổ ≥ 0, mọi lệnh chi > 0.
  const negative = await flow.sql(
    `SELECT book, entry_type, balance_after FROM escrow_ledger
      WHERE service_order_id = $1 AND balance_after < 0`,
    [id],
  );
  expect(negative).toEqual([]);
  const disbursements = await flow.sql(
    `SELECT type, amount, customer_id FROM disbursements WHERE service_order_id = $1`,
    [id],
  );
  for (const row of disbursements) {
    expect(BigInt(row.amount as string)).toBeGreaterThan(0n);
  }

  // 4. Σ công từng cây ≤ công cả đơn; chênh < số cây; mỗi cây ô ✓ + ô ✗ = U.
  const screens = await moneyScreens(flow, c);
  const labor = screens.customer.labor as {
    usedDays: number;
    usedAmount: string;
    plantCount: number;
    plants: { paidDays: number; unpaidDays: number; usedAmount: string }[];
  } | null;
  expect(labor).not.toBeNull();
  const perPlant = labor!.plants.reduce(
    (sum, plant) => sum + BigInt(plant.usedAmount),
    0n,
  );
  const used = BigInt(labor!.usedAmount);
  expect(perPlant).toBeLessThanOrEqual(used);
  expect(used - perPlant).toBeLessThan(BigInt(labor!.plantCount));
  for (const plant of labor!.plants) {
    expect(plant.paidDays + plant.unpaidDays).toBe(labor!.usedDays);
    expect(plant.paidDays).toBeGreaterThanOrEqual(0);
  }

  // 5. Xem trước = lệnh chi thật.
  const earlyReturn = screens.customer.earlyReturn as Record<
    string,
    any
  > | null;
  if (expected.previewCustomerReceives !== undefined) {
    expect(earlyReturn?.customerReceives).toBe(
      expected.previewCustomerReceives,
    );
  }
  const refundOut = disbursements
    .filter((row) => row.type === 'REFUND' && row.customer_id)
    .reduce((sum, row) => sum + BigInt(row.amount as string), 0n);
  if (expected.disputeLine === undefined) {
    if (earlyReturn) {
      expect(earlyReturn.customerTotalRefund).toBe(refund.toString());
    }
    expect(refundOut).toBe(refund);
  } else {
    // 6. Dòng "khách nhận tổng cộng" = REFUND thật − REFUND nếu không tranh chấp + tiền đền.
    const dispute = screens.dispute as Record<string, any> | null;
    expect(dispute?.customerReceives).toBe(expected.disputeLine);
    expect(
      refund -
        BigInt(expected.refundBeforeDispute ?? '0') +
        BigInt(expected.compensation ?? '0'),
    ).toBe(BigInt(expected.disputeLine));
  }

  // 7. Mở lại màn sau 1 lượt bộ quét → không đổi số.
  await ctx.app.get(OrderDeadlinesService).sweep(new Date());
  expect(await moneyScreens(flow, c)).toEqual(screens);

  // 8. fault_exit_at khác null ⇔ qua cửa; qua cửa thì phí lấy cây đã hoàn; bỏ đơn tăng 0 hoặc 1.
  const [order] = await flow.sql(
    `SELECT o.fault_exit_at, p.cancelled_order_count,
            (SELECT status FROM payment_components
              WHERE service_order_id = o.id AND component_type = 'PICKUP_FEE') AS pickup_status
       FROM service_orders o JOIN provider_profiles p ON p.id = o.provider_id
      WHERE o.id = $1`,
    [id],
  );
  if (expected.faultExit !== undefined) {
    expect(order.fault_exit_at !== null).toBe(expected.faultExit);
    if (expected.faultExit) {
      expect(order.pickup_status).toBe('REFUNDED');
    }
  }
  if (expected.cancelledOrders !== undefined) {
    expect(order.cancelled_order_count).toBe(expected.cancelledOrders);
  }
  expect([0, 1]).toContain(order.cancelled_order_count);
}
