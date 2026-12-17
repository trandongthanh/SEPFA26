import request from 'supertest';
import type { App } from 'supertest/types';
import type { AuthTestApp } from '../auth-test-app';
import {
  OrderSeed,
  type DraftOrder,
  type OrderActor,
  type OrderProvider,
} from './order-seed';

const API = '/api/v1';

export type Auth = { Authorization: string };
export type Book = 'ORDER' | 'SECURITY' | 'DECLARED';

export interface ReturnCtx {
  customer: OrderActor;
  provider: OrderProvider;
  order: DraftOrder;
  plantA: string;
  plantB: string;
}

// Toạ độ lấy cây của đơn seed (order-seed.ts draftOrder): 10.77, 106.70.
export const PICKUP_GPS = { gpsLat: 10.77, gpsLng: 106.7 } as const;
// Ảnh chụp đúng cổng nhà khách (cách 0 m).
export const NEAR_PHOTO = {
  photoUrl: 'https://example.com/cong-nha-khach.jpg',
  ...PICKUP_GPS,
};
// Ảnh chụp lệch ~800 m về phía bắc (0,0072° vĩ độ ≈ 800 m) — vượt ngưỡng 500 m.
export const FAR_PHOTO = {
  photoUrl: 'https://example.com/xa-nha-khach.jpg',
  gpsLat: 10.7772,
  gpsLng: 106.7,
};

/**
 * Dụng cụ chung cho e2e chặng trả cây (lấy cây về sớm / khách vắng / Admin chốt bỏ cây).
 * Đơn mẫu đúng contract FE (api-lay-cay-som-fe.html mục 10): 2 cây × 200.000, gói 30 ngày, phí lấy cây 60.000,
 * cây A khai giá 3.000.000 (khách nộp 10% = 300.000) → khách chuyển 784.000 (sổ đơn 484.000 + sổ khai giá 300.000);
 * vườn nộp tiền bảo đảm 3.400.000 (sổ bảo đảm). Khách đã khai tài khoản ngân hàng (để lệnh chi hoàn có người nhận).
 */
export class ReturnFlow {
  constructor(
    private readonly ctx: AuthTestApp,
    readonly seed: OrderSeed,
  ) {}

  get http(): App {
    return this.ctx.app.getHttpServer() as App;
  }

  post(path: string, auth: Auth, body: object = {}) {
    return request(this.http)
      .post(`${API}/orders/${path}`)
      .set(auth)
      .send(body);
  }

  async detail(orderId: string, auth: Auth) {
    return (
      await request(this.http)
        .get(`${API}/orders/${orderId}`)
        .set(auth)
        .expect(200)
    ).body as Record<string, any>;
  }

  sql(query: string, params: unknown[] = []) {
    return this.ctx.dataSource.query(query, params) as Promise<
      Record<string, any>[]
    >;
  }

  /**
   * Đơn mẫu đi bằng API thật tới IN_CARE (vừa bắt đầu chăm, hạn chăm +30 ngày).
   * `monitored`: bản chụp gói có luật giám sát (đơn từ 13/12) + gói `durationDays` ngày, báo cáo mỗi
   * `reportFrequencyDays` ngày; thẩm định nhận cây gửi phiếu chấm 3 mức (bắt buộc với đơn này).
   */
  async toInCare(
    opts: {
      monitored?: { durationDays: number; reportFrequencyDays: number };
    } = {},
  ): Promise<ReturnCtx> {
    const { seed } = this;
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order = await seed.draftOrder(customer, provider);
    const id = order.orderId;
    if (opts.monitored) {
      await this.sql(
        `UPDATE service_orders
            SET package_snapshot = $2, duration_days_snapshot = $3, report_frequency_snapshot = $4
          WHERE id = $1`,
        [
          id,
          JSON.stringify({
            careSchedule: [
              {
                category: 'WATERING',
                everyDays: 2,
                startDay: 1,
                detail: 'Tưới gốc',
              },
            ],
            inclusions: ['Tưới theo lộ trình'],
            exclusions: null,
            acceptanceConditions: ['Cây không thối nhũn'],
            careEnvironment: {
              tempMinC: 22,
              tempMaxC: 32,
              humidityMinPct: 65,
              humidityMaxPct: 80,
              lightMinLux: 10000,
              lightMaxLux: 20000,
            },
            committedMetrics: ['leafCount'],
            suitableSpecies: null,
            monitoringCommitments: [],
          }),
          opts.monitored.durationDays,
          opts.monitored.reportFrequencyDays,
        ],
      );
    }
    const [plantA, plantB] = order.plantIds;
    await this.sql(
      `UPDATE plants SET is_value_declared = true, declared_value = 3000000,
              declared_deposit = 300000 WHERE id = $1`,
      [plantA],
    );
    await this.sql(
      `UPDATE customer_profiles
          SET bank_name = 'Vietcombank', bank_account = '9876543210',
              bank_holder = 'NGUYEN VAN MINH' WHERE id = $1`,
      [customer.profileId],
    );
    await this.post(`${id}/submit`, customer.auth).expect(200);
    await this.post(`${id}/negotiation/respond`, provider.auth, {
      response: 'ACCEPT',
    }).expect(200);
    await this.post(`${id}/agreement/sign`, customer.auth).expect(200);
    await this.post(`${id}/agreement/sign`, provider.auth).expect(200);
    await seed.webhook(order.orderCode, '784000').expect(200);
    await this.post(`${id}/handover/start`, provider.auth).expect(201);
    for (const plantId of order.plantIds) {
      await this.post(
        `${id}/handover/plants/${plantId}/assess`,
        provider.auth,
        {
          checklist: { leaf: 'xanh' },
          ...(opts.monitored
            ? {
                leafCondition: 'GOOD',
                stemCondition: 'GOOD',
                rootCondition: 'GOOD',
              }
            : {}),
          decision: 'ACCEPT',
          isHighRisk: false,
          photos: [{ photoUrl: 'https://example.com/in.jpg' }],
        },
      ).expect(201);
    }
    await this.post(`${id}/handover/complete`, provider.auth).expect(200);
    await this.post(`${id}/handover/confirm`, customer.auth).expect(200);
    await seed.paySecurityDeposit(id);
    return { customer, provider, order, plantA, plantB };
  }

  /** Giả như đã chăm 9 ngày 6 giờ trong gói 30 ngày → bấm lấy sớm bây giờ tính 10 ngày. */
  setCareElapsed(
    orderId: string,
    elapsed = '9 days 6 hours',
    durationDays = 30,
  ) {
    return this.sql(
      `UPDATE service_orders
          SET care_started_at = now() - $2::interval,
              care_due_at = now() - $2::interval + make_interval(days => $3::int)
        WHERE id = $1`,
      [orderId, elapsed, durationDays],
    );
  }

  /** Giả như đã hết hạn chăm (đơn thường, vườn được mở phiên trả). */
  makeCareDue(orderId: string) {
    return this.sql(
      `UPDATE service_orders
          SET care_started_at = now() - interval '31 days',
              care_due_at = now() - interval '1 hour'
        WHERE id = $1`,
      [orderId],
    );
  }

  /** Add-on "Thay giá thể" 100.000: vườn đề xuất → khách đồng ý → tiền về đủ (106.000) → PAID. */
  async paidAddon(c: ReturnCtx) {
    const id = c.order.orderId;
    const addon = (
      await this.post(`${id}/addons`, c.provider.auth, {
        title: 'Thay giá thể',
        reason: 'Giá thể đã mục, rễ bắt đầu úng',
        price: '100000',
        photoUrls: ['https://example.com/re-ung.jpg'],
      }).expect(201)
    ).body as Record<string, any>;
    const accepted = (
      await this.post(`${id}/addons/${addon.id}/respond`, c.customer.auth, {
        decision: 'ACCEPT',
      }).expect(200)
    ).body as Record<string, any>;
    expect(accepted.amountDue).toBe('106000');
    await this.seed.webhook(addon.addonCode, accepted.amountDue).expect(200);
    return addon as { id: string; addonCode: string };
  }

  /** Vườn mở phiên trả → kiểm 2 cây → chốt biên bản (RETURN_AWAITING_CONFIRM). */
  async returnToAwaiting(c: ReturnCtx) {
    const id = c.order.orderId;
    await this.post(`${id}/return/start`, c.provider.auth).expect(200);
    for (const plantId of c.order.plantIds) {
      await this.post(
        `${id}/return/plants/${plantId}/assess`,
        c.provider.auth,
        {
          checklist: { leaf: 'xanh' },
          photos: [{ photoUrl: 'https://example.com/out.jpg' }],
        },
      ).expect(201);
    }
    await this.post(`${id}/return/complete`, c.provider.auth).expect(200);
  }

  /** Vườn báo khách vắng (phiên trả phải đang mở). */
  reportAbsent(c: ReturnCtx, photos: object[] = [NEAR_PHOTO]) {
    return this.post(`${c.order.orderId}/return/cancel`, c.provider.auth, {
      reason: 'Gọi 3 cuộc không nghe, bảo vệ nói khách đi vắng',
      reasonCode: 'CUSTOMER_ABSENT',
      photos,
    });
  }

  /** Mở phiên trả rồi báo vắng lần 1 thành công. */
  async startAndReportAbsent(c: ReturnCtx) {
    await this.post(`${c.order.orderId}/return/start`, c.provider.auth).expect(
      200,
    );
    const res = await this.reportAbsent(c).expect(200);
    expect(res.body).toEqual({ status: 'IN_CARE', customerAbsentCount: 1 });
  }

  async balance(orderId: string, book: Book) {
    const [{ sum }] = await this.sql(
      `SELECT COALESCE(SUM(amount), 0)::text AS sum FROM escrow_ledger
        WHERE service_order_id = $1 AND book = $2`,
      [orderId, book],
    );
    return sum as string;
  }

  async expectAllBooksZero(orderId: string) {
    for (const book of ['ORDER', 'SECURITY', 'DECLARED'] as const) {
      expect([book, await this.balance(orderId, book)]).toEqual([book, '0']);
    }
  }

  /** Bút toán một sổ theo thứ tự ghi (chỉ entry_type + amount). */
  ledger(orderId: string, book: Book) {
    return this.sql(
      `SELECT entry_type, amount FROM escrow_ledger
        WHERE service_order_id = $1 AND book = $2
        ORDER BY created_at, CASE entry_type
          WHEN 'DEPOSIT' THEN 0 WHEN 'SECURITY_IN' THEN 0 WHEN 'REFUND' THEN 1
          WHEN 'COMPENSATION' THEN 1 WHEN 'PLATFORM_FEE' THEN 2 ELSE 3 END`,
      [orderId, book],
    );
  }

  /** Lệnh chi của đơn, gọn: [type, amount, người nhận] sắp theo type rồi amount. */
  async disbursements(orderId: string) {
    const rows = await this.sql(
      `SELECT type, amount, customer_id, provider_id FROM disbursements
        WHERE service_order_id = $1 ORDER BY type, amount`,
      [orderId],
    );
    return rows.map((row) => ({
      type: row.type as string,
      amount: row.amount as string,
      to: row.customer_id ? 'CUSTOMER' : 'PROVIDER',
    }));
  }

  /** Thông báo của một tài khoản theo metadata.event, cũ trước. */
  notices(accountId: string, event: string) {
    return this.sql(
      `SELECT type, ref_id, metadata FROM notifications
        WHERE account_id = $1 AND metadata->>'event' = $2 ORDER BY created_at`,
      [accountId, event],
    );
  }
}

/** Khoảng cách tuyệt đối (ms) giữa một mốc ISO và (gốc + offset). */
export const msOff = (iso: string, base: number, offsetMs: number) =>
  Math.abs(new Date(iso).getTime() - (base + offsetMs));

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
