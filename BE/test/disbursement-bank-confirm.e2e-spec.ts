import request from 'supertest';
import type { App } from 'supertest/types';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import {
  OrderSeed,
  type DraftOrder,
  type OrderActor,
  type OrderProvider,
} from './orders/order-seed';

const API = '/api/v1';

type Auth = { Authorization: string };

/**
 * Giải ngân — ngân hàng tự xác nhận lệnh chi (chốt 04/12), trên Postgres thật.
 * Admin quét VietQR có mã riêng GIAINGAN… → SePay gửi webhook tiền RA → BE khớp mã + số tiền → lệnh tự PAID.
 * Ca đầu chạy trọn đơn mẫu (2 cây × 200.000, phí lấy cây 60.000 → vườn nhận 412.000); các ca lệch chèn sẵn
 * lệnh chi bằng SQL cho nhanh.
 */
describe('Giải ngân: ngân hàng tự xác nhận qua webhook tiền ra (e2e)', () => {
  let ctx: AuthTestApp;
  let http: App;
  let seed: OrderSeed;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    http = ctx.app.getHttpServer() as App;
    seed = new OrderSeed(ctx);
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  const post = (path: string, auth: Auth, body: object = {}) =>
    request(http).post(`${API}/orders/${path}`).set(auth).send(body);

  const listDisbursements = (auth: Auth, query = '') =>
    request(http).get(`${API}/admin/disbursements${query}`).set(auth);

  const markPaid = (id: string, auth: Auth, body: object) =>
    request(http)
      .post(`${API}/admin/disbursements/${id}/mark-paid`)
      .set(auth)
      .send(body);

  const query = <T>(sql: string, params: unknown[] = []) =>
    ctx.dataSource.query(sql, params) as Promise<T[]>;

  const BANK = {
    bankName: 'MBBank',
    bankAccount: '0123456789',
    bankHolder: 'VUON LAN',
    bankBin: '970422',
  };

  const setBank = (providerProfileId: string) =>
    query(
      `UPDATE provider_profiles
          SET bank_name = 'MBBank', bank_account = '0123456789', bank_holder = 'VUON LAN', bank_bin = '970422'
        WHERE id = $1`,
      [providerProfileId],
    );

  interface Ctx {
    customer: OrderActor;
    provider: OrderProvider;
    order: DraftOrder;
  }

  // Đơn mẫu đi trọn: ký → trả tiền → nhận cây → chăm → trả cây → khách xác nhận → COMPLETED.
  const toCompleted = async (): Promise<Ctx> => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider);
    const c = { customer, provider, order };
    const id = order.orderId;
    await post(`${id}/submit`, customer.auth).expect(200);
    await post(`${id}/negotiation/respond`, provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
    await post(`${id}/agreement/sign`, customer.auth).expect(200);
    await post(`${id}/agreement/sign`, provider.auth).expect(200);
    await setBank(provider.profileId);
    await seed.webhook(order.orderCode, order.amountDue).expect(200);
    await post(`${id}/handover/start`, provider.auth).expect(201);
    for (const plantId of order.plantIds) {
      await post(`${id}/handover/plants/${plantId}/assess`, provider.auth, {
        checklist: { leaf: 'xanh' },
        decision: 'ACCEPT',
        isHighRisk: false,
        photos: [{ photoUrl: 'https://example.com/in.jpg' }],
      }).expect(201);
    }
    await post(`${id}/handover/complete`, provider.auth).expect(200);
    await post(`${id}/handover/confirm`, customer.auth).expect(200);
    await seed.paySecurityDeposit(id);
    await query(
      `UPDATE service_orders
         SET care_started_at = care_started_at - interval '40 days',
             care_due_at = now() - interval '1 hour'
       WHERE id = $1`,
      [id],
    );
    await post(`${id}/return/start`, provider.auth).expect(200);
    for (const plantId of order.plantIds) {
      await post(`${id}/return/plants/${plantId}/assess`, provider.auth, {
        checklist: { leaf: 'xanh' },
        photos: [{ photoUrl: 'https://example.com/out.jpg' }],
      }).expect(201);
    }
    await post(`${id}/return/complete`, provider.auth).expect(200);
    await post(`${id}/return/confirm`, customer.auth).expect(200);
    return c;
  };

  // Lệnh chi tiền công 412.000 cho một vườn, chèn thẳng (không cần đơn) — mặc định đã tới hạn, có tài khoản.
  const insertPayout = async (
    opts: {
      code?: string | null;
      amount?: string;
      eligibleInMinutes?: number;
      type?: string;
      providerId?: string | null;
    } = {},
  ) => {
    const providerId =
      opts.providerId === undefined
        ? (await seed.provider()).profileId
        : opts.providerId;
    const [row] = await query<{ id: string }>(
      `INSERT INTO disbursements
         (provider_id, type, amount, eligible_at, bank_name, bank_account, bank_holder, bank_bin, status, payout_code)
       VALUES ($1, $2, $3, now() + make_interval(mins => $4), 'MBBank', '0123456789', 'VUON LAN', '970422', 'PENDING', $5)
       RETURNING id`,
      [
        providerId,
        opts.type ?? 'PAYOUT',
        opts.amount ?? '412000',
        opts.eligibleInMinutes ?? -1,
        opts.code === undefined ? 'GIAINGAN5E6F7A8B' : opts.code,
      ],
    );
    return row.id;
  };

  const disbursement = async (id: string) =>
    (
      await query<{
        status: string;
        paid_source: string | null;
        transfer_code: string | null;
        bank_txn_id: string | null;
        paid_by_account_id: string | null;
      }>(
        `SELECT status, paid_source, transfer_code, bank_txn_id, paid_by_account_id
           FROM disbursements WHERE id = $1`,
        [id],
      )
    )[0];

  const outTransactions = () =>
    query<{
      status: string;
      unmatched_reason: string | null;
      service_order_id: string | null;
      amount: string;
    }>(
      `SELECT status, unmatched_reason, service_order_id, amount
         FROM transactions WHERE direction = 'OUT' ORDER BY created_at`,
    );

  const paidNotifications = async () =>
    Number(
      (
        await query<{ n: string }>(
          `SELECT count(*) AS n FROM notifications WHERE type = 'DISBURSEMENT_PAID'`,
        )
      )[0].n,
    );

  it('luồng chính: đơn hoàn tất → QR có mã lệnh → admin quét → ngân hàng báo tiền ra → lệnh tự PAID, báo vườn, sổ không đổi', async () => {
    const c = await toCompleted();
    const admin = await seed.admin();
    await query(
      `UPDATE disbursements SET eligible_at = now() - interval '1 minute' WHERE service_order_id = $1`,
      [c.order.orderId],
    );

    const list = await listDisbursements(admin.auth, '?status=PENDING').expect(
      200,
    );
    const rows = list.body.data as Record<string, any>[];
    const row = rows.find((item) => item.type === 'PAYOUT')!;
    expect(row.payoutCode).toMatch(/^GIAINGAN[0-9A-F]{8}$/);
    expect(row).toMatchObject({
      amount: '412000',
      paidSource: null,
      transferContent: `${row.payoutCode} TIEN CONG`,
      bank: BANK,
    });
    expect(row.qrImageUrl).toContain(
      `addInfo=${encodeURIComponent(`${row.payoutCode} TIEN CONG`)}`,
    );
    // Lệnh trả tiền bảo đảm của cùng vườn có mã riêng, khác mã tiền công.
    const security = rows.find((item) => item.type === 'SECURITY_RETURN')!;
    expect(security.payoutCode).toMatch(/^GIAINGAN[0-9A-F]{8}$/);
    expect(security.payoutCode).not.toBe(row.payoutCode);

    const [{ n: ledgerBefore }] = await query<{ n: string }>(
      'SELECT count(*) AS n FROM escrow_ledger',
    );
    const res = await seed
      .webhookOut(`${row.payoutCode} TIEN CONG`, '412000', {
        referenceCode: 'FT26338604505282',
      })
      .expect(200);
    expect(res.body).toEqual({ success: true, payout: 'PAID' });

    const after = await listDisbursements(admin.auth, '?status=PAID').expect(
      200,
    );
    expect(after.body.data[0]).toMatchObject({
      id: row.id,
      status: 'PAID',
      paidSource: 'BANK',
      transferCode: 'FT26338604505282',
      qrImageUrl: null,
    });
    expect((await disbursement(row.id)).paid_by_account_id).toBeNull();

    // Sổ ký quỹ không thêm dòng nào: bút toán đã ghi lúc chia tiền.
    const [{ n: ledgerAfter }] = await query<{ n: string }>(
      'SELECT count(*) AS n FROM escrow_ledger',
    );
    expect(ledgerAfter).toBe(ledgerBefore);
    expect(await outTransactions()).toEqual([
      {
        status: 'SUCCESS',
        unmatched_reason: null,
        service_order_id: c.order.orderId,
        amount: '412000',
      },
    ]);

    const [note] = await query<{ account_id: string; body: string }>(
      `SELECT account_id, body FROM notifications WHERE type = 'DISBURSEMENT_PAID'`,
    );
    expect(note.account_id).toBe(c.provider.accountId);
    expect(note.body).toContain('Nền tảng đã chuyển khoản 412.000đ');

    // Admin bấm tay sau khi ngân hàng đã xác nhận → 409, FE coi như xong.
    const late = await markPaid(row.id, admin.auth, {
      transferCode: 'FT-TAY',
    }).expect(409);
    expect(late.body.message).toBe('DISBURSEMENT_ALREADY_PAID');
  });

  it('nội dung chữ thường vẫn khớp; tiền ra TRƯỚC hạn đối soát vẫn PAID (tiền đã đi)', async () => {
    const id = await insertPayout({ eligibleInMinutes: 60 });
    const res = await seed
      .webhookOut('giaingan5e6f7a8b tien cong', '412000')
      .expect(200);
    expect(res.body.payout).toBe('PAID');
    expect(await disbursement(id)).toMatchObject({
      status: 'PAID',
      paid_source: 'BANK',
    });
  });

  it('lệch tiền → lệnh vẫn PENDING, lưu giao dịch OUT_AMOUNT_MISMATCH; không mã / mã lạ → chỉ lưu', async () => {
    const id = await insertPayout();
    expect(
      (await seed.webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '400000')).body
        .payout,
    ).toBe('OUT_AMOUNT_MISMATCH');
    expect(
      (await seed.webhookOut('GIAINGANTEST0001 TIEN CONG', '5000')).body.payout,
    ).toBe('OUT_NO_CODE');
    expect(
      (await seed.webhookOut('GIAINGAN00000000 TIEN CONG', '412000')).body
        .payout,
    ).toBe('OUT_CODE_NOT_FOUND');

    expect((await disbursement(id)).status).toBe('PENDING');
    expect(
      (await outTransactions()).map((t) => [t.status, t.unmatched_reason]),
    ).toEqual([
      ['PENDING', 'OUT_AMOUNT_MISMATCH'],
      ['PENDING', 'OUT_NO_CODE'],
      ['PENDING', 'OUT_CODE_NOT_FOUND'],
    ]);
    expect(await paidNotifications()).toBe(0);

    // Màn tiền chưa khớp chỉ có tiền VÀO: dòng OUT không hiện, không đem đi hoàn được.
    const admin = await seed.admin();
    const unmatched = await request(http)
      .get(`${API}/admin/unmatched-transactions`)
      .set(admin.auth)
      .expect(200);
    expect(unmatched.body.total).toBe(0);
    const [out] = await query<{ id: string }>(
      `SELECT id FROM transactions WHERE direction = 'OUT' LIMIT 1`,
    );
    const refund = await request(http)
      .post(`${API}/admin/unmatched-transactions/${out.id}/refund`)
      .set(admin.auth)
      .send({
        bankName: 'MBBank',
        bankAccount: '0123456789',
        bankHolder: 'VUON LAN',
        note: 'thử hoàn dòng tiền ra',
      })
      .expect(409);
    expect(refund.body.message).toBe('TRANSACTION_NOT_REFUNDABLE');
  });

  it('admin bấm tay trước, ngân hàng báo sau: đúng số → gắn bằng chứng, giữ mã admin, không báo lại; lệch số → không gắn', async () => {
    const admin = await seed.admin();
    const id = await insertPayout();
    await markPaid(id, admin.auth, { transferCode: 'FT-TAY' }).expect(200);
    expect(await paidNotifications()).toBe(1);

    const wrong = await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '41200')
      .expect(200);
    expect(wrong.body.payout).toBe('OUT_AMOUNT_MISMATCH');
    expect((await disbursement(id)).bank_txn_id).toBeNull();

    const right = await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 777001 })
      .expect(200);
    expect(right.body.payout).toBe('ATTACHED');
    expect(await disbursement(id)).toMatchObject({
      status: 'PAID',
      paid_source: 'ADMIN',
      transfer_code: 'FT-TAY',
      bank_txn_id: '777001',
    });
    expect(await paidNotifications()).toBe(1);
  });

  it('chuyển đúp cùng mã → lần 2 OUT_DUPLICATE; SePay gửi lại cùng id → duplicated, không ghi thêm', async () => {
    const id = await insertPayout();
    await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 888001 })
      .expect(200);
    const again = await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 888001 })
      .expect(200);
    expect(again.body).toEqual({ success: true, duplicated: true });

    const second = await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 888002 })
      .expect(200);
    expect(second.body.payout).toBe('OUT_DUPLICATE');
    expect((await disbursement(id)).bank_txn_id).toBe('888001');
    expect(
      (await outTransactions()).map((t) => [t.status, t.unmatched_reason]),
    ).toEqual([
      ['SUCCESS', null],
      ['PENDING', 'OUT_DUPLICATE'],
    ]);
    expect(await paidNotifications()).toBe(1);
  });

  it('SePay gửi lại cùng id ở ca KHÔNG khớp (tuần tự) → duplicated, vẫn một dòng OUT', async () => {
    await insertPayout();
    expect(
      (
        await seed.webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '400000', {
          id: 888101,
        })
      ).body.payout,
    ).toBe('OUT_AMOUNT_MISMATCH');
    const again = await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '400000', { id: 888101 })
      .expect(200);
    expect(again.body).toEqual({ success: true, duplicated: true });
    expect(await outTransactions()).toHaveLength(1);
  });

  it('chết dở sau khi đã PAID (log processed=false) → gửi lại cùng id ra REPLAY, không ghi / báo thêm, log thành processed', async () => {
    const id = await insertPayout();
    await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 888201 })
      .expect(200);
    await query(
      `UPDATE payment_webhook_logs SET processed = false WHERE sepay_txn_id = '888201'`,
    );
    const again = await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 888201 })
      .expect(200);
    expect(again.body).toEqual({ success: true, payout: 'REPLAY' });
    expect((await disbursement(id)).bank_txn_id).toBe('888201');
    expect(await outTransactions()).toHaveLength(1);
    expect(await paidNotifications()).toBe(1);
    const [log] = await query<{ processed: boolean }>(
      `SELECT processed FROM payment_webhook_logs WHERE sepay_txn_id = '888201'`,
    );
    expect(log.processed).toBe(true);
  });

  it('lệnh hoàn cho KHÁCH chưa có bản chụp TK → tự PAID, chụp từ hồ sơ khách (không phải vườn), báo đúng khách', async () => {
    const customer = await seed.customer();
    await query(
      `UPDATE customer_profiles
          SET bank_name = 'VCB', bank_account = '9876543210', bank_holder = 'NGUYEN VAN MINH', bank_bin = '970436'
        WHERE id = $1`,
      [customer.profileId],
    );
    const [row] = await query<{ id: string }>(
      `INSERT INTO disbursements (customer_id, type, amount, eligible_at, status, payout_code)
       VALUES ($1, 'REFUND', '212000', now() - interval '1 minute', 'PENDING', 'GIAINGAN0C0C0C0C')
       RETURNING id`,
      [customer.profileId],
    );
    const res = await seed
      .webhookOut('GIAINGAN0C0C0C0C HOAN TIEN', '212000')
      .expect(200);
    expect(res.body.payout).toBe('PAID');
    const [saved] = await query<{
      status: string;
      bank_account: string | null;
      bank_holder: string | null;
    }>(
      `SELECT status, bank_account, bank_holder FROM disbursements WHERE id = $1`,
      [row.id],
    );
    expect(saved).toEqual({
      status: 'PAID',
      bank_account: '9876543210',
      bank_holder: 'NGUYEN VAN MINH',
    });
    const [note] = await query<{ account_id: string }>(
      `SELECT account_id FROM notifications WHERE type = 'DISBURSEMENT_PAID'`,
    );
    expect(note.account_id).toBe(customer.accountId);
  });

  it('hoàn tiền chưa khớp qua API thật → lệnh sinh ra có mã → webhook tiền ra → PAID', async () => {
    const admin = await seed.admin();
    await seed.webhook('', '250000').expect(200);
    const open = await request(http)
      .get(`${API}/admin/unmatched-transactions?status=OPEN`)
      .set(admin.auth)
      .expect(200);
    const item = open.body.data[0] as { id: string };
    await request(http)
      .post(`${API}/admin/unmatched-transactions/${item.id}/refund`)
      .set(admin.auth)
      .send({
        bankName: 'VCB',
        bankAccount: '1111222233',
        bankHolder: 'NGUOI CHUYEN NHAM',
        note: 'Người chuyển gửi ảnh sao kê',
      })
      .expect(200);

    const pending = (
      await listDisbursements(admin.auth, '?status=PENDING').expect(200)
    ).body.data as Record<string, any>[];
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      type: 'UNMATCHED_REFUND',
      amount: '250000',
      transferContent: `${pending[0].payoutCode} HOAN TIEN`,
    });
    expect(pending[0].payoutCode).toMatch(/^GIAINGAN[0-9A-F]{8}$/);

    const res = await seed
      .webhookOut(`${pending[0].payoutCode} HOAN TIEN`, '250000')
      .expect(200);
    expect(res.body.payout).toBe('PAID');
    expect(await disbursement(pending[0].id)).toMatchObject({
      status: 'PAID',
      paid_source: 'BANK',
    });
  });

  it('hai webhook cùng id tới song song (khớp và không khớp) → đều 200, chỉ ghi một lần, một thông báo', async () => {
    const id = await insertPayout();
    const [a, b] = await Promise.all([
      seed.webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 999001 }),
      seed.webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 999001 }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await disbursement(id)).status).toBe('PAID');
    expect(await paidNotifications()).toBe(1);

    const [c, d] = await Promise.all([
      seed.webhookOut('KHONG CO MA', '5000', { id: 999002 }),
      seed.webhookOut('KHONG CO MA', '5000', { id: 999002 }),
    ]);
    expect([c.status, d.status]).toEqual([200, 200]);
    expect(await outTransactions()).toHaveLength(2);
  });

  it('admin bấm tay đua với webhook → không 500, lệnh PAID đúng một nguồn', async () => {
    const admin = await seed.admin();
    const id = await insertPayout();
    const [tay, bank] = await Promise.all([
      markPaid(id, admin.auth, { transferCode: 'FT-TAY' }),
      seed.webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', { id: 555001 }),
    ]);
    expect(bank.status).toBe(200);
    // Ai giữ khoá dòng lệnh trước thì là nguồn; bên sau không được ghi đè.
    if (tay.status === 200) {
      expect(bank.body.payout).toBe('ATTACHED');
      expect(await disbursement(id)).toMatchObject({
        status: 'PAID',
        paid_source: 'ADMIN',
        transfer_code: 'FT-TAY',
        paid_by_account_id: admin.accountId,
        bank_txn_id: '555001',
      });
    } else {
      expect(tay.status).toBe(409);
      expect(tay.body.message).toBe('DISBURSEMENT_ALREADY_PAID');
      expect(bank.body.payout).toBe('PAID');
      expect(await disbursement(id)).toMatchObject({
        status: 'PAID',
        paid_source: 'BANK',
        transfer_code: 'FT555001',
        paid_by_account_id: null,
        bank_txn_id: '555001',
      });
    }
    // Cả hai nhánh đều có đúng một dòng tiền ra SUCCESS và một thông báo.
    expect(
      (await outTransactions()).map((t) => [t.status, t.unmatched_reason]),
    ).toEqual([['SUCCESS', null]]);
    expect(await paidNotifications()).toBe(1);
  });

  it('sai tài khoản nguồn → ACCOUNT_MISMATCH, lệnh không đổi, không ghi giao dịch', async () => {
    const id = await insertPayout();
    const res = await seed
      .webhookOut('GIAINGAN5E6F7A8B TIEN CONG', '412000', {
        accountNumber: '9999999999',
      })
      .expect(200);
    expect(res.body.ignored).toBe('ACCOUNT_MISMATCH');
    expect((await disbursement(id)).status).toBe('PENDING');
    expect(await outTransactions()).toHaveLength(0);
  });

  it('lệnh cũ chưa có mã → QR giữ nội dung cũ; hoàn tiền chưa khớp (không gắn đơn, không người nhận) vẫn tự PAID', async () => {
    const admin = await seed.admin();
    await insertPayout({ code: null });
    const legacy = (await listDisbursements(admin.auth).expect(200)).body
      .data[0];
    expect(legacy).toMatchObject({
      payoutCode: null,
      transferContent: 'LANCARE TIEN CONG',
    });

    const refundId = await insertPayout({
      code: 'GIAINGAN1A2B3C4D',
      type: 'UNMATCHED_REFUND',
      amount: '50000',
      providerId: null,
    });
    const res = await seed
      .webhookOut('GIAINGAN1A2B3C4D HOAN TIEN', '50000')
      .expect(200);
    expect(res.body.payout).toBe('PAID');
    expect(await disbursement(refundId)).toMatchObject({
      status: 'PAID',
      paid_source: 'BANK',
    });
    // Không có ai để báo (admin nhập TK đích).
    expect(await paidNotifications()).toBe(0);
  });
});
