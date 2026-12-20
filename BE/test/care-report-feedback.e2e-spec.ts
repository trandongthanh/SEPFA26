import request from 'supertest';
import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrderSeed } from './orders/order-seed';
import {
  HOUR_MS,
  msOff,
  ReturnFlow,
  type Auth,
  type ReturnCtx,
} from './orders/return-helpers';

const API = '/api/v1';

/**
 * Khách phản ánh báo cáo kỳ → vườn trả lời / kháng → Admin phán (PR1, chốt 18/12/2026), trên Postgres thật.
 * Đơn mẫu (return-helpers.ts): 2 cây A, B × 200.000, khách trả 484.000; gói 30 ngày, báo cáo 3 ngày/lần
 * (kỳ 2 = ngày 4–6). Báo cáo kỳ ghi thẳng bằng SQL (nộp 1 giờ trước) — luật nộp báo cáo đã có e2e riêng.
 * Tiền của phản ánh (PR2) có e2e riêng: care-feedback-money.e2e-spec.ts.
 */
describe('Phản ánh báo cáo kỳ (e2e)', () => {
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

  const monitored = () =>
    flow.toInCare({ monitored: { durationDays: 30, reportFrequencyDays: 3 } });

  // Báo cáo kỳ `periodIndex` vườn đã nộp cách đây `ago`.
  const insertReport = async (
    orderId: string,
    periodIndex: number,
    ago = '1 hour',
  ) => {
    const [row] = await flow.sql(
      `INSERT INTO care_reports (service_order_id, period_index, period_start, period_end, submitted_at,
              air_temperature, air_humidity, light_intensity, watered, fertilized)
       VALUES ($1, $2, now() - interval '3 days', now(), now() - $3::interval, 25, 70, 15000, false, false)
       RETURNING id`,
      [orderId, periodIndex, ago],
    );
    return row.id as string;
  };

  const sendFeedback = (auth: Auth, reportId: string, body: object) =>
    http()
      .post(`${API}/care-reports/${reportId}/feedback`)
      .set(auth)
      .send(body);

  const feedbackBody = (c: ReturnCtx) => ({
    plants: [
      { plantId: c.plantA, parts: ['ROOT'] },
      { plantId: c.plantB, parts: ['LEAF'] },
    ],
    note: 'Ảnh rễ kỳ này thâm đen hơn kỳ trước',
  });

  const replyBody = (appealPlantIds?: string[]) => ({
    note: 'Rễ thâm do giá thể cũ giữ nước ngày mưa; vườn đã thay dớn mới',
    photos: [
      {
        evidenceType: 'ROOT',
        photoUrl: `https://example.com/giai-trinh-${Math.random()}.jpg`,
      },
    ],
    ...(appealPlantIds ? { appealPlantIds } : {}),
  });

  const reply = (c: ReturnCtx, feedbackId: string, body: object) =>
    http()
      .post(`${API}/care-report-feedbacks/${feedbackId}/reply`)
      .set(c.provider.auth)
      .send(body);

  const resolve = (auth: Auth, feedbackId: string, body: object) =>
    http()
      .post(`${API}/admin/care-report-feedbacks/${feedbackId}/resolve`)
      .set(auth)
      .send(body);

  const listFor = async (orderId: string, auth: Auth) =>
    (
      await http()
        .get(`${API}/orders/${orderId}/care-report-feedbacks`)
        .set(auth)
        .expect(200)
    ).body as Record<string, any>[];

  // Kết quả từng cây theo plantId.
  const outcomes = (feedback: Record<string, any>) =>
    Object.fromEntries(
      (feedback.plants as { plantId: string; outcome: string }[]).map((p) => [
        p.plantId,
        p.outcome,
      ]),
    );

  // Phản ánh mới (2 cây) trên báo cáo kỳ `periodIndex`.
  const openFeedback = async (c: ReturnCtx, periodIndex = 2) => {
    const reportId = await insertReport(c.order.orderId, periodIndex);
    const res = await sendFeedback(
      c.customer.auth,
      reportId,
      feedbackBody(c),
    ).expect(201);
    return { reportId, feedback: res.body as Record<string, any> };
  };

  it('gửi → vườn trả lời không kháng: cây ngoài cờ FAULT, cây mọi bộ phận trong cờ NO_DEDUCTION; báo vườn + khách; chi tiết báo cáo có feedback', async () => {
    const c = await monitored();
    const id = c.order.orderId;
    // Cây B gắn cờ Lá lúc nhận → phản ánh Lá của B nằm trong cờ.
    await flow.sql(`UPDATE plants SET risk_parts = '{LEAF}' WHERE id = $1`, [
      c.plantB,
    ]);
    const reportId = await insertReport(id, 2);

    // Vườn / khách khác không gửi được.
    await sendFeedback(c.provider.auth, reportId, feedbackBody(c)).expect(403);
    const outsider = await flow.seed.customer();
    const notMine = await sendFeedback(
      outsider.auth,
      reportId,
      feedbackBody(c),
    ).expect(404);
    expect(notMine.body.message).toBe('CARE_REPORT_NOT_FOUND');
    // Cây trùng → 400.
    const dup = await sendFeedback(c.customer.auth, reportId, {
      plants: [
        { plantId: c.plantA, parts: ['ROOT'] },
        { plantId: c.plantA, parts: ['LEAF'] },
      ],
    }).expect(400);
    expect(dup.body.message).toBe('CARE_FEEDBACK_PLANT_INVALID');

    const sentAt = Date.now();
    const created = await sendFeedback(
      c.customer.auth,
      reportId,
      feedbackBody(c),
    ).expect(201);
    const feedback = created.body as Record<string, any>;
    expect(feedback).toMatchObject({
      serviceOrderId: id,
      careReportId: reportId,
      periodIndex: 2,
      awaitingReply: true,
      silent: false,
      repliedAt: null,
    });
    expect(msOff(feedback.replyDueAt, sentAt, 48 * HOUR_MS)).toBeLessThan(5000);
    expect(feedback.plants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          plantId: c.plantA,
          parts: ['ROOT'],
          outcome: 'PENDING_REPLY',
          periodFromDay: 4,
          periodToDay: 6,
        }),
      ]),
    );
    const createdNotice = await flow.notices(
      c.provider.accountId,
      'CARE_FEEDBACK_CREATED',
    );
    expect(createdNotice).toHaveLength(1);

    // Mỗi báo cáo 1 phản ánh.
    const again = await sendFeedback(
      c.customer.auth,
      reportId,
      feedbackBody(c),
    ).expect(409);
    expect(again.body.message).toBe('CARE_FEEDBACK_ALREADY_EXISTS');

    // Kháng cây ngoài phản ánh → 400.
    const foreign = await flow.seed.customer();
    const badAppeal = await reply(
      c,
      feedback.id,
      replyBody([foreign.accountId]),
    ).expect(400);
    expect(badAppeal.body.message).toBe('CARE_FEEDBACK_PLANT_INVALID');

    const replied = await reply(c, feedback.id, replyBody()).expect(200);
    expect(replied.body).toMatchObject({ awaitingReply: false, silent: false });
    expect(outcomes(replied.body)).toEqual({
      [c.plantA]: 'FAULT',
      [c.plantB]: 'NO_DEDUCTION',
    });
    expect(replied.body.photos).toHaveLength(1);
    const twice = await reply(c, feedback.id, replyBody()).expect(409);
    expect(twice.body.message).toBe('CARE_FEEDBACK_ALREADY_REPLIED');
    expect(
      await flow.notices(c.customer.accountId, 'CARE_FEEDBACK_REPLIED'),
    ).toHaveLength(1);

    const rows = await flow.sql(
      `SELECT plant_id, outcome, in_scope, fault_at IS NOT NULL AS has_fault_at
         FROM care_report_feedback_plants WHERE feedback_id = $1`,
      [feedback.id],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          plant_id: c.plantA,
          outcome: 'FAULT',
          in_scope: false,
          has_fault_at: true,
        },
        {
          plant_id: c.plantB,
          outcome: 'NO_DEDUCTION',
          in_scope: true,
          has_fault_at: false,
        },
      ]),
    );

    // Admin không đổi được dòng FAULT do vườn trả lời / dòng NO_DEDUCTION.
    const admin = await flow.seed.admin();
    const final = await resolve(admin.auth, feedback.id, {
      plants: [{ plantId: c.plantA, fault: false }],
      note: 'Xem lại ảnh thấy không phải lỗi vườn',
    }).expect(409);
    expect(final.body.message).toBe('CARE_FEEDBACK_LINE_FINAL');

    // Danh sách: khách, vườn, Admin cùng thấy; chi tiết báo cáo có tóm tắt.
    for (const auth of [c.customer.auth, c.provider.auth, admin.auth]) {
      const list = await listFor(id, auth);
      expect(list).toHaveLength(1);
      expect(outcomes(list[0])).toEqual(outcomes(replied.body));
    }
    await http()
      .get(`${API}/orders/${id}/care-report-feedbacks`)
      .set(outsider.auth)
      .expect(404);
    const detail = await http()
      .get(`${API}/care-reports/${reportId}`)
      .set(c.customer.auth)
      .expect(200);
    expect(detail.body.feedback).toMatchObject({
      id: feedback.id,
      awaitingReply: false,
    });
  });

  it('vườn kháng → PENDING_ADMIN (hạn 72 giờ) → Admin phán cây A lỗi, cây B không lỗi; phán lại → LINE_FINAL; dòng chờ Admin không chặn phản ánh mới', async () => {
    const c = await monitored();
    const id = c.order.orderId;
    const { feedback } = await openFeedback(c);
    const repliedAt = Date.now();
    const replied = await reply(
      c,
      feedback.id,
      replyBody([c.plantA, c.plantB]),
    ).expect(200);
    expect(outcomes(replied.body)).toEqual({
      [c.plantA]: 'PENDING_ADMIN',
      [c.plantB]: 'PENDING_ADMIN',
    });
    for (const plant of replied.body.plants as Record<string, any>[]) {
      expect(plant.appealed).toBe(true);
      expect(msOff(plant.adminDueAt, repliedAt, 72 * HOUR_MS)).toBeLessThan(
        5000,
      );
    }

    // Vườn chưa trả lời gì khác → khách gửi phản ánh kỳ 3 được (chỉ dòng chờ vườn mới chặn).
    const report3 = await insertReport(id, 3);
    await sendFeedback(c.customer.auth, report3, feedbackBody(c)).expect(201);

    const admin = await flow.seed.admin();
    await resolve(c.customer.auth, feedback.id, {
      plants: [{ plantId: c.plantA, fault: true }],
      note: 'Khách tự phán không được đâu',
    }).expect(403);
    const queue = await http()
      .get(`${API}/admin/care-report-feedbacks`)
      .query({ status: 'PENDING_ADMIN' })
      .set(admin.auth)
      .expect(200);
    expect(queue.body.total).toBe(1);
    expect(queue.body.data[0]).toMatchObject({
      id: feedback.id,
      orderCode: c.order.orderCode,
    });

    await resolve(admin.auth, feedback.id, {
      plants: [{ plantId: c.plantA, fault: true }],
      note: 'ngắn',
    }).expect(400);
    const resolved = await resolve(admin.auth, feedback.id, {
      plants: [
        { plantId: c.plantA, fault: true },
        { plantId: c.plantB, fault: false },
      ],
      note: 'Rễ cây A thâm hơn hẳn kỳ trước, cây B lá vẫn như lúc nhận',
    }).expect(200);
    expect(outcomes(resolved.body)).toEqual({
      [c.plantA]: 'FAULT',
      [c.plantB]: 'NOT_FAULT',
    });
    const plantA = (resolved.body.plants as Record<string, any>[]).find(
      (p) => p.plantId === c.plantA,
    )!;
    expect(plantA.faultAt).not.toBeNull();
    expect(plantA.adminNote).toContain('Rễ cây A');

    const twice = await resolve(admin.auth, feedback.id, {
      plants: [{ plantId: c.plantB, fault: true }],
      note: 'Đổi ý phán lại cây B',
    }).expect(409);
    expect(twice.body.message).toBe('CARE_FEEDBACK_LINE_FINAL');
    for (const accountId of [c.customer.accountId, c.provider.accountId]) {
      expect(
        await flow.notices(accountId, 'CARE_FEEDBACK_RESOLVED'),
      ).toHaveLength(1);
    }
    const emptyQueue = await http()
      .get(`${API}/admin/care-report-feedbacks`)
      .query({ status: 'PENDING_ADMIN' })
      .set(admin.auth)
      .expect(200);
    expect(emptyQueue.body.total).toBe(0);
    // Vườn kháng thua không ghi hồ sơ vườn (không cộng bộ đếm nào).
    const [profile] = await flow.sql(
      `SELECT missed_report_count, cancelled_order_count, late_return_count FROM provider_profiles WHERE id = $1`,
      [c.provider.profileId],
    );
    expect(profile).toEqual({
      missed_report_count: 0,
      cancelled_order_count: 0,
      late_return_count: 0,
    });
  });

  it('vườn im lặng quá 48 giờ → FAULT theo giờ (trước cả bộ quét); bộ quét ghi 1 lần + báo 2 bên; Admin lật được khi còn chăm, khách bấm lấy về rồi → SILENCE_LOCKED; phản ánh sau khi lấy về → 409', async () => {
    const c = await monitored();
    const id = c.order.orderId;
    // Cây A gắn cờ Rễ → im lặng vẫn thành FAULT.
    await flow.sql(`UPDATE plants SET risk_parts = '{ROOT}' WHERE id = $1`, [
      c.plantA,
    ]);
    const { feedback } = await openFeedback(c);
    await flow.sql(
      `UPDATE care_report_feedbacks SET reply_due_at = now() - interval '1 minute' WHERE id = $1`,
      [feedback.id],
    );

    const [before] = await listFor(id, c.customer.auth);
    expect(before).toMatchObject({ silent: true, awaitingReply: false });
    expect(outcomes(before)).toEqual({
      [c.plantA]: 'FAULT',
      [c.plantB]: 'FAULT',
    });
    const late = await reply(c, feedback.id, replyBody()).expect(409);
    expect(late.body.message).toBe('CARE_FEEDBACK_REPLY_CLOSED');

    expect(await deadlines.recordSilentFeedbacks(new Date())).toBe(1);
    expect(await deadlines.recordSilentFeedbacks(new Date())).toBe(0);
    const rows = await flow.sql(
      `SELECT p.outcome, p.fault_at = f.reply_due_at AS at_due, f.silent_recorded_at IS NOT NULL AS recorded
         FROM care_report_feedback_plants p JOIN care_report_feedbacks f ON f.id = p.feedback_id
        WHERE f.id = $1`,
      [feedback.id],
    );
    expect(rows).toEqual([
      { outcome: 'FAULT', at_due: true, recorded: true },
      { outcome: 'FAULT', at_due: true, recorded: true },
    ]);
    for (const accountId of [c.customer.accountId, c.provider.accountId]) {
      expect(
        await flow.notices(accountId, 'CARE_FEEDBACK_SILENT'),
      ).toHaveLength(1);
    }

    const admin = await flow.seed.admin();
    const silentQueue = await http()
      .get(`${API}/admin/care-report-feedbacks`)
      .query({ status: 'SILENT' })
      .set(admin.auth)
      .expect(200);
    expect(silentQueue.body.total).toBe(1);

    const flipped = await resolve(admin.auth, feedback.id, {
      plants: [{ plantId: c.plantA, fault: false }],
      note: 'Vườn báo mất mạng 2 ngày, ảnh cũ cho thấy rễ đã xấu từ trước',
    }).expect(200);
    expect(outcomes(flipped.body)[c.plantA]).toBe('NOT_FAULT');

    // Khách bấm lấy về → không lật được nữa; phản ánh mới cũng bị chặn.
    await flow.post(`${id}/early-return`, c.customer.auth).expect(200);
    const locked = await resolve(admin.auth, feedback.id, {
      plants: [{ plantId: c.plantB, fault: false }],
      note: 'Muốn lật cây B sau khi khách lấy về',
    }).expect(409);
    expect(locked.body.message).toBe('CARE_FEEDBACK_SILENCE_LOCKED');
    const report3 = await insertReport(id, 3);
    const afterExit = await sendFeedback(
      c.customer.auth,
      report3,
      feedbackBody(c),
    ).expect(409);
    expect(afterExit.body.message).toBe('CARE_FEEDBACK_ORDER_NOT_IN_CARE');
  });

  it('chặn gửi: báo cáo không mới nhất, quá 48 giờ sau lúc nộp, còn phản ánh chờ vườn, phản ánh thứ 4', async () => {
    const c = await monitored();
    const id = c.order.orderId;
    const report1 = await insertReport(id, 1, '3 hours');
    const report2 = await insertReport(id, 2);
    const notLatest = await sendFeedback(
      c.customer.auth,
      report1,
      feedbackBody(c),
    ).expect(409);
    expect(notLatest.body.message).toBe('CARE_FEEDBACK_NOT_LATEST_REPORT');

    const fb1 = (
      await sendFeedback(c.customer.auth, report2, feedbackBody(c)).expect(201)
    ).body as Record<string, any>;
    const report3 = await insertReport(id, 3);
    const waiting = await sendFeedback(
      c.customer.auth,
      report3,
      feedbackBody(c),
    ).expect(409);
    expect(waiting.body.message).toBe('CARE_FEEDBACK_AWAITING_REPLY');
    await reply(c, fb1.id, replyBody()).expect(200);
    const fb2 = (
      await sendFeedback(c.customer.auth, report3, feedbackBody(c)).expect(201)
    ).body as Record<string, any>;
    await reply(c, fb2.id, replyBody()).expect(200);
    const report4 = await insertReport(id, 4);
    const fb3 = (
      await sendFeedback(c.customer.auth, report4, feedbackBody(c)).expect(201)
    ).body as Record<string, any>;
    await reply(c, fb3.id, replyBody()).expect(200);

    const report5 = await insertReport(id, 5);
    const limit = await sendFeedback(
      c.customer.auth,
      report5,
      feedbackBody(c),
    ).expect(409);
    expect(limit.body.message).toBe('CARE_FEEDBACK_LIMIT_REACHED');

    // Quá 48 giờ sau lúc nộp (đơn khác cho khỏi vướng trần 3).
    const d = await monitored();
    const old = await insertReport(d.order.orderId, 2, '48 hours 1 minute');
    const closed = await sendFeedback(
      d.customer.auth,
      old,
      feedbackBody(d),
    ).expect(409);
    expect(closed.body.message).toBe('CARE_FEEDBACK_WINDOW_CLOSED');
  });

  it('đơn cũ không có luật giám sát → 409 NOT_SUPPORTED', async () => {
    const c = await flow.toInCare();
    const reportId = await insertReport(c.order.orderId, 1);
    const res = await sendFeedback(
      c.customer.auth,
      reportId,
      feedbackBody(c),
    ).expect(409);
    expect(res.body.message).toBe('CARE_FEEDBACK_NOT_SUPPORTED');
  });

  it('khách bấm lấy về không bị chặn; vườn chốt phiếu trả khi còn phản ánh chờ trả lời → 409 CARE_FEEDBACK_PENDING; vườn trả lời (đơn đang trả) → chốt được', async () => {
    const c = await monitored();
    const id = c.order.orderId;
    const { feedback } = await openFeedback(c);
    await flow.post(`${id}/early-return`, c.customer.auth).expect(200);
    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
    for (const plantId of c.order.plantIds) {
      await flow
        .post(`${id}/return/plants/${plantId}/assess`, c.provider.auth, {
          checklist: { leaf: 'xanh' },
          photos: [{ photoUrl: 'https://example.com/out.jpg' }],
        })
        .expect(201);
    }
    const blocked = await flow
      .post(`${id}/return/complete`, c.provider.auth)
      .expect(409);
    expect(blocked.body.message).toBe('CARE_FEEDBACK_PENDING');
    expect((await flow.detail(id, c.provider.auth)).status).toBe(
      'RETURN_IN_PROGRESS',
    );

    await reply(c, feedback.id, replyBody([c.plantA])).expect(200);
    // Dòng chờ Admin không chặn chốt phiếu trả.
    const done = await flow
      .post(`${id}/return/complete`, c.provider.auth)
      .expect(200);
    expect(done.body.status).toBe('RETURN_AWAITING_CONFIRM');
  });

  it('bộ quét nhắc vườn khi còn 12 giờ và nhắc Admin khi còn 24 giờ — mỗi loại đúng 1 lần', async () => {
    const c = await monitored();
    const { feedback } = await openFeedback(c);
    // Còn 13 giờ → chưa nhắc.
    await flow.sql(
      `UPDATE care_report_feedbacks SET reply_due_at = now() + interval '13 hours' WHERE id = $1`,
      [feedback.id],
    );
    expect(await deadlines.remindFeedbackReplies(new Date())).toBe(0);
    await flow.sql(
      `UPDATE care_report_feedbacks SET reply_due_at = now() + interval '11 hours' WHERE id = $1`,
      [feedback.id],
    );
    expect(await deadlines.remindFeedbackReplies(new Date())).toBe(1);
    expect(await deadlines.remindFeedbackReplies(new Date())).toBe(0);
    expect(
      await flow.notices(c.provider.accountId, 'CARE_FEEDBACK_REPLY_REMINDER'),
    ).toHaveLength(1);

    await reply(c, feedback.id, replyBody([c.plantA])).expect(200);
    const admin = await flow.seed.admin();
    expect(await deadlines.remindFeedbackAdmins(new Date())).toBe(0);
    await flow.sql(
      `UPDATE care_report_feedback_plants SET admin_due_at = now() + interval '23 hours'
        WHERE feedback_id = $1 AND outcome = 'PENDING_ADMIN'`,
      [feedback.id],
    );
    expect(await deadlines.remindFeedbackAdmins(new Date())).toBe(1);
    expect(await deadlines.remindFeedbackAdmins(new Date())).toBe(0);
    expect(
      await flow.notices(admin.accountId, 'CARE_FEEDBACK_ADMIN_REMINDER'),
    ).toHaveLength(1);
  });

  // PR2 (chốt 19/12) đổi số ca này: trước PR2 là 0 · 412.000 · 72.000 (PR1 chưa đổi tiền). Nay kỳ 2 lỗi vườn gạch
  // ngày 4–6 của 2 cây, 9 kỳ còn lại vườn không nộp (đơn lùi 31 ngày) gạch nốt → 0 ô trả công.
  it('PR2: cây bị ghi lỗi vườn kỳ 2 + vườn bỏ mọi kỳ khác, chăm hết gói → chia 424.000 · 60.000 · 0', async () => {
    const c = await monitored();
    const id = c.order.orderId;
    const { feedback } = await openFeedback(c);
    const replied = await reply(c, feedback.id, replyBody()).expect(200);
    expect(outcomes(replied.body)).toEqual({
      [c.plantA]: 'FAULT',
      [c.plantB]: 'FAULT',
    });

    await flow.makeCareDue(id);
    await flow.returnToAwaiting(c);
    const done = await flow
      .post(`${id}/return/confirm`, c.customer.auth)
      .expect(200);
    expect(done.body.status).toBe('COMPLETED');
    expect(await flow.ledger(id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'REFUND', amount: '-424000' },
      { entry_type: 'PAYOUT', amount: '-60000' },
    ]);
    await flow.expectAllBooksZero(id);
  });
});
