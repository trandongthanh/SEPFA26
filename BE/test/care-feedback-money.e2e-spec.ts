import request from 'supertest';
import { DisputesService } from '../src/orders/disputes.service';
import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import {
  expectMoneyInvariants,
  type MoneyExpected,
} from './orders/money-invariants';
import { OrderSeed } from './orders/order-seed';
import { ReturnFlow, type Auth, type ReturnCtx } from './orders/return-helpers';

const API = '/api/v1';

/**
 * Tiền của phản ánh báo cáo kỳ (PR2, chốt 19/12/2026): lịch ô (cây, ngày) + cửa gộp "lấy cây về vì vườn có lỗi",
 * trên Postgres thật. Bảng ca = đặc tả PR2 mục 6.4 (số trong tên ca = khách · vườn · nền tảng của sổ ORDER).
 * Đơn mẫu (return-helpers.ts): 2 cây A, B × 200.000, khách trả 484.000 (+ khai giá cây A 300.000), gói 30 ngày,
 * báo cáo 3 ngày/lần (kỳ k = ngày 3k−2 … 3k; cửa sổ nộp kỳ k đóng hết ngày 3k+1).
 *
 * Giờ: đặc tả viết theo lịch (nhận cây 08:00 01/12). Ở đây lùi care_started_at để "bây giờ" đúng lúc bấm:
 * `at(DD, HH)` = khoảng từ 08:00 01/12 tới HH:00 DD/12 (vd 09:00 08/12 → 7 ngày 1 giờ → U = 8). Mốc phản ánh /
 * lỗi ghi bằng SQL theo cùng gốc. Kỳ bỏ lỡ = kỳ không có báo cáo mà cửa sổ đã đóng (bấm lấy về / vườn mở phiên trả
 * tự ghi). Ngày lịch "hôm nay" (report-windows.ts careDayOf) tuỳ giờ chạy: lùi đúng "n ngày 12 giờ" thì hôm nay luôn là
 * ngày n + 1 = U → ca có kỳ bỏ lỡ bấm lúc 20:00 (thay 09:00 của đặc tả; U, ô gạch, tiền không đổi). Ca khác giữ 09:00.
 * Mốc đúng từng mili-giây (48 giờ, 6 ngày, tròn ngày) ở unit (labor-facts.spec.ts, feedback.rules.spec.ts).
 */
describe('Tiền của phản ánh báo cáo kỳ — lịch ô + cửa "vườn có lỗi" (e2e)', () => {
  let ctx: AuthTestApp;
  let flow: ReturnFlow;
  let deadlines: OrderDeadlinesService;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    flow = new ReturnFlow(ctx, new OrderSeed(ctx));
    deadlines = ctx.app.get(OrderDeadlinesService);
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  const http = () => request(flow.http);

  // ---------------------------------------------------------------- dựng đơn

  /** Khoảng từ 08:00 01/12 tới HH:MM ngày DD/12 (DD > 31 = sang tháng 1). */
  const at = (dd: number, hh: number, mm = 0) =>
    `${dd - 1} days ${hh - 8} hours ${mm} minutes`;

  const monitored = () =>
    flow.toInCare({ monitored: { durationDays: 30, reportFrequencyDays: 3 } });

  /** "Bây giờ" = nhận cây + `elapsed` (hạn chăm = nhận cây + 30 ngày). */
  const setNow = (c: ReturnCtx, elapsed: string) =>
    flow.setCareElapsed(c.order.orderId, elapsed);

  // Báo cáo kỳ vườn đã nộp (mỗi kỳ 1 dòng) → id theo kỳ.
  const reportIds = new Map<string, string>();
  const addReports = async (c: ReturnCtx, periods: number[]) => {
    for (const period of periods) {
      const [row] = await flow.sql(
        `INSERT INTO care_reports (service_order_id, period_index, period_start, period_end, submitted_at,
                air_temperature, air_humidity, light_intensity, watered, fertilized)
         VALUES ($1, $2, now() - interval '3 days', now(), now() - interval '1 hour', 25, 70, 15000, false, false)
         RETURNING id`,
        [c.order.orderId, period],
      );
      reportIds.set(`${c.order.orderId}:${period}`, row.id as string);
    }
  };
  /** Nộp mọi kỳ 1..`upTo` trừ các kỳ `missed`. */
  const reportsExcept = (c: ReturnCtx, missed: number[], upTo = 10) =>
    addReports(
      c,
      Array.from({ length: upTo }, (_, i) => i + 1).filter(
        (period) => !missed.includes(period),
      ),
    );

  type RowKind =
    // vườn trả lời không kháng lúc `at` → FAULT, F = at
    | 'ACCEPTED'
    // vườn im lặng, hạn trả lời = at; bộ quét đã ghi (FAULT) hoặc chưa ghi (PENDING_REPLY, theo giờ vẫn là lỗi)
    | 'SILENT'
    | 'SILENT_UNRECORDED'
    // khách gửi lúc `at`, đang chờ vườn trả lời
    | 'AWAITING'
    // vườn kháng lúc `at` (hạn Admin = adminDueAt hoặc at + 72 giờ); `verdict` có → Admin đã phán lúc resolvedAt
    | 'APPEAL';

  interface RowSpec {
    plants: ('A' | 'B')[];
    period: number;
    kind: RowKind;
    at: string;
    createdAt?: string;
    adminDueAt?: string;
    verdict?: 'FAULT' | 'NOT_FAULT';
    resolvedAt?: string;
  }

  /** Ghi một phản ánh (trên báo cáo kỳ đã nộp) bằng SQL, mốc tính từ lúc nhận cây. */
  const addFeedback = async (c: ReturnCtx, spec: RowSpec) => {
    const id = c.order.orderId;
    const reportId = reportIds.get(`${id}:${spec.period}`);
    if (!reportId) throw new Error(`chưa có báo cáo kỳ ${spec.period}`);
    const silent = spec.kind === 'SILENT' || spec.kind === 'SILENT_UNRECORDED';
    // Lúc khách gửi: im lặng → 48 giờ trước hạn trả lời; chờ trả lời → đúng `at`; còn lại → 1 giờ trước lúc trả lời.
    const [createdBase, createdBack] = spec.createdAt
      ? [spec.createdAt, '0']
      : silent
        ? [spec.at, '48 hours']
        : spec.kind === 'AWAITING'
          ? [spec.at, '0']
          : [spec.at, '1 hour'];
    const [feedback] = await flow.sql(
      `WITH o AS (SELECT care_started_at AS s FROM service_orders WHERE id = $1)
       INSERT INTO care_report_feedbacks (service_order_id, care_report_id, period_index, created_by_account_id,
              created_at, reply_due_at, replied_at, reply_note, silent_recorded_at)
       SELECT $1, $2, $3, $4,
              o.s + $5::interval - $10::interval,
              CASE WHEN $7 THEN o.s + $6::interval
                   ELSE o.s + $5::interval - $10::interval + interval '48 hours' END,
              CASE WHEN $7 OR $8 THEN NULL ELSE o.s + $6::interval END,
              CASE WHEN $7 OR $8 THEN NULL ELSE 'Vườn giải trình' END,
              CASE WHEN $9 THEN o.s + $6::interval ELSE NULL END
         FROM o RETURNING id`,
      [
        id,
        reportId,
        spec.period,
        c.customer.accountId,
        createdBase,
        spec.at,
        silent,
        spec.kind === 'AWAITING',
        spec.kind === 'SILENT',
        createdBack,
      ],
    );
    for (const plant of spec.plants) {
      const plantId = plant === 'A' ? c.plantA : c.plantB;
      const outcome =
        spec.kind === 'ACCEPTED' || spec.kind === 'SILENT'
          ? 'FAULT'
          : spec.kind === 'APPEAL'
            ? (spec.verdict ?? 'PENDING_ADMIN')
            : 'PENDING_REPLY';
      // Mốc lỗi: trả lời không kháng / im lặng → at; Admin phán lỗi → lúc phán.
      const faultAt =
        spec.kind === 'ACCEPTED' || spec.kind === 'SILENT'
          ? spec.at
          : spec.verdict === 'FAULT'
            ? spec.resolvedAt!
            : null;
      await flow.sql(
        `WITH o AS (SELECT care_started_at AS s FROM service_orders WHERE id = $1)
         INSERT INTO care_report_feedback_plants (feedback_id, plant_id, parts, in_scope, appealed, outcome,
                fault_at, period_from_day, period_to_day, admin_due_at, resolved_at)
         SELECT $2, $3, '{ROOT}', $4, $5, $6,
                CASE WHEN $7::text IS NULL THEN NULL ELSE o.s + $7::interval END,
                $8, $9,
                CASE WHEN $5 THEN o.s + COALESCE($10::interval, $11::interval + interval '72 hours') ELSE NULL END,
                CASE WHEN $12::text IS NULL THEN NULL ELSE o.s + $12::interval END
           FROM o`,
        [
          id,
          feedback.id,
          plantId,
          silent || spec.kind === 'AWAITING' ? null : false,
          spec.kind === 'APPEAL',
          outcome,
          faultAt,
          (spec.period - 1) * 3 + 1,
          spec.period * 3,
          spec.adminDueAt ?? null,
          spec.at,
          spec.verdict ? spec.resolvedAt! : null,
        ],
      );
    }
    return feedback.id as string;
  };

  const press = (c: ReturnCtx, route: 'early' | 'fault' = 'fault') =>
    flow.post(
      `${c.order.orderId}/${route === 'early' ? 'early-return' : 'provider-fault-termination'}`,
      c.customer.auth,
    );

  const finish = async (c: ReturnCtx) => {
    await flow.returnToAwaiting(c);
    const done = await flow
      .post(`${c.order.orderId}/return/confirm`, c.customer.auth)
      .expect(200);
    expect(done.body.status).toBe('COMPLETED');
  };

  const money = (c: ReturnCtx, expected: MoneyExpected) =>
    expectMoneyInvariants(ctx, flow, c, expected);

  const orderRow = async (c: ReturnCtx) =>
    (
      await flow.sql(
        `SELECT o.fault_exit_at, o.fault_missed_days, o.service_end_at, p.cancelled_order_count,
                p.fault_verdict_count
           FROM service_orders o JOIN provider_profiles p ON p.id = o.provider_id WHERE o.id = $1`,
        [c.order.orderId],
      )
    )[0];

  const admin = () => flow.seed.admin();

  const resolveFeedback = async (
    feedbackId: string,
    plantIds: string[],
    fault: boolean,
    status = 200,
  ) =>
    http()
      .post(`${API}/admin/care-report-feedbacks/${feedbackId}/resolve`)
      .set((await admin()).auth)
      .send({
        plants: plantIds.map((plantId) => ({ plantId, fault })),
        note: 'Đối chiếu ảnh các kỳ, kết luận theo hồ sơ.',
      })
      .expect(status);

  // Đơn chăm đủ gói: lùi 31 ngày (mọi cửa sổ nộp đã đóng), nộp mọi kỳ trừ `missed`.
  const fullTerm = async (missed: number[] = []) => {
    const c = await monitored();
    await setNow(c, '31 days');
    await reportsExcept(c, missed);
    return c;
  };

  // Đơn bấm lấy về lúc `elapsed`, đã nộp các kỳ 1..upTo trừ `missed`.
  const pressedAt = async (
    elapsed: string,
    missed: number[] = [],
    upTo = 10,
  ) => {
    const c = await monitored();
    await setNow(c, elapsed);
    await reportsExcept(c, missed, upTo);
    return c;
  };

  // Phản ánh mặc định: cây A, kỳ 2 (ngày 4–6), vườn trả lời không kháng 20:00 06/12.
  const A_ACCEPTED_2: RowSpec = {
    plants: ['A'],
    period: 2,
    kind: 'ACCEPTED',
    at: at(6, 20),
  };

  // Mốc luật "bỏ 1 kỳ → gạch ô ở mọi đơn" (labor-facts.ts MISSED_REPORT_STRIKE_FROM): đơn đặt trước mốc giữ luật cũ.
  const STRIKE_FROM = '2026-12-19T04:20:00.000Z';
  const BEFORE_STRIKE_FROM = '2026-12-19T04:19:59.999Z';
  const setCreatedAt = (c: ReturnCtx, iso: string) =>
    flow.sql(`UPDATE service_orders SET created_at = $2 WHERE id = $1`, [
      c.order.orderId,
      iso,
    ]);
  // Đơn trước 13/12: bản chụp gói không có luật giám sát (vẫn có lộ trình + tần suất báo cáo → vẫn ghi kỳ bỏ lỡ).
  const dropMonitoringRules = (c: ReturnCtx) =>
    flow.sql(
      `UPDATE service_orders SET package_snapshot = package_snapshot - 'monitoringCommitments' WHERE id = $1`,
      [c.order.orderId],
    );
  // Nội dung thông báo "bỏ lỡ báo cáo kỳ" một tài khoản nhận (cũ trước).
  const missedBodies = async (accountId: string) =>
    (
      await flow.sql(
        `SELECT body FROM notifications WHERE account_id = $1 AND metadata->>'event' = 'REPORT_MISSED'
          ORDER BY created_at`,
        [accountId],
      )
    ).map((row) => row.body as string);
  // Mốc (gốc = lúc nhận cây) + khoảng, đọc từ DB để so tới mili-giây.
  const momentAt = async (c: ReturnCtx, elapsed: string) =>
    (
      (
        await flow.sql(
          `SELECT care_started_at + $2::interval AS t FROM service_orders WHERE id = $1`,
          [c.order.orderId, elapsed],
        )
      )[0].t as Date
    ).getTime();
  const nearMs = (iso: string, ms: number) =>
    expect(Math.abs(new Date(iso).getTime() - ms)).toBeLessThan(1);

  // ======================================================================================================
  describe('Nhóm 1 — chỉ có phản ánh', () => {
    it('1.1 vườn kháng, Admin phán không lỗi, chăm đủ gói (30 + 30) → 0 · 412.000 · 72.000', async () => {
      const c = await fullTerm();
      await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
        verdict: 'NOT_FAULT',
        resolvedAt: at(7, 10),
      });
      await finish(c);
      await money(c, {
        customer: '0',
        provider: '412000',
        platform: '72000',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('1.2 như 1.1, lấy về 09:00 08/12 (8 + 8) → 310.934 · 153.866 · 19.200, lấy về thường, bỏ đơn + 0', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
        verdict: 'NOT_FAULT',
        resolvedAt: at(7, 10),
      });
      const res = await press(c, 'early').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reason: 'CUSTOMER_EARLY',
        reasons: [],
        customerReceives: '310934',
      });
      await finish(c);
      await money(c, {
        customer: '310934',
        provider: '153866',
        platform: '19200',
        previewCustomerReceives: '310934',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    // Qua API thật: vườn trả lời → phân loại theo cờ rủi ro lúc nhận (cây A gắn cờ Lá).
    const riskFlow = async (parts: string[]) => {
      const c = await monitored();
      const id = c.order.orderId;
      await flow.sql(`UPDATE plants SET risk_parts = '{LEAF}' WHERE id = $1`, [
        c.plantA,
      ]);
      await setNow(c, at(6, 9));
      await addReports(c, [1, 2]);
      const created = await http()
        .post(`${API}/care-reports/${reportIds.get(`${id}:2`)}/feedback`)
        .set(c.customer.auth)
        .send({ plants: [{ plantId: c.plantA, parts }] })
        .expect(201);
      const replied = await http()
        .post(`${API}/care-report-feedbacks/${created.body.id}/reply`)
        .set(c.provider.auth)
        .send({
          note: 'Lá vàng do nắng gắt, vườn đã che lưới',
          photos: [
            {
              evidenceType: 'LEAF',
              photoUrl: `https://example.com/giai-trinh-${Math.random()}.jpg`,
            },
          ],
        })
        .expect(200);
      await setNow(c, '31 days');
      await addReports(c, [3, 4, 5, 6, 7, 8, 9, 10]);
      await finish(c);
      return { c, replied: replied.body as Record<string, any> };
    };

    it('1.3 mọi bộ phận phản ánh nằm trong cờ → NO_DEDUCTION, 0 · 412.000 · 72.000; Lá + Rễ mà chỉ Lá trong cờ → lỗi vườn, 21.200 · 394.400 · 68.400', async () => {
      const inScope = await riskFlow(['LEAF']);
      expect(inScope.replied.plants[0]).toMatchObject({
        outcome: 'NO_DEDUCTION',
        faultAt: null,
        exitRightUntil: null,
      });
      await money(inScope.c, {
        customer: '0',
        provider: '412000',
        platform: '72000',
        faultExit: false,
      });

      const partly = await riskFlow(['LEAF', 'ROOT']);
      expect(partly.replied.plants[0].outcome).toBe('FAULT');
      expect(partly.replied.plants[0].exitRightUntil).toEqual(
        new Date(
          new Date(partly.replied.plants[0].faultAt as string).getTime() +
            48 * 3600 * 1000,
        ).toISOString(),
      );
      // Báo khách có quyền lấy về (chưa bấm, đang chăm, trước hạn chăm).
      expect(
        await flow.notices(
          partly.c.customer.accountId,
          'CARE_FEEDBACK_EXIT_RIGHT',
        ),
      ).toHaveLength(1);
      await money(partly.c, {
        customer: '21200',
        provider: '394400',
        platform: '68400',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('1.4 vườn trả lời không kháng, khách không lấy về, chăm đủ gói (27 + 30) → 21.200 · 394.400 · 68.400; 60.000 của vườn; bỏ đơn + 0', async () => {
      const c = await fullTerm();
      await addFeedback(c, A_ACCEPTED_2);
      await finish(c);
      await money(c, {
        customer: '21200',
        provider: '394400',
        platform: '68400',
        faultExit: false,
        cancelledOrders: 0,
      });
      const [pickup] = await flow.sql(
        `SELECT status FROM payment_components WHERE service_order_id = $1 AND component_type = 'PICKUP_FEE'`,
        [c.order.orderId],
      );
      expect(pickup.status).not.toBe('REFUNDED');
    });

    it('1.5 + 5.1 F = 20:00 06/12, lấy về 09:00 08/12 (3 + 8, qua cửa) → 406.267 · 64.533 · 13.200; xem trước 2 thẻ = bấm = lệnh chi; bỏ đơn + 1', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      await addFeedback(c, A_ACCEPTED_2);
      const before = await flow.detail(c.order.orderId, c.customer.auth);
      expect(before.earlyReturnPreview).toMatchObject({
        reason: 'PROVIDER_FAULT',
        reasons: ['CARE_FEEDBACK_FAULT'],
        customerReceives: '406267',
        pickupFeeRefunded: '60000',
        missedDaysDeducted: 0,
      });
      expect(before.providerFaultPreview).toMatchObject({
        customerReceives: '406267',
        missedRunDays: 0,
      });
      expect(before.earlyReturnPreview.feedbackExitUntil).toEqual(
        expect.any(String),
      );
      const res = await press(c, 'fault').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reason: 'PROVIDER_FAULT',
        reasons: ['CARE_FEEDBACK_FAULT'],
        customerReceives: '406267',
        faultExitAt: res.body.serviceEndAt,
      });
      const row = await orderRow(c);
      expect(row.fault_missed_days).toBeNull();
      expect(row.cancelled_order_count).toBe(1);
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        const [notice] = await flow.notices(
          accountId,
          'PROVIDER_FAULT_TERMINATED',
        );
        expect(notice.metadata.reasons).toEqual(['CARE_FEEDBACK_FAULT']);
      }
      await finish(c);
      await money(c, {
        customer: '406267',
        provider: '64533',
        platform: '13200',
        previewCustomerReceives: '406267',
        faultExit: true,
        cancelledOrders: 1,
      });
      // Khối labor: cây A mất ngày 4–8 do phản ánh kỳ 2.
      const labor = (await flow.detail(c.order.orderId, c.customer.auth))
        .labor as Record<string, any>;
      const plantA = (labor.plants as Record<string, any>[]).find(
        (plant) => plant.plantId === c.plantA,
      );
      expect(plantA).toMatchObject({
        paidDays: 3,
        unpaidDays: 5,
        gaps: [
          expect.objectContaining({
            fromDay: 4,
            toDay: 8,
            reason: 'CARE_FEEDBACK_FAULT',
            periodIndex: 2,
          }),
        ],
      });
    });

    it('1.6 như 1.5 cho cả 2 cây (3 + 3) → 441.600 · 35.200 · 7.200', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      await addFeedback(c, { ...A_ACCEPTED_2, plants: ['A', 'B'] });
      await press(c, 'fault').expect(200);
      await finish(c);
      await money(c, {
        customer: '441600',
        provider: '35200',
        platform: '7200',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('1.7 F = 10:00 05/12, lấy về 09:00 08/12 — hết quyền (5 + 8, thường) → 332.134 · 136.266 · 15.600; nút "vườn có lỗi" → 409', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      await addFeedback(c, { ...A_ACCEPTED_2, at: at(5, 10) });
      const blocked = await press(c, 'fault').expect(409);
      expect(blocked.body.message).toBe('PROVIDER_FAULT_NOT_REACHED');
      expect((await orderRow(c)).service_end_at).toBeNull();
      const res = await press(c, 'early').expect(200);
      expect(res.body.earlyReturn.reason).toBe('CUSTOMER_EARLY');
      await finish(c);
      await money(c, {
        customer: '332134',
        provider: '136266',
        platform: '15600',
        previewCustomerReceives: '332134',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('1.8 vườn im lặng: chăm đủ gói → 21.200 · 394.400 · 68.400; F = 09:00 08/12, lấy về 07:59 09/12 (3 + 8) → 406.267 · 64.533 · 13.200 (bộ quét chưa ghi im lặng)', async () => {
      const full = await fullTerm();
      await addFeedback(full, {
        plants: ['A'],
        period: 2,
        kind: 'SILENT',
        at: at(8, 9),
      });
      await finish(full);
      await money(full, {
        customer: '21200',
        provider: '394400',
        platform: '68400',
        faultExit: false,
      });

      // 08:00 09/12 đúng tròn 8 ngày; bấm qua API trễ vài mili-giây sẽ thành ngày 9 → dùng 07:59.
      const c = await pressedAt(at(9, 7, 59), [], 2);
      await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'SILENT_UNRECORDED',
        at: at(8, 9),
      });
      const res = await press(c, 'fault').expect(200);
      expect(res.body.earlyReturn.usedDays).toBe(8);
      // Bộ quét ghi im lặng sau khi bấm → không +1 bỏ đơn lần hai.
      await deadlines.recordSilentFeedbacks(new Date());
      await finish(c);
      await money(c, {
        customer: '406267',
        provider: '64533',
        platform: '13200',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('1.9 Admin lật dòng im lặng thành không lỗi (khách chưa bấm), chăm đủ gói → 0 · 412.000 · 72.000', async () => {
      const c = await pressedAt(at(9, 9), [], 3);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'SILENT',
        at: at(8, 9),
      });
      await resolveFeedback(feedbackId, [c.plantA], false);
      await setNow(c, '31 days');
      await addReports(c, [4, 5, 6, 7, 8, 9, 10]);
      await finish(c);
      await money(c, {
        customer: '0',
        provider: '412000',
        platform: '72000',
        faultExit: false,
      });
      const [row] = await flow.sql(
        `SELECT outcome, fault_at FROM care_report_feedback_plants WHERE feedback_id = $1`,
        [feedbackId],
      );
      // Dòng bị lật vẫn giữ mốc lỗi trong DB nhưng không gạch ô.
      expect(row.outcome).toBe('NOT_FAULT');
      expect(row.fault_at).not.toBeNull();
    });

    it('1.10 phản ánh kỳ 10 (ngày 28–30) lúc 09:00 31/12, vườn không kháng (27 + 30) → 21.200 · 394.400 · 68.400', async () => {
      const c = await fullTerm();
      await addFeedback(c, {
        plants: ['A'],
        period: 10,
        kind: 'ACCEPTED',
        at: at(31, 10),
        createdAt: at(31, 9),
      });
      await finish(c);
      await money(c, {
        customer: '21200',
        provider: '394400',
        platform: '68400',
        faultExit: false,
      });
    });

    it('1.11 cây A có 2 dòng lỗi: kỳ 1 (hết quyền) + kỳ 3 (còn quyền), lấy về ngày 10 (3 + 10) → 392.134 · 76.266 · 15.600', async () => {
      const c = await pressedAt(at(10, 9), [], 3);
      await addFeedback(c, {
        plants: ['A'],
        period: 1,
        kind: 'ACCEPTED',
        at: at(4, 9),
      });
      await addFeedback(c, {
        plants: ['A'],
        period: 3,
        kind: 'ACCEPTED',
        at: at(9, 20),
      });
      await press(c, 'fault').expect(200);
      await finish(c);
      await money(c, {
        customer: '392134',
        provider: '76266',
        platform: '15600',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('1.12 trần 72 giờ: kháng 20:00 06/12, lấy về 09:00 12/12 (lúc đó còn chờ → lấy về thường), Admin phán lỗi trễ (6 + 12, thành qua cửa) → 356.800 · 105.600 · 21.600', async () => {
      const c = await pressedAt(at(12, 9), [], 3);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
      });
      const before = await flow.detail(c.order.orderId, c.customer.auth);
      expect(before.earlyReturnPreview).toMatchObject({
        pendingFeedback: true,
        reason: 'CUSTOMER_EARLY',
      });
      const res = await press(c, 'early').expect(200);
      expect(res.body.earlyReturn.reason).toBe('CUSTOMER_EARLY');
      expect((await orderRow(c)).cancelled_order_count).toBe(0);
      await flow.returnToAwaiting(c);
      const blocked = await flow
        .post(`${c.order.orderId}/return/confirm`, c.customer.auth)
        .expect(409);
      expect(blocked.body.message).toBe('CARE_FEEDBACK_PENDING');
      await resolveFeedback(feedbackId, [c.plantA], true);
      const row = await orderRow(c);
      expect(row.fault_exit_at).not.toBeNull();
      expect(row.cancelled_order_count).toBe(1);
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        expect(
          await flow.notices(accountId, 'EARLY_RETURN_BECAME_FAULT_EXIT'),
        ).toHaveLength(1);
      }
      await flow
        .post(`${c.order.orderId}/return/confirm`, c.customer.auth)
        .expect(200);
      await money(c, {
        customer: '356800',
        provider: '105600',
        platform: '21600',
        faultExit: true,
        cancelledOrders: 1,
      });
    });
  });

  // ======================================================================================================
  describe('Nhóm 2 — chỉ có bỏ báo cáo', () => {
    it('2.1 [mọi đơn] bỏ kỳ 2, chăm đủ gói (27 + 27) → 42.400 · 376.800 · 64.800', async () => {
      const c = await fullTerm([2]);
      await finish(c);
      await money(c, {
        customer: '42400',
        provider: '376800',
        platform: '64800',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('2.2 [mọi đơn] nộp kỳ 1, bỏ kỳ 2, lấy về 20:00 08/12, cửa đóng (chuỗi 3 ngày) → 353.334 · 118.666 · 12.000; bỏ đơn + 0', async () => {
      const c = await pressedAt(at(8, 20), [2], 2);
      const blocked = await press(c, 'fault').expect(409);
      expect(blocked.body.message).toBe('PROVIDER_FAULT_NOT_REACHED');
      await press(c, 'early').expect(200);
      await finish(c);
      await money(c, {
        customer: '353334',
        provider: '118666',
        platform: '12000',
        previewCustomerReceives: '353334',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('2.3 [mọi đơn] bỏ kỳ 1 và kỳ 3 (không liền), chăm đủ gói (24 + 24) → 84.800 · 341.600 · 57.600', async () => {
      const c = await fullTerm([1, 3]);
      await finish(c);
      await money(c, {
        customer: '84800',
        provider: '341600',
        platform: '57600',
        faultExit: false,
      });
    });

    it('2.4 không nộp gì, lấy về 20:00 08/12 qua cửa (2 + 2) → 455.734 · 23.466 · 4.800 (số PR #124); fault_missed_days 6', async () => {
      const c = await pressedAt(at(8, 20), [1, 2], 2);
      const res = await press(c, 'fault').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reasons: ['MISSED_REPORTS'],
        missedDaysDeducted: 6,
        customerReceives: '455734',
      });
      expect((await orderRow(c)).fault_missed_days).toBe(6);
      await finish(c);
      await money(c, {
        customer: '455734',
        provider: '23466',
        platform: '4800',
        previewCustomerReceives: '455734',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('2.6 bỏ kỳ 1, nộp kỳ 2, bỏ kỳ 3 + 4, lấy về 20:00 14/12 (5 + 5) → 413.334 · 58.666 · 12.000; fault_missed_days 9', async () => {
      const c = await pressedAt(at(14, 20), [1, 3, 4], 4);
      await press(c, 'fault').expect(200);
      expect((await orderRow(c)).fault_missed_days).toBe(9);
      await finish(c);
      await money(c, {
        customer: '413334',
        provider: '58666',
        platform: '12000',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('2.7 sau hạn chăm: bỏ kỳ 9 + 10, bấm nút thường sau hạn (24 + 24) → 144.800 · 281.600 · 57.600', async () => {
      // 09:00 01/01 (hạn chăm 08:00 31/12; cửa sổ kỳ 10 đóng hết ngày 31 → bấm ngày 32 chắc chắn đã đóng).
      const c = await pressedAt(at(32, 20), [9, 10]);
      const res = await press(c, 'early').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reason: 'PROVIDER_FAULT',
        reasons: ['MISSED_REPORTS'],
        usedDays: 30,
      });
      await finish(c);
      await money(c, {
        customer: '144800',
        provider: '281600',
        platform: '57600',
        faultExit: true,
        cancelledOrders: 1,
      });
    });
  });

  // ======================================================================================================
  describe('Nhóm 3 — mốc biên', () => {
    it('3.1 48 giờ (lệch 1 phút): còn trong 48 giờ (3 + 8) → 406.267 · 64.533 · 13.200; vừa quá (5 + 8) → 332.134 · 136.266 · 15.600 và nút "vườn có lỗi" → 409', async () => {
      // Phản ánh 08:45 06/12, vườn trả lời không kháng 09:00 06/12 (F).
      const row = (): RowSpec => ({
        plants: ['A'],
        period: 2,
        kind: 'ACCEPTED',
        at: at(6, 9),
        createdAt: at(6, 8, 45),
      });
      // T − F = 47 giờ 59 phút (F = 09:00 06/12 → T = 08:59 08/12).
      const within = await pressedAt('7 days 0 hours 59 minutes', [], 2);
      await addFeedback(within, row());
      await press(within, 'fault').expect(200);
      await finish(within);
      await money(within, {
        customer: '406267',
        provider: '64533',
        platform: '13200',
        faultExit: true,
        cancelledOrders: 1,
      });

      const late = await pressedAt('7 days 1 hour 1 minute', [], 2);
      await addFeedback(late, row());
      const blocked = await press(late, 'fault').expect(409);
      expect(blocked.body.message).toBe('PROVIDER_FAULT_NOT_REACHED');
      await press(late, 'early').expect(200);
      await finish(late);
      await money(late, {
        customer: '332134',
        provider: '136266',
        platform: '15600',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('3.2 48 giờ có kỳ bỏ lỡ: bỏ kỳ 1, cây A lỗi kỳ 2 (F = 09:00 06/12) — trong 48 giờ (0 + 5) → 448.667 · 29.333 · 6.000; vừa quá [mọi đơn] (2 + 5) → 374.534 · 101.066 · 8.400', async () => {
      const row: RowSpec = {
        plants: ['A'],
        period: 2,
        kind: 'ACCEPTED',
        at: at(6, 9),
      };
      const within = await pressedAt('7 days 0 hours 59 minutes', [1], 2);
      await addFeedback(within, row);
      const res = await press(within, 'fault').expect(200);
      expect(res.body.earlyReturn.reasons).toEqual(['CARE_FEEDBACK_FAULT']);
      await finish(within);
      await money(within, {
        customer: '448667',
        provider: '29333',
        platform: '6000',
        faultExit: true,
        cancelledOrders: 1,
      });

      const late = await pressedAt('7 days 1 hour 1 minute', [1], 2);
      await addFeedback(late, row);
      await press(late, 'early').expect(200);
      await finish(late);
      await money(late, {
        customer: '374534',
        provider: '101066',
        platform: '8400',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('3.3 6 ngày: không nộp gì, mới 1 kỳ đóng → nút "vườn có lỗi" 409, không ghi gì; đủ 2 kỳ → bấm được', async () => {
      const c = await pressedAt(at(6, 9), [1], 1);
      const blocked = await press(c, 'fault').expect(409);
      expect(blocked.body.message).toBe('PROVIDER_FAULT_NOT_REACHED');
      const row = await orderRow(c);
      expect(row).toMatchObject({
        service_end_at: null,
        fault_exit_at: null,
        cancelled_order_count: 0,
      });
      await setNow(c, at(8, 20));
      await press(c, 'fault').expect(200);
      await finish(c);
      await money(c, {
        customer: '455734',
        provider: '23466',
        platform: '4800',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('3.4 hạn chăm: kỳ 10 cây A lỗi (F = 10:00 30/12) — bấm trước hạn (27 + 30, qua cửa) → 81.200 · 334.400 · 68.400; tới hạn → 2 nút 409, kết thúc thường → 21.200 · 394.400 · 68.400', async () => {
      const row: RowSpec = {
        plants: ['A'],
        period: 10,
        kind: 'ACCEPTED',
        at: at(30, 10),
      };
      const before = await pressedAt(at(31, 7));
      await addFeedback(before, row);
      const res = await press(before, 'early').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reason: 'PROVIDER_FAULT',
        usedDays: 30,
      });
      await finish(before);
      await money(before, {
        customer: '81200',
        provider: '334400',
        platform: '68400',
        faultExit: true,
        cancelledOrders: 1,
      });

      const due = await pressedAt(at(31, 9));
      await addFeedback(due, row);
      const view = await flow.detail(due.order.orderId, due.customer.auth);
      expect(view.earlyReturnPreview).toBeNull();
      expect(view.providerFaultPreview).toBeNull();
      expect((await press(due, 'early').expect(409)).body.message).toBe(
        'CARE_ALREADY_DUE',
      );
      expect((await press(due, 'fault').expect(409)).body.message).toBe(
        'PROVIDER_FAULT_NOT_REACHED',
      );
      await finish(due);
      await money(due, {
        customer: '21200',
        provider: '394400',
        platform: '68400',
        faultExit: false,
        cancelledOrders: 0,
      });
    });
  });

  // ======================================================================================================
  describe('Nhóm 4 — cửa gộp (bỏ báo cáo + phản ánh trong cùng đơn)', () => {
    it('4.1 lỗi cũ hết quyền + cửa mở vì bỏ báo cáo: kỳ 1 cây A lỗi (F = 10:00 03/12), bỏ kỳ 2 + 3, bấm 20:00 11/12 (2 + 5) → 434.534 · 41.066 · 8.400', async () => {
      const c = await pressedAt(at(11, 20), [2, 3], 3);
      await addFeedback(c, {
        plants: ['A'],
        period: 1,
        kind: 'ACCEPTED',
        at: at(3, 10),
      });
      const res = await press(c, 'fault').expect(200);
      expect(res.body.earlyReturn.reasons).toEqual(['MISSED_REPORTS']);
      await finish(c);
      await money(c, {
        customer: '434534',
        provider: '41066',
        platform: '8400',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('4.2 hai lý do cùng mở: Admin phán lỗi trễ 08:00 14/12, bỏ kỳ 3 + 4, bấm 20:00 14/12 (5 + 8) → 392.134 · 76.266 · 15.600; 1 lần 60.000, bỏ đơn + 1', async () => {
      const c = await pressedAt(at(14, 20), [3, 4], 4);
      await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
        adminDueAt: at(9, 20),
        verdict: 'FAULT',
        resolvedAt: at(14, 8),
      });
      const res = await press(c, 'fault').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reasons: ['MISSED_REPORTS', 'CARE_FEEDBACK_FAULT'],
        pickupFeeRefunded: '60000',
        customerReceives: '392134',
      });
      expect((await orderRow(c)).fault_missed_days).toBe(6);
      await finish(c);
      await money(c, {
        customer: '392134',
        provider: '76266',
        platform: '15600',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    const appealThenPress = async () => {
      const c = await pressedAt(at(14, 20), [3, 4], 4);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
        adminDueAt: at(9, 20),
      });
      await press(c, 'fault').expect(200);
      expect((await orderRow(c)).cancelled_order_count).toBe(1);
      await flow.returnToAwaiting(c);
      const blocked = await flow
        .post(`${c.order.orderId}/return/confirm`, c.customer.auth)
        .expect(409);
      expect(blocked.body.message).toBe('CARE_FEEDBACK_PENDING');
      expect(await flow.disbursements(c.order.orderId)).toEqual([]);
      return { c, feedbackId };
    };

    it('4.3 như 4.2 nhưng bấm trước khi Admin phán → 409 chờ; Admin phán lỗi (trễ) → 392.134 · 76.266 · 15.600; phán không lỗi (8 + 8) → 370.934 · 93.866 · 19.200; bỏ đơn vẫn + 1', async () => {
      const fault = await appealThenPress();
      await resolveFeedback(fault.feedbackId, [fault.c.plantA], true);
      await flow
        .post(`${fault.c.order.orderId}/return/confirm`, fault.c.customer.auth)
        .expect(200);
      await money(fault.c, {
        customer: '392134',
        provider: '76266',
        platform: '15600',
        faultExit: true,
        cancelledOrders: 1,
      });

      const clear = await appealThenPress();
      await resolveFeedback(clear.feedbackId, [clear.c.plantA], false);
      await flow
        .post(`${clear.c.order.orderId}/return/confirm`, clear.c.customer.auth)
        .expect(200);
      await money(clear.c, {
        customer: '370934',
        provider: '93866',
        platform: '19200',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('4.4 cửa mở vì phản ánh, kỳ 3 bỏ lỡ nằm trong khoảng gạch dài: Admin phán lỗi đúng hạn 07:00 11/12, bấm 09:00 12/12 (3 + 9) → 399.200 · 70.400 · 14.400; fault_missed_days null', async () => {
      const c = await pressedAt(at(12, 9), [3], 3);
      await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(8, 8),
        createdAt: at(7, 9),
        adminDueAt: at(11, 8),
        verdict: 'FAULT',
        resolvedAt: at(11, 7),
      });
      const res = await press(c, 'fault').expect(200);
      expect(res.body.earlyReturn.reasons).toEqual(['CARE_FEEDBACK_FAULT']);
      expect((await orderRow(c)).fault_missed_days).toBeNull();
      await finish(c);
      await money(c, {
        customer: '399200',
        provider: '70400',
        platform: '14400',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('4.5 [mọi đơn] bỏ kỳ 1, cây A lỗi kỳ 2, chăm đủ gói (24 + 27) → 63.600 · 359.200 · 61.200 (lấy về trong 48 giờ = ca 3.2)', async () => {
      const c = await fullTerm([1]);
      await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'ACCEPTED',
        at: at(6, 9),
      });
      await finish(c);
      await money(c, {
        customer: '63600',
        provider: '359200',
        platform: '61200',
        faultExit: false,
      });
    });

    it('4.6 khách bấm trước (10:00 06/12, U = 6), vườn im lặng sau → thành qua cửa tại F (3 + 6) → 420.400 · 52.800 · 10.800', async () => {
      const c = await pressedAt(at(6, 10), [], 1);
      await addReports(c, [2]);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'AWAITING',
        at: at(6, 9),
      });
      const res = await press(c, 'early').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reason: 'CUSTOMER_EARLY',
        pendingFeedback: true,
        customerReceives: '339200',
        ifFault: expect.objectContaining({ customerReceives: '420400' }),
      });
      // Vườn chưa chốt được phiếu trả khi còn chờ trả lời (PR1).
      await flow
        .post(`${c.order.orderId}/return/start`, c.provider.auth)
        .expect(200);
      for (const plantId of c.order.plantIds) {
        await flow
          .post(
            `${c.order.orderId}/return/plants/${plantId}/assess`,
            c.provider.auth,
            {
              checklist: { leaf: 'xanh' },
              photos: [{ photoUrl: 'https://example.com/out.jpg' }],
            },
          )
          .expect(201);
      }
      const blocked = await flow
        .post(`${c.order.orderId}/return/complete`, c.provider.auth)
        .expect(409);
      expect(blocked.body.message).toBe('CARE_FEEDBACK_PENDING');

      // Hạn trả lời (= F) ngay sau lúc bấm → bộ quét ghi im lặng → lần lấy về thành qua cửa tại F.
      await flow.sql(
        `UPDATE care_report_feedbacks f SET reply_due_at = o.service_end_at + interval '5 milliseconds'
           FROM service_orders o WHERE f.id = $1 AND o.id = f.service_order_id`,
        [feedbackId],
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await deadlines.recordSilentFeedbacks(new Date())).toBe(1);
      const [moments] = await flow.sql(
        `SELECT o.fault_exit_at = f.reply_due_at AS at_f FROM service_orders o
           JOIN care_report_feedbacks f ON f.service_order_id = o.id WHERE f.id = $1`,
        [feedbackId],
      );
      expect(moments.at_f).toBe(true);
      expect((await orderRow(c)).cancelled_order_count).toBe(1);
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        expect(
          await flow.notices(accountId, 'EARLY_RETURN_BECAME_FAULT_EXIT'),
        ).toHaveLength(1);
      }
      await flow
        .post(`${c.order.orderId}/return/complete`, c.provider.auth)
        .expect(200);
      await flow
        .post(`${c.order.orderId}/return/confirm`, c.customer.auth)
        .expect(200);
      await money(c, {
        customer: '420400',
        provider: '52800',
        platform: '10800',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    const appealPressed = async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
      });
      await press(c, 'early').expect(200);
      await flow.returnToAwaiting(c);
      const blocked = await flow
        .post(`${c.order.orderId}/return/confirm`, c.customer.auth)
        .expect(409);
      expect(blocked.body.message).toBe('CARE_FEEDBACK_PENDING');
      // Bộ quét tự xác nhận 48 giờ bỏ qua đơn còn dòng chờ (không ném lỗi).
      await flow.sql(
        `UPDATE handovers SET customer_confirm_due_at = now() - interval '1 minute'
          WHERE service_order_id = $1 AND handover_type = 'OUT'`,
        [c.order.orderId],
      );
      expect(await deadlines.autoConfirmReturns()).toBe(0);
      return { c, feedbackId };
    };

    it('4.7 vườn kháng, khách lấy về 09:00 08/12 → xác nhận 409, bộ quét bỏ qua; Admin phán không lỗi → 310.934 · 153.866 · 19.200, bỏ đơn + 0; phán lỗi đúng hạn → 406.267 · 64.533 · 13.200, bỏ đơn + 1', async () => {
      const clear = await appealPressed();
      await resolveFeedback(clear.feedbackId, [clear.c.plantA], false);
      expect(await deadlines.autoConfirmReturns()).toBe(1);
      await money(clear.c, {
        customer: '310934',
        provider: '153866',
        platform: '19200',
        faultExit: false,
        cancelledOrders: 0,
      });

      const fault = await appealPressed();
      await resolveFeedback(fault.feedbackId, [fault.c.plantA], true);
      expect(await deadlines.autoConfirmReturns()).toBe(1);
      await money(fault.c, {
        customer: '406267',
        provider: '64533',
        platform: '13200',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('4.8 sau hạn chăm: kỳ 8 cây A lỗi (F = 20:00 24/12), bỏ kỳ 9 + 10, bấm sau hạn (21 + 24) → 166.000 · 264.000 · 54.000', async () => {
      const c = await pressedAt(at(32, 20), [9, 10]);
      await addFeedback(c, {
        plants: ['A'],
        period: 8,
        kind: 'ACCEPTED',
        at: at(24, 20),
      });
      await press(c, 'fault').expect(200);
      await finish(c);
      await money(c, {
        customer: '166000',
        provider: '264000',
        platform: '54000',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('4.9 + 4.10 nút thường khi cửa mở (dựng như 1.5) → cùng 406.267 · 64.533 · 13.200, PROVIDER_FAULT; bấm lần hai (nút nào cũng vậy) → 409, bỏ đơn không tăng', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      await addFeedback(c, A_ACCEPTED_2);
      const res = await press(c, 'early').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reason: 'PROVIDER_FAULT',
        customerReceives: '406267',
      });
      for (const route of ['early', 'fault'] as const) {
        expect((await press(c, route).expect(409)).body.message).toBe(
          'EARLY_RETURN_ALREADY_REQUESTED',
        );
      }
      expect((await orderRow(c)).cancelled_order_count).toBe(1);
      await finish(c);
      await money(c, {
        customer: '406267',
        provider: '64533',
        platform: '13200',
        previewCustomerReceives: '406267',
        faultExit: true,
        cancelledOrders: 1,
      });
    });
  });

  // ======================================================================================================
  describe('Nhóm 5 — xem trước = tiền thật', () => {
    it('5.2 còn chờ vườn trả lời: số chính 310.934, ifFault 406.267, pendingFeedback = true', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'AWAITING',
        at: at(8, 8),
      });
      const view = await flow.detail(c.order.orderId, c.customer.auth);
      expect(view.earlyReturnPreview).toMatchObject({
        pendingFeedback: true,
        customerReceives: '310934',
        ifFault: expect.objectContaining({ customerReceives: '406267' }),
      });
    });

    it('5.3 [mọi đơn] nộp kỳ 1, bỏ kỳ 2, mở màn 20:00 08/12 (bộ quét chưa ghi kỳ bỏ lỡ) → xem trước 353.334 = chia thật', async () => {
      const c = await pressedAt(at(8, 20), [2], 2);
      expect(
        await flow.sql(
          `SELECT 1 FROM care_report_misses WHERE service_order_id = $1`,
          [c.order.orderId],
        ),
      ).toEqual([]);
      const view = await flow.detail(c.order.orderId, c.customer.auth);
      expect(view.earlyReturnPreview.customerReceives).toBe('353334');
      await press(c, 'early').expect(200);
      await finish(c);
      await money(c, {
        customer: '353334',
        provider: '118666',
        platform: '12000',
        previewCustomerReceives: '353334',
        faultExit: false,
      });
    });
  });

  // ======================================================================================================
  describe('Nhóm 6 — tranh chấp sau khi cây về (không trừ hai lần)', () => {
    const openDispute = async (c: ReturnCtx, plantIds: string[]) => {
      const opened = await flow
        .post(`${c.order.orderId}/dispute`, c.customer.auth, {
          reason: 'Cây yếu sau kỳ chăm',
          description: 'Nhận lại cây thì rễ thâm, lá vàng.',
          plantIds,
          evidence: [
            {
              photoUrl: 'https://example.com/re-tham.jpg',
              plantId: plantIds[0],
            },
          ],
        })
        .expect(201);
      return opened.body.disputeId as string;
    };

    const escalate = async (disputeId: string) => {
      await flow.sql(
        `UPDATE disputes SET negotiation_due_at = now() - interval '1 minute' WHERE id = $1`,
        [disputeId],
      );
      expect(
        await ctx.dataSource.transaction((manager) =>
          ctx.app
            .get(DisputesService)
            .escalateDispute(manager, disputeId, new Date()),
        ),
      ).toBe(true);
    };

    const adjudicate = async (
      disputeId: string,
      verdicts: [string, string][],
      status = 200,
    ) =>
      http()
        .post(`${API}/admin/disputes/${disputeId}/resolve`)
        .set((await admin()).auth)
        .send({
          plants: verdicts.map(([plantId, verdict]) => ({ plantId, verdict })),
          note: 'Đối chiếu ảnh nhận và trả: kết luận theo từng cây.',
        })
        .expect(status);

    const caps = async (c: ReturnCtx, auth: Auth = c.customer.auth) =>
      (
        await http()
          .get(`${API}/orders/${c.order.orderId}/dispute`)
          .set(auth)
          .expect(200)
      ).body.caps as { refundCap: string };

    // Dựng đơn ca 1.4 (chăm đủ gói, cây A lỗi kỳ 2) tới lúc khách mở tranh chấp.
    const case14 = async (plants: ('A' | 'B')[]) => {
      const c = await fullTerm();
      await addFeedback(c, A_ACCEPTED_2);
      await flow.returnToAwaiting(c);
      const ids = plants.map((p) => (p === 'A' ? c.plantA : c.plantB));
      return { c, disputeId: await openDispute(c, ids), ids };
    };

    it('6.1 ca 1.4 + Admin phán cả 2 cây lỗi → 424.000 · 60.000 · 0, fault_verdict_count + 1; chỉ cây A → 212.000 · 236.000 · 36.000; chỉ cây B → 233.200 · 218.400 · 32.400', async () => {
      const both = await case14(['A', 'B']);
      await escalate(both.disputeId);
      await adjudicate(
        both.disputeId,
        both.ids.map((id) => [id, 'SERVICE_FAULT']),
      );
      await money(both.c, {
        customer: '424000',
        provider: '60000',
        platform: '0',
        refundBeforeDispute: '21200',
        disputeLine: '402800',
        faultExit: false,
      });
      expect((await orderRow(both.c)).fault_verdict_count).toBe(1);

      for (const [plant, expected] of [
        ['A', ['212000', '236000', '36000', '190800']],
        ['B', ['233200', '218400', '32400', '212000']],
      ] as const) {
        const one = await case14([plant]);
        await escalate(one.disputeId);
        await adjudicate(one.disputeId, [[one.ids[0], 'SERVICE_FAULT']]);
        await money(one.c, {
          customer: expected[0],
          provider: expected[1],
          platform: expected[2],
          refundBeforeDispute: '21200',
          disputeLine: expected[3],
          faultExit: false,
        });
      }
    });

    it('6.2 ca 1.5 + Admin phán cây A lỗi → hoàn thêm 20.000 → 427.467 · 46.933 · 9.600 (dòng 21.200); cả 2 cây → 484.000 · 0 · 0', async () => {
      for (const [plants, expected] of [
        [['A'], ['427467', '46933', '9600', '21200']],
        [
          ['A', 'B'],
          ['484000', '0', '0', '77733'],
        ],
      ] as const) {
        const c = await pressedAt(at(8, 9), [], 2);
        await addFeedback(c, A_ACCEPTED_2);
        await press(c, 'fault').expect(200);
        await flow.returnToAwaiting(c);
        const ids = plants.map((p) => (p === 'A' ? c.plantA : c.plantB));
        const disputeId = await openDispute(c, ids);
        await escalate(disputeId);
        await adjudicate(
          disputeId,
          ids.map((id) => [id, 'SERVICE_FAULT']),
        );
        await money(c, {
          customer: expected[0],
          provider: expected[1],
          platform: expected[2],
          refundBeforeDispute: '406267',
          disputeLine: expected[3],
          faultExit: true,
          cancelledOrders: 1,
        });
      }
    });

    it('6.3 ca 1.4 + thương lượng: trần 380.000; đề nghị 380.001 → OFFER_EXCEEDS_CAP; đồng ý 380.000 → 424.000 · 60.000 · 0', async () => {
      const { c } = await case14(['A', 'B']);
      expect((await caps(c)).refundCap).toBe('380000');
      const over = await flow
        .post(`${c.order.orderId}/dispute/offers`, c.provider.auth, {
          refundAmount: '380001',
          compensationAmount: '0',
        })
        .expect(400);
      expect(over.body.message).toBe('OFFER_EXCEEDS_CAP');
      const offer = await flow
        .post(`${c.order.orderId}/dispute/offers`, c.provider.auth, {
          refundAmount: '380000',
          compensationAmount: '0',
        })
        .expect(201);
      await flow
        .post(
          `${c.order.orderId}/dispute/offers/${offer.body.offerId}/accept`,
          c.customer.auth,
        )
        .expect(200);
      await money(c, {
        customer: '424000',
        provider: '60000',
        platform: '0',
        refundBeforeDispute: '21200',
        disputeLine: '402800',
        faultExit: false,
      });
    });

    it('6.4 lấy về thường 09:00 08/12 (không phản ánh) + Admin phán cây A lỗi → 60.000 về khách → 427.467 · 46.933 · 9.600 (dòng 116.533); cả 2 cây → 484.000 · 0 · 0 (dòng 173.066); đồng ý đề nghị → 60.000 vẫn của vườn', async () => {
      for (const [plants, expected] of [
        [['A'], ['427467', '46933', '9600', '116533']],
        [
          ['A', 'B'],
          ['484000', '0', '0', '173066'],
        ],
      ] as const) {
        const c = await pressedAt(at(8, 9), [], 2);
        await press(c, 'early').expect(200);
        await flow.returnToAwaiting(c);
        const ids = plants.map((p) => (p === 'A' ? c.plantA : c.plantB));
        const disputeId = await openDispute(c, ids);
        await escalate(disputeId);
        await adjudicate(
          disputeId,
          ids.map((id) => [id, 'SERVICE_FAULT']),
        );
        await money(c, {
          customer: expected[0],
          provider: expected[1],
          platform: expected[2],
          refundBeforeDispute: '310934',
          disputeLine: expected[3],
          faultExit: false,
          cancelledOrders: 0,
        });
      }

      // Đồng ý đề nghị (không qua Admin): hoàn 53.333 công cây A, phí lấy cây vẫn của vườn.
      const c = await pressedAt(at(8, 9), [], 2);
      await press(c, 'early').expect(200);
      await flow.returnToAwaiting(c);
      await openDispute(c, [c.plantA]);
      const offer = await flow
        .post(`${c.order.orderId}/dispute/offers`, c.provider.auth, {
          refundAmount: '53333',
          compensationAmount: '0',
        })
        .expect(201);
      await flow
        .post(
          `${c.order.orderId}/dispute/offers/${offer.body.offerId}/accept`,
          c.customer.auth,
        )
        .expect(200);
      // R = 293.334 + 53.333 = 346.667 → khách 346.667 + 20.800 (6%) = 367.467; vườn 53.333 − 6.400 + 60.000.
      await money(c, {
        customer: '367467',
        provider: '106933',
        platform: '9600',
        refundBeforeDispute: '310934',
        disputeLine: '56533',
        faultExit: false,
      });
    });

    it('6.5 tranh chấp mở khi còn dòng chờ Admin: trần tính như dòng đó là lỗi; đồng ý đề nghị → 409; Admin phán tranh chấp → 409; phán dòng kháng xong → chạy được', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
      });
      await press(c, 'early').expect(200);
      await flow.returnToAwaiting(c);
      const disputeId = await openDispute(c, [c.plantA, c.plantB]);
      // Như dòng chờ là lỗi (3 + 8): đã trả vườn 73.333 → trần 73.333.
      expect((await caps(c)).refundCap).toBe('73333');
      const offer = await flow
        .post(`${c.order.orderId}/dispute/offers`, c.provider.auth, {
          refundAmount: '10000',
          compensationAmount: '0',
        })
        .expect(201);
      const blockedAccept = await flow
        .post(
          `${c.order.orderId}/dispute/offers/${offer.body.offerId}/accept`,
          c.customer.auth,
        )
        .expect(409);
      expect(blockedAccept.body.message).toBe('CARE_FEEDBACK_PENDING');
      await escalate(disputeId);
      const blockedResolve = await adjudicate(
        disputeId,
        [
          [c.plantA, 'SERVICE_FAULT'],
          [c.plantB, 'NOT_AT_FAULT'],
        ],
        409,
      );
      expect(blockedResolve.body.message).toBe('CARE_FEEDBACK_PENDING');
      expect(await flow.disbursements(c.order.orderId)).toEqual([]);

      await resolveFeedback(feedbackId, [c.plantA], true);
      await adjudicate(disputeId, [
        [c.plantA, 'SERVICE_FAULT'],
        [c.plantB, 'NOT_AT_FAULT'],
      ]);
      // Qua cửa (3 + 8) + hoàn thêm công đã trả của cây A (20.000) → như ca 6.2.
      await money(c, {
        customer: '427467',
        provider: '46933',
        platform: '9600',
        refundBeforeDispute: '406267',
        disputeLine: '21200',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('6.6 [mọi đơn] ca 2.1 + tranh chấp: trần 360.000 (360.001 → OFFER_EXCEEDS_CAP); Admin phán cây A lỗi → 233.200 · 218.400 · 32.400 (dòng 190.800); cả 2 cây → 424.000 · 60.000 · 0 (dòng 381.600)', async () => {
      for (const [plants, expected] of [
        [['A'], ['233200', '218400', '32400', '190800']],
        [
          ['A', 'B'],
          ['424000', '60000', '0', '381600'],
        ],
      ] as const) {
        const c = await fullTerm([2]);
        await flow.returnToAwaiting(c);
        const ids = plants.map((p) => (p === 'A' ? c.plantA : c.plantB));
        const disputeId = await openDispute(c, ids);
        if (plants.length === 2) {
          expect((await caps(c)).refundCap).toBe('360000');
          const over = await flow
            .post(`${c.order.orderId}/dispute/offers`, c.provider.auth, {
              refundAmount: '360001',
              compensationAmount: '0',
            })
            .expect(400);
          expect(over.body.message).toBe('OFFER_EXCEEDS_CAP');
        }
        await escalate(disputeId);
        await adjudicate(
          disputeId,
          ids.map((id) => [id, 'SERVICE_FAULT']),
        );
        await money(c, {
          customer: expected[0],
          provider: expected[1],
          platform: expected[2],
          refundBeforeDispute: '42400',
          disputeLine: expected[3],
          faultExit: false,
        });
      }
    });

    it('6.7 hai lớp (ca 4.1): lớp 1 tự động 434.534 · 41.066 · 8.400; khách tranh chấp, Admin phán cây A mất giá trị → 448.667 · 29.333 · 6.000 + đền 3.000.000 (dòng 3.014.133); cả 2 cây chết → 484.000 · 0 · 0 + đền 3.400.000 (dòng 3.449.466)', async () => {
      for (const [plants, expected] of [
        [['A'], ['448667', '29333', '6000', '3000000', '3014133']],
        [
          ['A', 'B'],
          ['484000', '0', '0', '3400000', '3449466'],
        ],
      ] as const) {
        const c = await pressedAt(at(11, 20), [2, 3], 3);
        await addFeedback(c, {
          plants: ['A'],
          period: 1,
          kind: 'ACCEPTED',
          at: at(3, 10),
        });
        const res = await press(c, 'fault').expect(200);
        // Lớp 1: cây A chỉ mất kỳ 1 của chính nó (quyền 48 giờ đã hết) → 2 + 5 ô.
        expect(res.body.earlyReturn).toMatchObject({
          reasons: ['MISSED_REPORTS'],
          customerReceives: '434534',
        });
        await flow.returnToAwaiting(c);
        const ids = plants.map((p) => (p === 'A' ? c.plantA : c.plantB));
        const disputeId = await openDispute(c, ids);
        await escalate(disputeId);
        const verdict = await adjudicate(
          disputeId,
          ids.map((id) => [id, 'VALUE_LOST']),
        );
        // Lớp 2: hoàn thêm đúng công đã trả của cây bị phán (A 13.333 = 2/60; B 33.333 = 5/60) + đền trọn mức đền
        // (cây A 3.000.000, cây B 400.000 — sổ bảo đảm 3.400.000).
        expect(verdict.body).toMatchObject({
          refundAmount: plants.length === 1 ? '13333' : '46666',
          compensationAmount: expected[3],
        });
        await money(c, {
          customer: expected[0],
          provider: expected[1],
          platform: expected[2],
          refundBeforeDispute: '434534',
          compensation: expected[3],
          disputeLine: expected[4],
          faultExit: true,
          cancelledOrders: 1,
        });
        const compensation = await flow.sql(
          `SELECT COALESCE(SUM(amount), 0)::text AS sum FROM disbursements
            WHERE service_order_id = $1 AND type = 'COMPENSATION'`,
          [c.order.orderId],
        );
        expect(compensation[0].sum).toBe(expected[3]);
      }
    });

    it('6.8 màn Admin của tranh chấp khi còn dòng chờ: lịch ô `order.labor` tính như dòng đó là lỗi (73.333 = trần), pendingFeedback = true; phán xong → false', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
      });
      await press(c, 'early').expect(200);
      await flow.returnToAwaiting(c);
      const disputeId = await openDispute(c, [c.plantA, c.plantB]);
      const adminAuth = (await admin()).auth;
      const adminView = async () =>
        (
          await http()
            .get(`${API}/admin/disputes/${disputeId}`)
            .set(adminAuth)
            .expect(200)
        ).body as {
          caps: { refundCap: string };
          order: {
            pendingFeedback: boolean;
            labor: { usedAmount: string };
            earlyReturn: { usedAmount: string } | null;
          };
        };
      const pending = await adminView();
      // Trước đây: trần 73.333 (như lỗi, 3 + 8 ô) nhưng lịch ô 106.666 (như không lỗi, 8 + 8 ô) trên cùng màn,
      // không có cờ chờ.
      expect(pending.caps.refundCap).toBe('73333');
      expect(pending.order.pendingFeedback).toBe(true);
      expect(pending.order.labor.usedAmount).toBe('73333');
      expect(pending.order.earlyReturn?.usedAmount).toBe('73333');

      await resolveFeedback(feedbackId, [c.plantA], false);
      const cleared = await adminView();
      expect(cleared.order.pendingFeedback).toBe(false);
      expect(cleared.caps.refundCap).toBe('106666');
      expect(cleared.order.labor.usedAmount).toBe('106666');
      await escalate(disputeId);
      await adjudicate(disputeId, [
        [c.plantA, 'NOT_AT_FAULT'],
        [c.plantB, 'NOT_AT_FAULT'],
      ]);
      await money(c, {
        customer: '310934',
        provider: '153866',
        platform: '19200',
        refundBeforeDispute: '310934',
        disputeLine: '0',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('6.9 [đơn trước mốc 19/12] bỏ kỳ 2, chăm đủ gói, tranh chấp cây A: trần 400.000, lịch ô Admin 400.000 (kỳ bỏ lỡ không gạch); Admin phán cây A lỗi → 212.000 · 236.000 · 36.000', async () => {
      const c = await fullTerm([2]);
      await setCreatedAt(c, BEFORE_STRIKE_FROM);
      await flow.returnToAwaiting(c);
      const disputeId = await openDispute(c, [c.plantA]);
      // Trần hoàn công của đơn = công đã trả cả đơn (đơn mới cùng sự việc: 360.000 — ca 6.6).
      expect((await caps(c)).refundCap).toBe('400000');
      const view = await http()
        .get(`${API}/admin/disputes/${disputeId}`)
        .set((await admin()).auth)
        .expect(200);
      expect(view.body.order.labor.usedAmount).toBe('400000');
      await escalate(disputeId);
      await adjudicate(disputeId, [[c.plantA, 'SERVICE_FAULT']]);
      await money(c, {
        customer: '212000',
        provider: '236000',
        platform: '36000',
        refundBeforeDispute: '0',
        disputeLine: '212000',
        faultExit: false,
        cancelledOrders: 0,
      });
    });
  });

  // ======================================================================================================
  describe('Nhóm 7 — add-on, cây không gửi, khách bỏ cây', () => {
    const doneAddon = async (c: ReturnCtx) => {
      const addon = await flow.paidAddon(c);
      await flow
        .post(
          `${c.order.orderId}/addons/${addon.id}/complete`,
          c.provider.auth,
          {
            note: 'Đã thay giá thể mới cho cả đơn',
            photoUrls: ['https://example.com/gia-the-moi.jpg'],
          },
        )
        .expect(200);
    };

    it('7.1 ca 1.4 + add-on 100.000 đã làm xong (khách trả 590.000) → 21.200 · 482.400 · 86.400; [mọi đơn] ca 2.1 + add-on → 42.400 · 464.800 · 82.800', async () => {
      for (const [missed, feedback, expected] of [
        [[], true, ['21200', '482400', '86400']],
        [[2], false, ['42400', '464800', '82800']],
      ] as const) {
        const c = await monitored();
        await setNow(c, at(6, 9));
        await doneAddon(c);
        await setNow(c, '31 days');
        await reportsExcept(c, [...missed]);
        if (feedback) await addFeedback(c, A_ACCEPTED_2);
        await finish(c);
        await money(c, {
          customer: expected[0],
          provider: expected[1],
          platform: expected[2],
          faultExit: false,
        });
      }
    });

    it('7.3 cây B vườn từ chối (công chốt 200.000, 1 cây): cây A lỗi kỳ 2, lấy về trong 48 giờ (3 / 30 ô) → 462.800 · 17.600 · 3.600; [mọi đơn] bỏ kỳ 2, chăm đủ gói (27 / 30) → 233.200 · 218.400 · 32.400', async () => {
      // Dựng bằng SQL như vườn từ chối cây B lúc nhận: giá công chốt còn 200.000 cho cây A.
      const rejectB = (c: ReturnCtx) =>
        Promise.all([
          flow.sql(
            `UPDATE plants SET handover_decision = 'REJECT' WHERE id = $1`,
            [c.plantB],
          ),
          flow.sql(
            `UPDATE service_orders SET final_total = 200000 WHERE id = $1`,
            [c.order.orderId],
          ),
        ]);
      // Vườn chỉ trả cây A (cây B không vào kỳ chăm).
      const finishA = async (c: ReturnCtx) => {
        const id = c.order.orderId;
        await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
        await flow
          .post(`${id}/return/plants/${c.plantA}/assess`, c.provider.auth, {
            checklist: { leaf: 'xanh' },
            photos: [{ photoUrl: 'https://example.com/out.jpg' }],
          })
          .expect(201);
        await flow.post(`${id}/return/complete`, c.provider.auth).expect(200);
        await flow.post(`${id}/return/confirm`, c.customer.auth).expect(200);
      };
      const within = await pressedAt(at(8, 9), [], 2);
      await rejectB(within);
      await addFeedback(within, A_ACCEPTED_2);
      await press(within, 'fault').expect(200);
      await finishA(within);
      await money(within, {
        customer: '462800',
        provider: '17600',
        platform: '3600',
        faultExit: true,
        cancelledOrders: 1,
      });

      const full = await fullTerm([2]);
      await rejectB(full);
      await finishA(full);
      await money(full, {
        customer: '233200',
        provider: '218400',
        platform: '32400',
        faultExit: false,
      });
    });

    it('7.4 + 5.4 ca 1.4, khách vắng lúc trả, Admin chốt khách bỏ cây → xem trước = lệnh chi thật = 21.200 · 394.400 · 68.400; còn dòng chờ → pendingFeedback và Admin chốt 409', async () => {
      const c = await fullTerm();
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
        adminDueAt: at(9, 20),
      });
      await flow.startAndReportAbsent(c);
      await flow.sql(
        `UPDATE service_orders SET absent_reported_at = now() - interval '48 hours 1 minute' WHERE id = $1`,
        [c.order.orderId],
      );
      const adminAuth = (await admin()).auth;
      const review = () =>
        http()
          .get(`${API}/admin/orders/${c.order.orderId}/abandon-review`)
          .set(adminAuth)
          .expect(200);
      const pending = await review();
      expect(pending.body.settlementPreview.pendingFeedback).toBe(true);
      const blocked = await http()
        .post(`${API}/admin/orders/${c.order.orderId}/abandon`)
        .set(adminAuth)
        .send({
          note: 'Đã gọi khách 3 lần lúc 19:05, 19:15, 19:25 không nghe máy',
        })
        .expect(409);
      expect(blocked.body.message).toBe('CARE_FEEDBACK_PENDING');

      // Admin phán dòng kháng là lỗi → chia như ca 1.4.
      await resolveFeedback(feedbackId, [c.plantA], true);
      const ready = await review();
      expect(ready.body.settlementPreview).toMatchObject({
        customerReceives: '21200',
        providerReceives: '394400',
        platformFee: '68400',
        pendingFeedback: false,
      });
      await http()
        .post(`${API}/admin/orders/${c.order.orderId}/abandon`)
        .set(adminAuth)
        .send({
          note: 'Đã gọi khách 3 lần lúc 19:05, 19:15, 19:25 không nghe máy',
        })
        .expect(200);
      await money(c, {
        customer: '21200',
        provider: '394400',
        platform: '68400',
        faultExit: false,
        cancelledOrders: 0,
      });
    });
  });

  // ======================================================================================================
  describe('Nhóm 8 — nhắc 12 giờ, Admin, dữ liệu cũ', () => {
    it('nhắc khách còn 12 giờ quyền lấy về: F + 36 giờ ≤ now < F + 48 giờ → nhắc 1 lần; F + 35 giờ chưa nhắc; đã bấm → không nhắc', async () => {
      const c = await pressedAt(at(8, 9), [], 2);
      // F = now − 37 giờ (= 20:00 06/12 theo giờ đặc tả).
      await addFeedback(c, { ...A_ACCEPTED_2, at: '5 days 12 hours' });
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(1);
      const [notice] = await flow.notices(
        c.customer.accountId,
        'CARE_FEEDBACK_EXIT_REMINDER',
      );
      expect(notice.metadata.exitRightUntil).toEqual(expect.any(String));
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(0);
      const [row] = await flow.sql(
        `SELECT exit_reminded_at FROM care_report_feedback_plants WHERE plant_id = $1`,
        [c.plantA],
      );
      expect(row.exit_reminded_at).not.toBeNull();

      const early = await pressedAt(at(8, 9), [], 2);
      // F = now − 35 giờ: chưa tới mốc nhắc.
      await addFeedback(early, { ...A_ACCEPTED_2, at: '5 days 14 hours' });
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(0);

      const pressed = await pressedAt(at(8, 9), [], 2);
      await addFeedback(pressed, A_ACCEPTED_2);
      await press(pressed, 'fault').expect(200);
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(0);
    });

    it('Admin: danh sách SILENT bỏ phản ánh đã phán hết; đơn COMPLETED (dữ liệu trước PR2) còn dòng chờ Admin → phán 409 CARE_FEEDBACK_ORDER_COMPLETED', async () => {
      const c = await pressedAt(at(9, 9), [], 3);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'SILENT',
        at: at(8, 9),
      });
      const adminAuth = (await admin()).auth;
      const silentIds = async () =>
        (
          (
            await http()
              .get(`${API}/admin/care-report-feedbacks?status=SILENT`)
              .set(adminAuth)
              .expect(200)
          ).body.data as { id: string }[]
        ).map((item) => item.id);
      expect(await silentIds()).toEqual([feedbackId]);
      await resolveFeedback(feedbackId, [c.plantA], true);
      expect(await silentIds()).toEqual([]);

      const legacy = await pressedAt(at(8, 9), [], 2);
      const pendingId = await addFeedback(legacy, {
        plants: ['A'],
        period: 2,
        kind: 'APPEAL',
        at: at(6, 20),
      });
      await flow.sql(
        `UPDATE service_orders SET status = 'COMPLETED' WHERE id = $1`,
        [legacy.order.orderId],
      );
      const blocked = await resolveFeedback(
        pendingId,
        [legacy.plantA],
        true,
        409,
      );
      expect(blocked.body.message).toBe('CARE_FEEDBACK_ORDER_COMPLETED');
    });

    it('vườn kháng → Admin được báo ngay (CARE_FEEDBACK_APPEALED)', async () => {
      const c = await monitored();
      const id = c.order.orderId;
      await setNow(c, at(6, 9));
      await addReports(c, [1, 2]);
      const created = await http()
        .post(`${API}/care-reports/${reportIds.get(`${id}:2`)}/feedback`)
        .set(c.customer.auth)
        .send({ plants: [{ plantId: c.plantA, parts: ['ROOT'] }] })
        .expect(201);
      const adminUser = await admin();
      await http()
        .post(`${API}/care-report-feedbacks/${created.body.id}/reply`)
        .set(c.provider.auth)
        .send({
          note: 'Rễ thâm do giá thể cũ, vườn đã thay dớn mới',
          photos: [
            {
              evidenceType: 'ROOT',
              photoUrl: `https://example.com/giai-trinh-${Math.random()}.jpg`,
            },
          ],
          appealPlantIds: [c.plantA],
        })
        .expect(200);
      expect(
        await flow.notices(adminUser.accountId, 'CARE_FEEDBACK_APPEALED'),
      ).toHaveLength(1);
    });
  });
  // ======================================================================================================
  describe('Nhóm 9 — mốc 19/12, đơn không luật giám sát, thông báo, Carbon', () => {
    it('9.1 [đơn trước mốc] bỏ kỳ 2, chăm đủ gói → 0 · 412.000 · 72.000 (luật cũ: không qua cửa thì không trừ); đúng mốc → 42.400 · 376.800 · 64.800; thông báo bỏ lỡ chỉ đơn từ mốc có câu "không được trả công"', async () => {
      for (const [createdAt, expected, sentence] of [
        [BEFORE_STRIKE_FROM, ['0', '412000', '72000'], false],
        [STRIKE_FROM, ['42400', '376800', '64800'], true],
      ] as const) {
        const c = await fullTerm([2]);
        await setCreatedAt(c, createdAt);
        // Màn gốc GET đơn (khối `labor`) trước khi chia.
        const before = await flow.detail(c.order.orderId, c.customer.auth);
        expect(before.labor.usedAmount).toBe(sentence ? '360000' : '400000');
        await finish(c);
        await money(c, {
          customer: expected[0],
          provider: expected[1],
          platform: expected[2],
          faultExit: false,
          cancelledOrders: 0,
        });
        const [order] = await flow.sql(
          `SELECT COUNT(*)::int AS n FROM care_report_misses WHERE service_order_id = $1`,
          [c.order.orderId],
        );
        expect(order.n).toBe(1);
        for (const accountId of [c.customer.accountId, c.provider.accountId]) {
          const bodies = await missedBodies(accountId);
          expect(bodies).toHaveLength(1);
          expect(bodies[0].includes('không được trả công')).toBe(sentence);
        }
      }
    });

    it('9.2 [đơn trước mốc] nộp kỳ 1, bỏ kỳ 2, lấy về thường 20:00 08/12 (8 + 8) → 310.934 · 153.866 · 19.200; không nộp gì, qua cửa vì bỏ báo cáo (2 + 2) → 455.734 · 23.466 · 4.800 như đơn mới', async () => {
      const early = await pressedAt(at(8, 20), [2], 2);
      await setCreatedAt(early, BEFORE_STRIKE_FROM);
      const res = await press(early, 'early').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        missedDaysDeducted: 0,
        customerReceives: '310934',
      });
      await finish(early);
      await money(early, {
        customer: '310934',
        provider: '153866',
        platform: '19200',
        previewCustomerReceives: '310934',
        faultExit: false,
        cancelledOrders: 0,
      });

      const door = await pressedAt(at(8, 20), [1, 2], 2);
      await setCreatedAt(door, BEFORE_STRIKE_FROM);
      const opened = await press(door, 'fault').expect(200);
      expect(opened.body.earlyReturn).toMatchObject({
        reasons: ['MISSED_REPORTS'],
        missedDaysDeducted: 6,
        customerReceives: '455734',
      });
      await finish(door);
      await money(door, {
        customer: '455734',
        provider: '23466',
        platform: '4800',
        previewCustomerReceives: '455734',
        faultExit: true,
        cancelledOrders: 1,
      });
    });

    it('9.3 [đơn trước mốc] bỏ kỳ 2, khách vắng, Admin chốt bỏ cây: hồ sơ Admin xem trước 0 · 412.000 · 72.000 = lệnh chi thật', async () => {
      const c = await fullTerm([2]);
      await setCreatedAt(c, BEFORE_STRIKE_FROM);
      await flow.startAndReportAbsent(c);
      await flow.sql(
        `UPDATE service_orders SET absent_reported_at = now() - interval '48 hours 1 minute' WHERE id = $1`,
        [c.order.orderId],
      );
      const adminAuth = (await admin()).auth;
      const review = await http()
        .get(`${API}/admin/orders/${c.order.orderId}/abandon-review`)
        .set(adminAuth)
        .expect(200);
      expect(review.body.settlementPreview).toMatchObject({
        customerReceives: '0',
        providerReceives: '412000',
        platformFee: '72000',
      });
      await http()
        .post(`${API}/admin/orders/${c.order.orderId}/abandon`)
        .set(adminAuth)
        .send({
          note: 'Đã gọi khách 3 lần lúc 19:05, 19:15, 19:25 không nghe máy',
        })
        .expect(200);
      await money(c, {
        customer: '0',
        provider: '412000',
        platform: '72000',
        faultExit: false,
        cancelledOrders: 0,
      });
    });

    it('9.4 đơn trước 13/12 không luật giám sát, bỏ kỳ 2, chăm đủ gói → 0 · 412.000 · 72.000; thông báo bỏ lỡ không có câu "không được trả công"', async () => {
      const c = await fullTerm([2]);
      await dropMonitoringRules(c);
      await setCreatedAt(c, '2026-12-10T03:00:00.000Z');
      await finish(c);
      await money(c, {
        customer: '0',
        provider: '412000',
        platform: '72000',
        faultExit: false,
        cancelledOrders: 0,
      });
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        const bodies = await missedBodies(accountId);
        expect(bodies).toHaveLength(1);
        expect(bodies[0]).not.toContain('không được trả công');
      }
    });

    it('9.5 đơn đặt từ mốc nhưng không luật giám sát: bỏ kỳ 2 — chăm đủ gói 0 · 412.000 · 72.000; lấy về 20:00 08/12 (8 + 8) 310.934 · 153.866 · 19.200; kỳ bỏ lỡ vẫn được ghi', async () => {
      const full = await fullTerm([2]);
      await dropMonitoringRules(full);
      await finish(full);
      await money(full, {
        customer: '0',
        provider: '412000',
        platform: '72000',
        faultExit: false,
        cancelledOrders: 0,
      });

      const early = await pressedAt(at(8, 20), [2], 2);
      await dropMonitoringRules(early);
      await press(early, 'early').expect(200);
      await finish(early);
      await money(early, {
        customer: '310934',
        provider: '153866',
        platform: '19200',
        previewCustomerReceives: '310934',
        faultExit: false,
        cancelledOrders: 0,
      });
      for (const c of [full, early]) {
        const [row] = await flow.sql(
          `SELECT COUNT(*)::int AS n FROM care_report_misses WHERE service_order_id = $1 AND period_index = 2`,
          [c.order.orderId],
        );
        expect(row.n).toBe(1);
        expect(
          (await missedBodies(c.customer.accountId)).some((body) =>
            body.includes('không được trả công'),
          ),
        ).toBe(false);
      }
    });

    it('9.6 khách bấm lấy về TRƯỚC (10:00 06/12), sau đó vườn trả lời "nhận lỗi" qua API thật → fault_exit_at = đúng lúc nhận lỗi, bỏ đơn + 1 đúng 1 lần, hai bên được báo 1 lần → 420.400 · 52.800 · 10.800', async () => {
      const c = await pressedAt(at(6, 10), [], 1);
      await addReports(c, [2]);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'AWAITING',
        at: at(6, 9),
      });
      const res = await press(c, 'early').expect(200);
      expect(res.body.earlyReturn).toMatchObject({
        reason: 'CUSTOMER_EARLY',
        pendingFeedback: true,
        ifFault: expect.objectContaining({ customerReceives: '420400' }),
      });
      expect((await orderRow(c)).fault_exit_at).toBeNull();
      await http()
        .post(`${API}/care-report-feedbacks/${feedbackId}/reply`)
        .set(c.provider.auth)
        .send({
          note: 'Vườn nhận lỗi: tưới quá tay làm rễ úng',
          photos: [
            {
              evidenceType: 'ROOT',
              photoUrl: `https://example.com/giai-trinh-${Math.random()}.jpg`,
            },
          ],
        })
        .expect(200);
      const [moments] = await flow.sql(
        `SELECT o.fault_exit_at = p.fault_at AS at_f, p.fault_at > o.service_end_at AS after_press
           FROM service_orders o
           JOIN care_report_feedbacks f ON f.service_order_id = o.id
           JOIN care_report_feedback_plants p ON p.feedback_id = f.id
          WHERE f.id = $1`,
        [feedbackId],
      );
      expect(moments).toEqual({ at_f: true, after_press: true });
      expect((await orderRow(c)).cancelled_order_count).toBe(1);
      // Bộ quét chạy lại không +1 lần hai, không báo lần hai.
      await deadlines.sweep(new Date());
      expect((await orderRow(c)).cancelled_order_count).toBe(1);
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        expect(
          await flow.notices(accountId, 'EARLY_RETURN_BECAME_FAULT_EXIT'),
        ).toHaveLength(1);
      }
      await finish(c);
      await money(c, {
        customer: '420400',
        provider: '52800',
        platform: '10800',
        faultExit: true,
        cancelledOrders: 1,
      });
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        expect(
          await flow.notices(accountId, 'EARLY_RETURN_BECAME_FAULT_EXIT'),
        ).toHaveLength(1);
      }
    });

    it('9.7 [Carbon 2] vườn im lặng sau lúc khách bấm, cây về và khách xác nhận TRƯỚC lượt quét ghi im lặng → lần chia ghi "qua cửa" và vẫn báo hai bên đúng 1 lần → 420.400 · 52.800 · 10.800', async () => {
      const c = await pressedAt(at(6, 10), [], 1);
      await addReports(c, [2]);
      const feedbackId = await addFeedback(c, {
        plants: ['A'],
        period: 2,
        kind: 'AWAITING',
        at: at(6, 9),
      });
      await press(c, 'early').expect(200);
      // Hạn trả lời ngay sau lúc bấm, bộ quét CHƯA ghi im lặng.
      await flow.sql(
        `UPDATE care_report_feedbacks f SET reply_due_at = o.service_end_at + interval '5 milliseconds'
           FROM service_orders o WHERE f.id = $1 AND o.id = f.service_order_id`,
        [feedbackId],
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      await finish(c);
      const [row] = await flow.sql(
        `SELECT silent_recorded_at FROM care_report_feedbacks WHERE id = $1`,
        [feedbackId],
      );
      expect(row.silent_recorded_at).toBeNull();
      expect((await orderRow(c)).cancelled_order_count).toBe(1);
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        expect(
          await flow.notices(accountId, 'EARLY_RETURN_BECAME_FAULT_EXIT'),
        ).toHaveLength(1);
      }
      // money() chạy thêm 1 lượt quét (ghi im lặng) → không báo lần hai.
      await money(c, {
        customer: '420400',
        provider: '52800',
        platform: '10800',
        faultExit: true,
        cancelledOrders: 1,
      });
      for (const accountId of [c.customer.accountId, c.provider.accountId]) {
        expect(
          await flow.notices(accountId, 'EARLY_RETURN_BECAME_FAULT_EXIT'),
        ).toHaveLength(1);
      }
    });

    it('9.8 [Carbon 1] vườn im lặng (bộ quét chưa ghi), Admin lật thành không lỗi → khách KHÔNG nhận "được lấy cây về vì vườn có lỗi" lẫn "vườn im lặng"; Admin giữ là lỗi → mỗi thông báo 1 lần', async () => {
      for (const fault of [false, true]) {
        const c = await pressedAt(at(9, 9), [], 3);
        const feedbackId = await addFeedback(c, {
          plants: ['A'],
          period: 2,
          kind: 'SILENT_UNRECORDED',
          at: at(8, 9),
        });
        await resolveFeedback(feedbackId, [c.plantA], fault);
        const [row] = await flow.sql(
          `SELECT f.silent_recorded_at, p.outcome FROM care_report_feedbacks f
             JOIN care_report_feedback_plants p ON p.feedback_id = f.id WHERE f.id = $1`,
          [feedbackId],
        );
        expect(row.silent_recorded_at).not.toBeNull();
        expect(row.outcome).toBe(fault ? 'FAULT' : 'NOT_FAULT');
        expect(
          await flow.notices(c.customer.accountId, 'CARE_FEEDBACK_EXIT_RIGHT'),
        ).toHaveLength(fault ? 1 : 0);
        expect(
          await flow.notices(c.customer.accountId, 'CARE_FEEDBACK_SILENT'),
        ).toHaveLength(fault ? 1 : 0);
        // Lượt quét sau không ghi / báo lại.
        expect(await deadlines.recordSilentFeedbacks(new Date())).toBe(0);
        if (!fault) {
          // Khách không bị dụ bấm: màn lấy về cho thấy cửa đóng, lấy về thường (8 + 8 … tại 09:00 09/12 = 9 + 9).
          const view = await flow.detail(c.order.orderId, c.customer.auth);
          expect(view.providerFaultPreview).toBeNull();
          expect(view.earlyReturnPreview.reasons).toEqual([]);
        }
      }
    });

    it('9.9 [Carbon 3] nhắc 12 giờ sát hạn chăm: cây A lỗi kỳ 10 lúc 10:00 30/12 (F + 36 giờ rơi sau hạn 08:00 31/12) → 19:59 30/12 chưa nhắc; 20:00 30/12 nhắc 1 lần, hạn in = 08:00 31/12; từ hạn chăm → không nhắc', async () => {
      const make = async (now: string) => {
        const c = await pressedAt(now, [], 10);
        await addFeedback(c, {
          plants: ['A'],
          period: 10,
          kind: 'ACCEPTED',
          at: at(30, 10),
        });
        return c;
      };
      await make(at(30, 19, 59));
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(0);
      await ctx.reset();

      const c = await make(at(30, 20, 1));
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(1);
      const [notice] = await flow.notices(
        c.customer.accountId,
        'CARE_FEEDBACK_EXIT_REMINDER',
      );
      nearMs(notice.metadata.exitRightUntil, await momentAt(c, '30 days'));
      expect(notice.metadata.plants).toEqual([
        expect.objectContaining({ plantId: c.plantA, periodIndex: 10 }),
      ]);
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(0);
      await ctx.reset();

      await make(at(31, 8, 1));
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(0);
    });

    it('9.10 [Carbon 3b] 2 dòng lỗi khác hạn: cây A kỳ 1 (F = 09:00 04/12, hết 09:00 06/12), cây B kỳ 2 (F = 20:00 05/12, hết 20:00 07/12) — 21:00 05/12 nhắc riêng cây A với hạn 09:00 06/12; cây B chưa nhắc', async () => {
      const c = await pressedAt(at(5, 21), [], 2);
      await addFeedback(c, {
        plants: ['A'],
        period: 1,
        kind: 'ACCEPTED',
        at: at(4, 9),
      });
      await addFeedback(c, {
        plants: ['B'],
        period: 2,
        kind: 'ACCEPTED',
        at: at(5, 20),
      });
      expect(await deadlines.remindFeedbackExits(new Date())).toBe(1);
      const [notice] = await flow.notices(
        c.customer.accountId,
        'CARE_FEEDBACK_EXIT_REMINDER',
      );
      nearMs(notice.metadata.exitRightUntil, await momentAt(c, at(6, 9)));
      expect(notice.metadata.plants).toEqual([
        expect.objectContaining({ plantId: c.plantA, periodIndex: 1 }),
      ]);
      const reminded = await flow.sql(
        `SELECT plant_id, exit_reminded_at IS NOT NULL AS done FROM care_report_feedback_plants
          WHERE plant_id = ANY($1) ORDER BY plant_id`,
        [[c.plantA, c.plantB]],
      );
      expect(
        Object.fromEntries(reminded.map((r) => [r.plant_id, r.done])),
      ).toEqual({ [c.plantA]: true, [c.plantB]: false });
    });

    it('9.11 [Carbon 4] 20:00 08/12 đang chăm, kỳ 2 đã đóng mà bộ quét chưa ghi: khối `labor` GET đơn = 360.000 (như chia thật); đơn trước mốc = 400.000', async () => {
      for (const [createdAt, expected] of [
        [STRIKE_FROM, '360000'],
        [BEFORE_STRIKE_FROM, '400000'],
      ] as const) {
        const c = await pressedAt(at(8, 20), [2], 2);
        await setCreatedAt(c, createdAt);
        const [misses] = await flow.sql(
          `SELECT COUNT(*)::int AS n FROM care_report_misses WHERE service_order_id = $1`,
          [c.order.orderId],
        );
        expect(misses.n).toBe(0);
        const view = await flow.detail(c.order.orderId, c.customer.auth);
        expect(view.labor.usedAmount).toBe(expected);
        // Sau lượt quét ghi kỳ bỏ lỡ → không đổi số.
        expect(await deadlines.recordMissedReports(new Date())).toBe(1);
        expect(
          (await flow.detail(c.order.orderId, c.customer.auth)).labor
            .usedAmount,
        ).toBe(expected);
      }
    });
  });
});
