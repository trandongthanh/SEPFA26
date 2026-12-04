import request from 'supertest';
import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrderSeed } from './orders/order-seed';
import {
  FAR_PHOTO,
  HOUR_MS,
  NEAR_PHOTO,
  ReturnFlow,
  type ReturnCtx,
} from './orders/return-helpers';

const API = '/api/v1';
const MINUTE_MS = 60 * 1000;

/**
 * Khách vắng khi vườn tới trả cây (luật áp cho mọi đơn), trên Postgres thật.
 * Đơn mẫu tới IN_CARE bằng API thật; đơn thường lùi hạn chăm cho vườn mở phiên trả; giờ báo vắng / giờ giao lại
 * lùi bằng SQL. Toạ độ lấy cây 10.77, 106.70; ảnh lệch 0,0072° vĩ độ ≈ 800 m.
 */
describe('Khách vắng khi trả cây (e2e)', () => {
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

  const reschedule = (c: ReturnCtx, at: number | string) =>
    flow.post(`${c.order.orderId}/return/reschedule`, c.customer.auth, {
      redeliveryAt: typeof at === 'string' ? at : new Date(at).toISOString(),
    });

  const status = async (orderId: string) =>
    (
      await flow.sql(`SELECT status FROM service_orders WHERE id = $1`, [
        orderId,
      ])
    )[0].status as string;

  // Đơn thường đã hết hạn chăm.
  const toCareDue = async () => {
    const c = await flow.toInCare();
    await flow.makeCareDue(c.order.orderId);
    return c;
  };

  it('báo vắng lần 1: 0 ảnh → ABSENCE_PHOTO_REQUIRED; ảnh cách 800 m → ABSENCE_GPS_TOO_FAR; 1 ảnh đúng chỗ → IN_CARE, đồng hồ dừng, khách được chọn lại giờ + nhận CUSTOMER_ABSENT', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);

    for (const photos of [[], undefined]) {
      const none = await flow
        .post(`${id}/return/cancel`, c.provider.auth, {
          reason: 'Khách vắng',
          reasonCode: 'CUSTOMER_ABSENT',
          ...(photos ? { photos } : {}),
        })
        .expect(400);
      expect(none.body.message).toBe('ABSENCE_PHOTO_REQUIRED');
    }
    const far = await flow.reportAbsent(c, [FAR_PHOTO]).expect(400);
    expect(far.body.message).toBe('ABSENCE_GPS_TOO_FAR');
    // Ảnh không GPS không tính.
    const noGps = await flow
      .reportAbsent(c, [{ photoUrl: 'https://example.com/khong-gps.jpg' }])
      .expect(400);
    expect(noGps.body.message).toBe('ABSENCE_GPS_TOO_FAR');
    // Lỗi → rollback: phiên vẫn mở, chưa lưu ảnh nào.
    expect(await status(id)).toBe('RETURN_IN_PROGRESS');
    expect(
      await flow.sql(`SELECT id FROM handover_cancel_photos`),
    ).toHaveLength(0);

    // 1 ảnh xa + 1 ảnh đúng chỗ → đủ (chỉ cần 1 ảnh ≤ 500 m).
    const ok = await flow.reportAbsent(c, [FAR_PHOTO, NEAR_PHOTO]).expect(200);
    expect(ok.body).toEqual({ status: 'IN_CARE', customerAbsentCount: 1 });

    const view = await flow.detail(id, c.customer.auth);
    expect(view.status).toBe('IN_CARE');
    expect(view.isReturnOverdue).toBe(false);
    expect(view.earlyReturnPreview).toBeNull();
    expect(view.returnSchedule).toMatchObject({
      returnDueAt: null,
      isLate: false,
      absentCount: 1,
      absentReportedAt: expect.any(String),
      rescheduleDeadline: expect.any(String),
      canReschedule: true,
      redeliveryEarliest: expect.any(String),
      redeliveryLatest: expect.any(String),
      redeliveryAt: null,
      secondAbsenceWindow: null,
      awaitingAdmin: false,
    });
    const rs = view.returnSchedule;
    expect(
      new Date(rs.rescheduleDeadline).getTime() -
        new Date(rs.absentReportedAt).getTime(),
    ).toBe(48 * HOUR_MS);
    expect(rs.redeliveryLatest).toBe(rs.rescheduleDeadline);
    // Vườn không có nút chọn lại giờ.
    expect(
      (await flow.detail(id, c.provider.auth)).returnSchedule.canReschedule,
    ).toBe(false);

    const notices = await flow.notices(c.customer.accountId, 'CUSTOMER_ABSENT');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      type: 'SYSTEM_ANNOUNCEMENT',
      ref_id: id,
      metadata: {
        absentCount: 1,
        rescheduleDeadline: rs.rescheduleDeadline,
        // Phải bấm chọn trước báo vắng + 45 giờ (giờ giao ≥ lúc chọn + 3 giờ, ≤ báo vắng + 48 giờ).
        rescheduleChooseBy: new Date(
          new Date(rs.rescheduleDeadline).getTime() - 3 * HOUR_MS,
        ).toISOString(),
      },
    });
    const [absentNotice] = await flow.sql(
      `SELECT body FROM notifications WHERE account_id = $1 AND metadata->>'event' = 'CUSTOMER_ABSENT'`,
      [c.customer.accountId],
    );
    expect(absentNotice.body).toMatch(
      /chọn lại giờ giao trước \d{2}:\d{2} \d{2}\/\d{2}\./,
    );
    const photos = await flow.sql(
      `SELECT distance_m FROM handover_cancel_photos ORDER BY distance_m`,
    );
    expect(photos.map((p) => p.distance_m as number)).toEqual([
      0,
      expect.any(Number),
    ]);
    expect(photos[1].distance_m).toBeGreaterThan(500);

    // Đã báo vắng → vườn không đề xuất add-on mới được.
    const blocked = await flow
      .post(`${id}/addons`, c.provider.auth, {
        title: 'Thay giá thể',
        reason: 'Giá thể đã mục',
        price: '100000',
        photoUrls: ['https://example.com/re-ung.jpg'],
      })
      .expect(409);
    expect(blocked.body.message).toBe('ADDON_BLOCKED_RETURNING');
  });

  it('huỷ phiên lý do khác (OTHER) như cũ: không cần ảnh, không đổi số lần vắng', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
    const other = await flow
      .post(`${id}/return/cancel`, c.provider.auth, {
        reason: 'Xe hỏng, hẹn lại chiều nay',
      })
      .expect(200);
    expect(other.body).toEqual({ status: 'IN_CARE', customerAbsentCount: 0 });

    await flow.startAndReportAbsent(c);
    // Vắng 1 lần thì khách phải chọn lại giờ rồi vườn mới mở phiên được (AWAITING_REDELIVERY_TIME).
    await reschedule(c, Date.now() + 4 * HOUR_MS).expect(200);
    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
    const again = await flow
      .post(`${id}/return/cancel`, c.provider.auth, {
        reason: 'Xe hỏng',
        reasonCode: 'OTHER',
      })
      .expect(200);
    expect(again.body).toEqual({ status: 'IN_CARE', customerAbsentCount: 1 });
  });

  it('chọn lại giờ: chưa vắng → RESCHEDULE_NOT_AVAILABLE; +2 giờ → REDELIVERY_TOO_SOON; quá báo vắng + 48 giờ → REDELIVERY_TOO_LATE; +4 giờ → OK (hạn = giờ chọn + 30′); lần 2 → RESCHEDULE_ALREADY_USED', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;

    const notYet = await reschedule(c, Date.now() + 4 * HOUR_MS).expect(409);
    expect(notYet.body.message).toBe('RESCHEDULE_NOT_AVAILABLE');

    await flow.startAndReportAbsent(c);
    // Vườn không gọi được route của khách.
    await flow
      .post(`${id}/return/reschedule`, c.provider.auth, {
        redeliveryAt: new Date(Date.now() + 4 * HOUR_MS).toISOString(),
      })
      .expect(403);

    const soon = await reschedule(c, Date.now() + 2 * HOUR_MS).expect(400);
    expect(soon.body.message).toBe('REDELIVERY_TOO_SOON');
    const late = await reschedule(c, Date.now() + 49 * HOUR_MS).expect(400);
    expect(late.body.message).toBe('REDELIVERY_TOO_LATE');
    // Thiếu múi giờ → 400 từ DTO.
    await reschedule(c, '2026-12-12T12:00:00').expect(400);

    const chosen = new Date(Date.now() + 4 * HOUR_MS);
    chosen.setUTCMilliseconds(0);
    const ok = await reschedule(c, chosen.getTime()).expect(200);
    expect(ok.body).toEqual({
      orderId: id,
      redeliveryAt: chosen.toISOString(),
      returnDueAt: new Date(chosen.getTime() + 30 * MINUTE_MS).toISOString(),
    });

    const view = await flow.detail(id, c.customer.auth);
    expect(view.returnSchedule).toMatchObject({
      returnDueAt: ok.body.returnDueAt,
      absentCount: 1,
      canReschedule: false,
      redeliveryAt: chosen.toISOString(),
      // Báo vắng lần 2 từ giờ chọn trở đi, không có mốc trên.
      secondAbsenceWindow: { from: chosen.toISOString(), to: null },
    });
    const notices = await flow.notices(
      c.provider.accountId,
      'REDELIVERY_SCHEDULED',
    );
    expect(notices).toHaveLength(1);

    const twice = await reschedule(c, Date.now() + 5 * HOUR_MS).expect(409);
    expect(twice.body.message).toBe('RESCHEDULE_ALREADY_USED');
  });

  it('quá 48 giờ sau báo vắng → RESCHEDULE_WINDOW_CLOSED, nút chọn giờ ẩn', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    await flow.startAndReportAbsent(c);
    // 3 giờ cuối của khung 48 giờ: không còn giờ hợp lệ → WINDOW_CLOSED (không phải REDELIVERY_TOO_SOON).
    await flow.sql(
      `UPDATE service_orders SET absent_reported_at = now() - interval '46 hours' WHERE id = $1`,
      [id],
    );
    const lastHours = await reschedule(c, Date.now() + HOUR_MS).expect(409);
    expect(lastHours.body.message).toBe('RESCHEDULE_WINDOW_CLOSED');
    await flow.sql(
      `UPDATE service_orders SET absent_reported_at = now() - interval '48 hours 1 minute' WHERE id = $1`,
      [id],
    );
    const closed = await reschedule(c, Date.now() + 4 * HOUR_MS).expect(409);
    expect(closed.body.message).toBe('RESCHEDULE_WINDOW_CLOSED');
    expect(
      (await flow.detail(id, c.customer.auth)).returnSchedule,
    ).toMatchObject({
      canReschedule: false,
      redeliveryEarliest: null,
      redeliveryLatest: null,
    });
  });

  it('vắng 1 lần chưa chọn giờ → vườn mở phiên trả bị AWAITING_REDELIVERY_TIME, đơn vẫn IN_CARE', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    await flow.startAndReportAbsent(c);
    const blocked = await flow
      .post(`${id}/return/start`, c.provider.auth)
      .expect(409);
    expect(blocked.body.message).toBe('AWAITING_REDELIVERY_TIME');
    expect(await status(id)).toBe('IN_CARE');
  });

  it('vắng lần 2 lúc giờ chọn + 31′ (bộ quét đã ghi trễ) → vẫn nhận, absentCount 2, trễ giữ nguyên', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    await flow.startAndReportAbsent(c);
    await reschedule(c, Date.now() + 4 * HOUR_MS).expect(200);
    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
    // Tua: giờ chọn là 31 phút trước → hạn trả (giờ chọn + 30′) đã qua 1 phút.
    await flow.sql(
      `UPDATE service_orders SET redelivery_at = now() - interval '31 minutes',
              return_due_at = now() - interval '1 minute' WHERE id = $1`,
      [id],
    );
    expect(await deadlines.flagLateReturns()).toBe(1);
    const [{ return_late_at: lateAt }] = await flow.sql(
      `SELECT return_late_at FROM service_orders WHERE id = $1`,
      [id],
    );
    expect(lateAt).not.toBeNull();

    const second = await flow.reportAbsent(c).expect(200);
    expect(second.body).toEqual({ status: 'IN_CARE', customerAbsentCount: 2 });
    const view = await flow.detail(id, c.customer.auth);
    expect(view.returnSchedule).toMatchObject({
      absentCount: 2,
      isLate: true,
      awaitingAdmin: true,
    });
  });

  it('vắng lần 2: trước giờ chọn → CUSTOMER_ABSENT_OUTSIDE_WINDOW; từ giờ chọn → absentCount 2, chờ Admin, Admin nhận ABANDON_REVIEW; vườn mở lại phiên → AWAITING_ADMIN_REVIEW', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    const admin = await flow.seed.admin();
    await flow.startAndReportAbsent(c);
    await reschedule(c, Date.now() + 4 * HOUR_MS).expect(200);

    // Đã chọn giờ → vườn mở phiên được; báo vắng sớm hơn giờ chọn → 409, phiên vẫn mở.
    await flow.post(`${id}/return/start`, c.provider.auth).expect(200);
    const early = await flow.reportAbsent(c).expect(409);
    expect(early.body.message).toBe('CUSTOMER_ABSENT_OUTSIDE_WINDOW');
    expect(await status(id)).toBe('RETURN_IN_PROGRESS');

    // Tua: giờ chọn là 10 phút trước → đã tới giờ, báo vắng lần 2 được.
    await flow.sql(
      `UPDATE service_orders SET redelivery_at = now() - interval '10 minutes',
              return_due_at = now() + interval '20 minutes' WHERE id = $1`,
      [id],
    );
    const second = await flow.reportAbsent(c).expect(200);
    expect(second.body).toEqual({ status: 'IN_CARE', customerAbsentCount: 2 });

    const view = await flow.detail(id, c.customer.auth);
    expect(view.returnSchedule).toMatchObject({
      returnDueAt: null,
      absentCount: 2,
      canReschedule: false,
      secondAbsenceWindow: null,
      awaitingAdmin: true,
    });
    expect(view.abandonReviewAt).toEqual(expect.any(String));
    const adminNotices = await flow.notices(admin.accountId, 'ABANDON_REVIEW');
    expect(adminNotices).toHaveLength(1);
    expect(adminNotices[0].ref_id).toBe(id);
    expect(
      await flow.notices(c.customer.accountId, 'CUSTOMER_ABSENT'),
    ).toHaveLength(2);

    const list = await request(flow.http)
      .get(`${API}/admin/orders/abandon-reviews`)
      .set(admin.auth)
      .expect(200);
    expect(list.body).toMatchObject({ total: 1, page: 1, limit: 10 });
    expect(list.body.data[0]).toMatchObject({
      orderId: id,
      orderCode: c.order.orderCode,
      isEarlyReturn: false,
      absentCount: 2,
      canAbandon: true,
    });

    // Đang chờ Admin xét bỏ cây → vườn không mở phiên trả được (nên cũng không có lần vắng thứ 3).
    const blocked = await flow
      .post(`${id}/return/start`, c.provider.auth)
      .expect(409);
    expect(blocked.body.message).toBe('AWAITING_ADMIN_REVIEW');
    expect(await status(id)).toBe('IN_CARE');
  });

  it('đơn đã báo vắng (hạn chăm còn) → bấm lấy sớm bị RETURN_ABSENCE_PENDING', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    await flow.startAndReportAbsent(c);
    // Đưa hạn chăm về tương lai để chỉ còn điều kiện "đã báo vắng" chặn.
    await flow.sql(
      `UPDATE service_orders SET care_due_at = now() + interval '5 days' WHERE id = $1`,
      [id],
    );
    expect(
      (await flow.detail(id, c.customer.auth)).earlyReturnPreview,
    ).toBeNull();
    const res = await flow
      .post(`${id}/early-return`, c.customer.auth)
      .expect(409);
    expect(res.body.message).toBe('RETURN_ABSENCE_PENDING');
  });

  it('đơn trả sớm, khách vắng: đồng hồ 24 giờ dừng, bộ quét không tính trễ', async () => {
    const c = await flow.toInCare();
    const id = c.order.orderId;
    await flow.setCareElapsed(id);
    await flow.post(`${id}/early-return`, c.customer.auth).expect(200);
    await flow.startAndReportAbsent(c);

    const view = await flow.detail(id, c.customer.auth);
    expect(view.earlyReturn).toMatchObject({ usedDays: 10 });
    expect(view.returnSchedule).toMatchObject({
      returnDueAt: null,
      absentCount: 1,
      canReschedule: true,
      isLate: false,
    });
    expect(await deadlines.flagLateReturns()).toBe(0);
    expect(await deadlines.remindReturnsDue()).toBe(0);
  });

  it('bộ quét xét bỏ cây: vắng 1 lần + quá 48 giờ chưa chọn giờ → abandonReviewAt có, Admin thấy trong danh sách; đúng hạn chưa quá thì chưa', async () => {
    const c = await toCareDue();
    const id = c.order.orderId;
    const admin = await flow.seed.admin();
    await flow.startAndReportAbsent(c);

    await flow.sql(
      `UPDATE service_orders SET absent_reported_at = now() - interval '47 hours 59 minutes' WHERE id = $1`,
      [id],
    );
    expect(await deadlines.flagAbandonReviews()).toBe(0);

    await flow.sql(
      `UPDATE service_orders SET absent_reported_at = now() - interval '48 hours 1 minute' WHERE id = $1`,
      [id],
    );
    expect(await deadlines.flagAbandonReviews()).toBe(1);
    expect(await deadlines.flagAbandonReviews()).toBe(0);

    const view = await flow.detail(id, c.customer.auth);
    expect(view.abandonReviewAt).toEqual(expect.any(String));
    expect(view.returnSchedule.awaitingAdmin).toBe(true);
    expect(await flow.notices(admin.accountId, 'ABANDON_REVIEW')).toHaveLength(
      1,
    );

    const list = await request(flow.http)
      .get(`${API}/admin/orders/abandon-reviews?page=1&limit=10`)
      .set(admin.auth)
      .expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.data[0]).toMatchObject({
      orderId: id,
      absentCount: 1,
      redeliveryAt: null,
      abandonReviewAt: expect.any(String),
      canAbandon: true,
    });
  });
});
