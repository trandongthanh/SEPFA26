import { OrderDeadlinesService } from '../src/orders/order-deadlines.service';
import { allAcceptedPlantsFlagged } from '../src/orders/handover-assessment.rules';
import { createAuthTestApp, type AuthTestApp } from './auth-test-app';
import { OrderSeed, type DraftOrder } from './orders/order-seed';
import { ReturnFlow } from './orders/return-helpers';

/**
 * Nhận cây: phiếu chấm Lá / Thân / Rễ + cờ rủi ro có tác dụng (chốt 17/12/2026) trên Postgres thật.
 * Đơn mẫu 2 cây × 200.000, không khai giá, khách trả 484.000 (24.000 phí + 60.000 phí lấy cây).
 * Đơn theo luật giám sát = bản chụp gói có khoá monitoringCommitments (đặt từ 13/12).
 */
describe('Nhận cây — phiếu chấm + cờ rủi ro (e2e)', () => {
  let ctx: AuthTestApp;
  let seed: OrderSeed;
  let flow: ReturnFlow;

  beforeAll(async () => {
    ctx = await createAuthTestApp();
    seed = new OrderSeed(ctx);
    flow = new ReturnFlow(ctx, seed);
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  const MONITORED_PLAN = {
    careSchedule: [
      { category: 'WATERING', everyDays: 2, startDay: 1, detail: 'Tưới gốc' },
    ],
    inclusions: ['Tưới theo lộ trình'],
    exclusions: null,
    acceptanceConditions: ['Cây không thối nhũn'],
    careEnvironment: null,
    committedMetrics: [],
    suitableSpecies: null,
    monitoringCommitments: [],
  };

  const GOOD = {
    leafCondition: 'GOOD',
    stemCondition: 'GOOD',
    rootCondition: 'GOOD',
  };
  const accept = {
    ...GOOD,
    decision: 'ACCEPT',
    isHighRisk: false,
    photos: [
      { photoUrl: 'https://example.com/in.jpg', evidenceType: 'OVERVIEW' },
    ],
  };
  // Rễ Xấu, có ảnh cận rễ, nhận kèm cờ ghi bộ phận Rễ.
  const flagRoot = {
    ...GOOD,
    rootCondition: 'POOR',
    decision: 'ACCEPT_HIGH_RISK',
    isHighRisk: true,
    riskParts: ['ROOT'],
    photos: [
      { photoUrl: 'https://example.com/in.jpg', evidenceType: 'OVERVIEW' },
      { photoUrl: 'https://example.com/re-thoi.jpg', evidenceType: 'ROOT' },
    ],
  };

  /** Đơn đã chuyển tiền, vườn đang khám cây (HANDOVER_IN_PROGRESS). monitored=false → đơn cũ (không bản chụp). */
  const toHandover = async ({ monitored = true } = {}) => {
    const customer = await seed.customer();
    const provider = await seed.provider();
    const order: DraftOrder = await seed.draftOrder(customer, provider);
    const id = order.orderId;
    if (monitored) {
      await flow.sql(
        'UPDATE service_orders SET package_snapshot = $2 WHERE id = $1',
        [id, JSON.stringify(MONITORED_PLAN)],
      );
    }
    await flow.sql(
      `UPDATE customer_profiles
          SET bank_name = 'Vietcombank', bank_account = '9876543210',
              bank_holder = 'NGUYEN VAN MINH' WHERE id = $1`,
      [customer.profileId],
    );
    await flow.post(`${id}/submit`, customer.auth).expect(200);
    await flow
      .post(`${id}/negotiation/respond`, provider.auth, { response: 'ACCEPT' })
      .expect(200);
    await flow.post(`${id}/agreement/sign`, customer.auth).expect(200);
    await flow.post(`${id}/agreement/sign`, provider.auth).expect(200);
    await seed.webhook(order.orderCode, order.amountDue).expect(200);
    await flow.post(`${id}/handover/start`, provider.auth).expect(201);
    const [plantA, plantB] = order.plantIds;
    const assess = (plantId: string, body: object) =>
      flow.post(`${id}/handover/plants/${plantId}/assess`, provider.auth, body);
    return { customer, provider, order, id, plantA, plantB, assess };
  };

  it('phiếu chấm: đơn theo luật giám sát bắt buộc 3 mức, bộ phận Xấu cần ảnh cận đúng loại, cờ ghi 1–2 bộ phận Xấu; đơn cũ vẫn nhận checklist tự do', async () => {
    const h = await toHandover();
    const bad = async (body: object, code: string) => {
      const res = await h.assess(h.plantA, body).expect(400);
      expect(res.body.message).toBe(code);
    };
    await bad(
      {
        checklist: { leaf: 'xanh' },
        decision: 'ACCEPT',
        isHighRisk: false,
        photos: accept.photos,
      },
      'ASSESSMENT_CONDITIONS_REQUIRED',
    );
    await bad({ ...accept, rootCondition: 'POOR' }, 'PART_PHOTO_REQUIRED');
    await bad({ ...flagRoot, riskParts: [] }, 'RISK_PARTS_REQUIRED');
    await bad({ ...flagRoot, riskParts: ['LEAF'] }, 'RISK_PART_NOT_POOR');
    await bad(
      {
        leafCondition: 'POOR',
        stemCondition: 'POOR',
        rootCondition: 'POOR',
        decision: 'ACCEPT_HIGH_RISK',
        isHighRisk: true,
        riskParts: ['LEAF', 'STEM', 'ROOT'],
        photos: ['LEAF', 'STEM', 'ROOT'].map((evidenceType) => ({
          photoUrl: `https://example.com/${evidenceType}.jpg`,
          evidenceType,
        })),
      },
      'RISK_PARTS_TOO_MANY',
    );
    await bad({ ...accept, riskParts: ['ROOT'] }, 'RISK_PARTS_NOT_ALLOWED');
    await h.assess(h.plantA, flagRoot).expect(201);

    const [plant] = await flow.sql(
      'SELECT handover_decision, is_high_risk, risk_parts FROM plants WHERE id = $1',
      [h.plantA],
    );
    expect(plant).toEqual({
      handover_decision: 'ACCEPT_HIGH_RISK',
      is_high_risk: true,
      risk_parts: ['ROOT'],
    });
    const [saved] = await flow.sql(
      `SELECT leaf_condition, stem_condition, root_condition, risk_parts, checklist
         FROM plant_assessments WHERE plant_id = $1`,
      [h.plantA],
    );
    expect(saved).toEqual({
      leaf_condition: 'GOOD',
      stem_condition: 'GOOD',
      root_condition: 'POOR',
      risk_parts: ['ROOT'],
      checklist: { leaf: 'GOOD', stem: 'GOOD', root: 'POOR' },
    });

    // Đơn cũ (không bản chụp gói): checklist tự do như trước, không có bộ phận cờ.
    const legacy = await toHandover({ monitored: false });
    await legacy
      .assess(legacy.plantA, {
        checklist: { leaf: 'xanh' },
        decision: 'ACCEPT',
        isHighRisk: false,
        photos: [{ photoUrl: 'https://example.com/in.jpg' }],
      })
      .expect(201);
  });

  it('đi bằng API thật: vườn gắn cờ cây B rồi đổi ý về Nhận thường → cờ xoá; gắn lại cờ, khách giao cả 2 cây → tới IN_CARE cây B vẫn mang bộ phận cờ [ROOT]', async () => {
    const h = await toHandover();
    await h.assess(h.plantA, accept).expect(201);
    await h.assess(h.plantB, flagRoot).expect(201);
    await h.assess(h.plantB, accept).expect(201);
    const [cleared] = await flow.sql(
      'SELECT handover_decision, is_high_risk, risk_parts FROM plants WHERE id = $1',
      [h.plantB],
    );
    expect(cleared).toEqual({
      handover_decision: 'ACCEPT',
      is_high_risk: false,
      risk_parts: [],
    });
    await h.assess(h.plantB, flagRoot).expect(201);
    await flow.post(`${h.id}/handover/complete`, h.provider.auth).expect(200);
    await flow.post(`${h.id}/handover/confirm`, h.customer.auth).expect(200);
    await seed.paySecurityDeposit(h.id);
    const rows = await flow.sql(
      `SELECT p.id, p.handover_decision, p.risk_parts, o.status
         FROM plants p JOIN service_orders o ON o.id = p.service_order_id
        WHERE o.id = $1 ORDER BY p.name`,
      [h.id],
    );
    expect(rows).toEqual([
      {
        id: h.plantA,
        handover_decision: 'ACCEPT',
        risk_parts: [],
        status: 'IN_CARE',
      },
      {
        id: h.plantB,
        handover_decision: 'ACCEPT_HIGH_RISK',
        risk_parts: ['ROOT'],
        status: 'IN_CARE',
      },
    ]);
  });

  it('khách giữ lại cây gắn cờ: tiền bảo đảm 800.000 → 400.000, giá công chốt 200.000; cuối đơn khách được hoàn 212.000, vườn giữ phí lấy cây', async () => {
    const h = await toHandover();
    await h.assess(h.plantA, accept).expect(201);
    await h.assess(h.plantB, flagRoot).expect(201);
    const completed = await flow
      .post(`${h.id}/handover/complete`, h.provider.auth)
      .expect(200);
    expect(completed.body.securityDepositAmount).toBe('800000');

    // Khách xem biên bản: ảnh lúc đặt đơn cạnh phiếu chấm của vườn.
    const view = await flow.detail(h.id, h.customer.auth);
    const plantB = (view.plants as Array<Record<string, any>>).find(
      (plant) => plant.id === h.plantB,
    )!;
    expect(plantB.initialPhotos).toHaveLength(1);
    expect(plantB.riskParts).toEqual(['ROOT']);
    const inAssessments = view.handover.assessments as Array<
      Record<string, any>
    >;
    expect(inAssessments.find((row) => row.plantId === h.plantB)).toMatchObject(
      {
        rootCondition: 'POOR',
        riskParts: ['ROOT'],
        photos: expect.arrayContaining([
          expect.objectContaining({ evidenceType: 'ROOT' }),
        ]),
      },
    );

    // Chỉ cây gắn cờ mới được giữ lại; giữ hết → phải dùng "không giao cây".
    const notFlagged = await flow
      .post(`${h.id}/handover/confirm`, h.customer.auth, {
        keepPlantIds: [h.plantA],
      })
      .expect(400);
    expect(notFlagged.body.message).toBe('PLANT_NOT_FLAGGED');

    const confirmed = await flow
      .post(`${h.id}/handover/confirm`, h.customer.auth, {
        keepPlantIds: [h.plantB],
      })
      .expect(200);
    expect(confirmed.body).toMatchObject({
      finalTotal: '200000',
      securityDepositAmount: '400000',
      withdrawnPlantIds: [h.plantB],
    });
    const [kept] = await flow.sql(
      'SELECT handover_decision, excluded_by, protection_cap FROM plants WHERE id = $1',
      [h.plantB],
    );
    expect(kept).toEqual({
      handover_decision: 'REJECT',
      excluded_by: 'CUSTOMER',
      protection_cap: null,
    });

    await seed.paySecurityDeposit(h.id);
    await flow.makeCareDue(h.id);
    await flow.post(`${h.id}/return/start`, h.provider.auth).expect(200);
    await flow
      .post(`${h.id}/return/plants/${h.plantA}/assess`, h.provider.auth, {
        checklist: { leaf: 'xanh' },
        photos: [{ photoUrl: 'https://example.com/out.jpg' }],
      })
      .expect(201);
    await flow.post(`${h.id}/return/complete`, h.provider.auth).expect(200);
    const done = await flow
      .post(`${h.id}/return/confirm`, h.customer.auth)
      .expect(200);
    // PR2 [mọi đơn] (chốt 19/12): đơn có luật giám sát mà vườn không nộp kỳ nào trong 30 ngày → 10 kỳ bỏ lỡ gạch
    // trọn 30 ô của cây A → công 0. Khách: 200.000 + 12.000 của cây giữ lại + 200.000 + 12.000 công không trả
    // = 424.000; vườn chỉ còn phí lấy cây 60.000; nền tảng 0. (Trước PR2: 212.000 · 236.000 · 36.000.)
    expect(done.body.settlement).toMatchObject({
      customerTotal: '484000',
      refundAmount: '424000',
    });
    expect(await flow.ledger(h.id, 'ORDER')).toEqual([
      { entry_type: 'DEPOSIT', amount: '484000' },
      { entry_type: 'REFUND', amount: '-424000' },
      { entry_type: 'PAYOUT', amount: '-60000' },
    ]);
  });

  it('mọi cây vườn nhận đều gắn cờ, khách không giao cây → tính như vườn không nhận: khách 484.000, vườn +1 lần bỏ đơn', async () => {
    const h = await toHandover();
    await h.assess(h.plantA, flagRoot).expect(201);
    await h.assess(h.plantB, flagRoot).expect(201);
    await flow.post(`${h.id}/handover/complete`, h.provider.auth).expect(200);

    const all = await flow
      .post(`${h.id}/handover/confirm`, h.customer.auth, {
        keepPlantIds: [h.plantA, h.plantB],
      })
      .expect(400);
    expect(all.body.message).toBe('ALL_PLANTS_WITHDRAWN');

    // Số xem trước khớp số bấm thật: hoàn 100%, vườn không giữ phí lấy cây.
    const view = await flow.detail(h.id, h.customer.auth);
    expect(view.declinePreview).toEqual({
      refundAmount: '484000',
      declaredDepositReturned: '0',
      pickupFeeKept: '0',
      cancelCode: 'PROVIDER_CANNOT_SERVE',
    });

    const declined = await flow
      .post(`${h.id}/handover/decline`, h.customer.auth, {
        reason: 'Vườn gắn cờ cả hai cây, tôi giữ lại',
      })
      .expect(200);
    expect(declined.body).toMatchObject({
      status: 'CANCELLED',
      refundAmount: '484000',
      cancelCode: 'PROVIDER_CANNOT_SERVE',
    });
    const [order] = await flow.sql(
      'SELECT cancel_code, cancelled_by FROM service_orders WHERE id = $1',
      [h.id],
    );
    expect(order).toEqual({
      cancel_code: 'PROVIDER_CANNOT_SERVE',
      cancelled_by: 'CUSTOMER',
    });
    const [provider] = await flow.sql(
      'SELECT cancelled_order_count FROM provider_profiles WHERE id = $1',
      [h.provider.profileId],
    );
    expect(provider.cancelled_order_count).toBe(1);
    expect(await flow.balance(h.id, 'ORDER')).toBe('0');
    expect(await flow.disbursements(h.id)).toEqual([
      { type: 'REFUND', amount: '484000', to: 'CUSTOMER' },
    ]);
    const [state] = await flow.sql(
      `SELECT h.status AS handover, a.status AS agreement
         FROM handovers h JOIN service_agreements a ON a.service_order_id = h.service_order_id
        WHERE h.service_order_id = $1 AND h.handover_type = 'IN'`,
      [h.id],
    );
    expect(state).toEqual({ handover: 'CANCELLED', agreement: 'CANCELLED' });
  });

  it('vườn từ chối 1 cây + gắn cờ cây còn lại, khách không giao → cũng hoàn 100% (mọi cây vườn NHẬN đều gắn cờ)', async () => {
    const h = await toHandover();
    await h
      .assess(h.plantA, {
        ...GOOD,
        decision: 'REJECT',
        isHighRisk: false,
        photos: accept.photos,
      })
      .expect(201);
    await h.assess(h.plantB, flagRoot).expect(201);
    await flow.post(`${h.id}/handover/complete`, h.provider.auth).expect(200);
    const declined = await flow
      .post(`${h.id}/handover/decline`, h.customer.auth, {
        reason: 'Không gửi nữa',
      })
      .expect(200);
    expect(declined.body).toMatchObject({
      refundAmount: '484000',
      cancelCode: 'PROVIDER_CANNOT_SERVE',
    });
  });

  it('mọi cây gắn cờ, khách im lặng quá 2 giờ → bộ quét huỷ như vườn không nhận: khách 484.000, vườn +1', async () => {
    const h = await toHandover();
    await h.assess(h.plantA, flagRoot).expect(201);
    await h.assess(h.plantB, flagRoot).expect(201);
    await flow.post(`${h.id}/handover/complete`, h.provider.auth).expect(200);
    await flow.sql(
      `UPDATE handovers SET customer_confirm_due_at = now() - interval '1 minute'
        WHERE service_order_id = $1 AND handover_type = 'IN'`,
      [h.id],
    );
    const deadlines = ctx.app.get(OrderDeadlinesService);
    expect(await deadlines.cancelUnconfirmedHandovers()).toBe(1);
    const [order] = await flow.sql(
      'SELECT status, cancel_code, cancelled_by FROM service_orders WHERE id = $1',
      [h.id],
    );
    expect(order).toEqual({
      status: 'CANCELLED',
      cancel_code: 'PROVIDER_CANNOT_SERVE',
      cancelled_by: 'SYSTEM',
    });
    expect(await flow.disbursements(h.id)).toEqual([
      { type: 'REFUND', amount: '484000', to: 'CUSTOMER' },
    ]);
    const [provider] = await flow.sql(
      'SELECT cancelled_order_count FROM provider_profiles WHERE id = $1',
      [h.provider.profileId],
    );
    expect(provider.cancelled_order_count).toBe(1);
  });

  it('giữ lại cây: id không thuộc đơn → 404; đơn cũ (ký trước luật giám sát) → KEEP_PLANTS_NOT_SUPPORTED, mọi cây gắn cờ + decline vẫn như cũ (424.000)', async () => {
    const h = await toHandover();
    await h.assess(h.plantA, accept).expect(201);
    await h.assess(h.plantB, flagRoot).expect(201);
    await flow.post(`${h.id}/handover/complete`, h.provider.auth).expect(200);
    const notMine = await flow
      .post(`${h.id}/handover/confirm`, h.customer.auth, {
        keepPlantIds: ['8c1f2a52-6b0e-4d3f-9a51-0c7d3c2b9e10'],
      })
      .expect(404);
    expect(notMine.body.message).toBe('PLANT_NOT_FOUND');

    const legacy = await toHandover({ monitored: false });
    const legacyFlag = {
      checklist: { leaf: 'vàng' },
      decision: 'ACCEPT_HIGH_RISK',
      isHighRisk: true,
      riskParts: ['ROOT'], // đơn cũ: bỏ qua, không lỗi
      photos: [{ photoUrl: 'https://example.com/in.jpg' }],
    };
    await legacy.assess(legacy.plantA, legacyFlag).expect(201);
    await legacy.assess(legacy.plantB, legacyFlag).expect(201);
    const [legacyPlant] = await flow.sql(
      'SELECT risk_parts FROM plants WHERE id = $1',
      [legacy.plantA],
    );
    expect(legacyPlant.risk_parts).toEqual([]);
    await flow
      .post(`${legacy.id}/handover/complete`, legacy.provider.auth)
      .expect(200);
    const keep = await flow
      .post(`${legacy.id}/handover/confirm`, legacy.customer.auth, {
        keepPlantIds: [legacy.plantA],
      })
      .expect(400);
    expect(keep.body.message).toBe('KEEP_PLANTS_NOT_SUPPORTED');
    const declined = await flow
      .post(`${legacy.id}/handover/decline`, legacy.customer.auth, {
        reason: 'Không gửi nữa',
      })
      .expect(200);
    expect(declined.body).toMatchObject({
      refundAmount: '424000',
      cancelCode: 'CUSTOMER_DECLINED',
    });
  });

  it('allAcceptedPlantsFlagged: chỉ đúng khi có ≥ 1 cây nhận và mọi cây nhận đều gắn cờ', () => {
    const d = (...decisions: (string | null)[]) =>
      decisions.map((handoverDecision) => ({ handoverDecision }));
    expect(allAcceptedPlantsFlagged(d())).toBe(false);
    expect(allAcceptedPlantsFlagged(d('REJECT', 'REJECT'))).toBe(false);
    expect(allAcceptedPlantsFlagged(d('ACCEPT_HIGH_RISK', 'ACCEPT'))).toBe(
      false,
    );
    expect(allAcceptedPlantsFlagged(d('ACCEPT_HIGH_RISK', 'REJECT'))).toBe(
      true,
    );
    expect(allAcceptedPlantsFlagged(d('ACCEPT_HIGH_RISK', null))).toBe(true);
  });

  it('chỉ một phần cây gắn cờ mà khách không giao cây → như cũ: vườn giữ phí lấy cây (khách 424.000)', async () => {
    const h = await toHandover();
    await h.assess(h.plantA, accept).expect(201);
    await h.assess(h.plantB, flagRoot).expect(201);
    await flow.post(`${h.id}/handover/complete`, h.provider.auth).expect(200);
    const declined = await flow
      .post(`${h.id}/handover/decline`, h.customer.auth, {
        reason: 'Đổi ý không gửi nữa',
      })
      .expect(200);
    expect(declined.body).toMatchObject({
      refundAmount: '424000',
      cancelCode: 'CUSTOMER_DECLINED',
    });
  });
});
