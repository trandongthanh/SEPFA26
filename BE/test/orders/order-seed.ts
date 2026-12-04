import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import type { App } from 'supertest/types';
import { CryptoService } from '../../src/crypto/crypto.service';
import type { AuthTestApp } from '../auth-test-app';

const API = '/api/v1';
const PASSWORD = 'matkhau123';

// Vườn được duyệt phải có sẵn tài khoản nhận tiền (luật 21/11) — thiếu thì ACCEPT bị 409.
export const PROVIDER_BANK = {
  bank_name: 'Techcombank',
  bank_account: '1903555666',
  bank_holder: 'VUON LAN',
} as const;

export interface OrderActor {
  accountId: string;
  profileId: string;
  auth: { Authorization: string };
}

export interface OrderProvider extends OrderActor {
  packageId: string;
}

export interface DraftOrder {
  orderId: string;
  orderCode: string;
  plantIds: string[];
  // Phí dịch vụ 6% của provisional_total (sinh lúc đủ 2 chữ ký)
  customerFee: string;
  // provisional_total + customerFee + pickup_fee_snapshot = số khách phải chuyển
  amountDue: string;
}

/**
 * Seed cho e2e luồng đơn: tài khoản qua API đăng ký/đăng nhập thật; hồ sơ, gói, đơn DRAFT
 * (kèm cây + ảnh ban đầu) bằng SQL — bỏ qua bước tạo đơn vì cần dịch vụ tính khoảng cách bên ngoài.
 * Vườn có sẵn SĐT + số CCCD (mã hoá thật) + tài khoản ngân hàng để ACCEPT tạo được hợp đồng.
 */
export class OrderSeed {
  private seq = 0;
  private webhookSeq = Date.now();

  constructor(private readonly ctx: AuthTestApp) {}

  get http(): App {
    return this.ctx.app.getHttpServer() as App;
  }

  private get crypto(): CryptoService {
    return this.ctx.app.get(CryptoService);
  }

  private async account(role: 'CUSTOMER' | 'PROVIDER') {
    const n = ++this.seq;
    const email = `of${n}-${role.toLowerCase()}@example.com`;
    await request(this.http)
      .post(`${API}/auth/register`)
      .send({ email, password: PASSWORD, fullName: `Người ${n}`, role })
      .expect(201);
    const res = await request(this.http)
      .post(`${API}/auth/login`)
      .send({ email, password: PASSWORD })
      .expect(200);
    const body = res.body as { accessToken: string; account: { id: string } };
    return {
      accountId: body.account.id,
      auth: { Authorization: `Bearer ${body.accessToken}` },
    };
  }

  /** Admin không tự đăng ký được → đăng ký khách, đổi role bằng SQL, đăng nhập lại lấy token ADMIN. */
  async admin(): Promise<{
    accountId: string;
    auth: { Authorization: string };
  }> {
    const { accountId } = await this.account('CUSTOMER');
    await this.ctx.dataSource.query(
      `UPDATE accounts SET role = 'ADMIN', status = 'ACTIVE' WHERE id = $1`,
      [accountId],
    );
    const [{ email }] = (await this.ctx.dataSource.query(
      'SELECT email FROM accounts WHERE id = $1',
      [accountId],
    )) as { email: string }[];
    const res = await request(this.http)
      .post(`${API}/auth/login`)
      .send({ email, password: PASSWORD })
      .expect(200);
    const body = res.body as { accessToken: string };
    return { accountId, auth: { Authorization: `Bearer ${body.accessToken}` } };
  }

  async customer(): Promise<OrderActor> {
    const account = await this.account('CUSTOMER');
    const [{ id }] = (await this.ctx.dataSource.query(
      'INSERT INTO customer_profiles (account_id) VALUES ($1) RETURNING id',
      [account.accountId],
    )) as { id: string }[];
    return { ...account, profileId: id };
  }

  async provider(): Promise<OrderProvider> {
    const account = await this.account('PROVIDER');
    const n = String(this.seq).padStart(4, '0');
    // SĐT ở accounts (mã hoá); địa chỉ, ngày sinh, quê quán ở provider_profiles — KHÔNG lưu số CCCD/ảnh.
    await this.ctx.dataSource.query(
      'UPDATE accounts SET phone = $2 WHERE id = $1',
      [account.accountId, this.crypto.encrypt(`090912${n}`)],
    );
    const [{ id }] = (await this.ctx.dataSource.query(
      `INSERT INTO provider_profiles
         (account_id, provider_type, display_name, verification_status, address, date_of_birth, place_of_origin,
          bank_name, bank_account, bank_holder)
       VALUES ($1, 'NURSERY', 'Vườn Lan', 'APPROVED', '12 Nguyễn Văn Bảo', '20/10/1985', 'TP. Bảo Lộc, Lâm Đồng',
               '${PROVIDER_BANK.bank_name}', '${PROVIDER_BANK.bank_account}', '${PROVIDER_BANK.bank_holder}') RETURNING id`,
      [account.accountId],
    )) as { id: string }[];
    const [{ id: packageId }] = (await this.ctx.dataSource.query(
      `INSERT INTO service_packages
         (provider_id, name, duration_days, report_frequency_days, max_plants, base_price,
          is_active, approval_status)
       VALUES ($1, 'Gói thường', 30, 7, 5, 200000, true, 'APPROVED') RETURNING id`,
      [id],
    )) as { id: string }[];
    return { ...account, profileId: id, packageId };
  }

  /** Đơn DRAFT `plantCount` cây, 200.000đ/cây, phí lấy cây 60.000đ; `withPhotos=false` → cây thiếu ảnh. */
  async draftOrder(
    customer: OrderActor,
    provider: OrderProvider,
    { plantCount = 2, withPhotos = true } = {},
  ): Promise<DraftOrder> {
    // Đúng định dạng LANCARE + 8 hex để webhook SePay tách được mã đơn từ nội dung chuyển khoản.
    const orderCode = `LANCARE${randomBytes(4).toString('hex').toUpperCase()}`;
    const provisional = 200000 * plantCount;
    const [{ id: orderId }] = (await this.ctx.dataSource.query(
      `INSERT INTO service_orders
         (order_code, customer_id, provider_id, service_package_id, status, plant_count,
          base_price_snapshot, pickup_fee_snapshot, duration_days_snapshot,
          report_frequency_snapshot, provisional_total, scheduled_pickup_at,
          pickup_gps_lat, pickup_gps_lng)
       VALUES ($1, $2, $3, $4, 'DRAFT', $5, 200000, 60000, 30, 7, $6,
               now() + interval '1 day', 10.77, 106.70)
       RETURNING id`,
      [
        orderCode,
        customer.profileId,
        provider.profileId,
        provider.packageId,
        plantCount,
        provisional,
      ],
    )) as { id: string }[];

    const plantIds: string[] = [];
    for (let i = 1; i <= plantCount; i++) {
      const [{ id: plantId }] = (await this.ctx.dataSource.query(
        `INSERT INTO plants (service_order_id, name) VALUES ($1, $2) RETURNING id`,
        [orderId, `Lan ${i}`],
      )) as { id: string }[];
      plantIds.push(plantId);
      if (withPhotos) {
        await this.ctx.dataSource.query(
          `INSERT INTO initial_photos (plant_id, photo_url) VALUES ($1, $2)`,
          [plantId, `https://example.com/lan-${i}.jpg`],
        );
      }
    }
    // Số cố định (6% của 200.000 × n chia hết) để test đọc như đơn mẫu: 2 cây → 24.000, tổng 484.000.
    const customerFee = (provisional * 6) / 100;
    return {
      orderId,
      orderCode,
      plantIds,
      customerFee: String(customerFee),
      amountDue: String(provisional + customerFee + 60000),
    };
  }

  /** Gửi webhook SePay tiền vào cho đơn; `id` truyền vào để giả lập SePay gửi lại cùng giao dịch. */
  webhook(orderCode: string, amount: string, id = ++this.webhookSeq) {
    const config = this.ctx.app.get(ConfigService);
    return request(this.http)
      .post(`${API}/webhooks/sepay`)
      .set('Authorization', `Apikey ${config.get<string>('SEPAY_WEBHOOK_KEY')}`)
      .send({
        id,
        gateway: 'MBBank',
        transactionDate: '2026-11-11 10:00:00',
        accountNumber: config.get<string>('BANK_ACCOUNT_NUMBER'),
        code: null,
        content: `CK ${orderCode} thanh toan`,
        transferType: 'in',
        transferAmount: Number(amount),
        accumulated: Number(amount),
        subAccount: null,
        referenceCode: `FT${id}`,
      });
  }

  /**
   * Gửi webhook SePay TIỀN RA (admin vừa chuyển từ tài khoản nền tảng). Nội dung mặc định theo đúng kiểu MB
   * gửi về ở chiều ra (thử thật 04/12): "<nội dung admin> - Ma giao dich/ Trace 577093".
   */
  webhookOut(
    content: string,
    amount: string | number,
    opts: { id?: number; referenceCode?: string; accountNumber?: string } = {},
  ) {
    const config = this.ctx.app.get(ConfigService);
    const id = opts.id ?? ++this.webhookSeq;
    return request(this.http)
      .post(`${API}/webhooks/sepay`)
      .set('Authorization', `Apikey ${config.get<string>('SEPAY_WEBHOOK_KEY')}`)
      .send({
        id,
        gateway: 'MBBank',
        transactionDate: '2026-12-04 14:55:00',
        accountNumber:
          opts.accountNumber ?? config.get<string>('BANK_ACCOUNT_NUMBER'),
        code: null,
        content: `${content} - Ma giao dich/ Trace 577093`,
        transferType: 'out',
        transferAmount: Number(amount),
        accumulated: 0,
        subAccount: null,
        referenceCode: opts.referenceCode ?? `FT${id}`,
      });
  }

  /** Khoản tiền bảo đảm đang chờ vườn nộp của đơn (sinh lúc khách đồng ý biên bản nhận cây). */
  async pendingSecurityDeposit(orderId: string) {
    const [deposit] = (await this.ctx.dataSource.query(
      `SELECT id, deposit_code, amount FROM security_deposits
        WHERE service_order_id = $1 AND status = 'PENDING'`,
      [orderId],
    )) as { id: string; deposit_code: string; amount: string }[];
    if (!deposit) {
      throw new Error(`Đơn ${orderId} không có khoản tiền bảo đảm PENDING`);
    }
    return deposit;
  }

  /**
   * Vườn nộp ĐỦ tiền bảo đảm qua webhook SePay giả → đơn sang IN_CARE, bắt đầu tính ngày chăm.
   * Mọi e2e cần đơn IN_CARE gọi hàm này ngay sau khi khách `handover/confirm`.
   */
  async paySecurityDeposit(orderId: string) {
    const deposit = await this.pendingSecurityDeposit(orderId);
    const res = await this.webhook(deposit.deposit_code, deposit.amount).expect(
      200,
    );
    const body = res.body as { success: boolean; status?: string };
    if (body.status !== 'PAID') {
      throw new Error(
        `Webhook tiền bảo đảm không được ghi nhận: ${JSON.stringify(res.body)}`,
      );
    }
    return deposit;
  }
}
