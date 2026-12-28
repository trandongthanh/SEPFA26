import { ConfigService } from '@nestjs/config';
import type { AuthTestApp } from '../auth-test-app';
import type { OrderSeed } from './order-seed';
import { PICKUP_GPS, type ReturnFlow } from './return-helpers';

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

/** Hai ảnh khám cây: toàn cây + cận rễ. `gps` rỗng = điện thoại vườn không gửi vị trí. */
export const examPhotos = (gps: object = PICKUP_GPS) => [
  {
    photoUrl: 'https://example.com/toan-cay.jpg',
    evidenceType: 'OVERVIEW',
    ...gps,
  },
  {
    photoUrl: 'https://example.com/re-thoi.jpg',
    evidenceType: 'ROOT',
    ...gps,
  },
];

/** Từ chối vì rễ Xấu (có ảnh cận rễ). */
export const rejectPoor = (gps?: object) => ({
  ...GOOD,
  rootCondition: 'POOR',
  decision: 'REJECT',
  rejectReason: 'POOR_CONDITION',
  isHighRisk: false,
  photos: examPhotos(gps),
});
export const rejectWrongPlant = (gps?: object) => ({
  ...GOOD,
  decision: 'REJECT',
  rejectReason: 'WRONG_PLANT',
  isHighRisk: false,
  photos: examPhotos(gps),
});
export const flagRoot = (gps?: object) => ({
  ...GOOD,
  rootCondition: 'POOR',
  decision: 'ACCEPT_HIGH_RISK',
  isHighRisk: true,
  riskParts: ['ROOT'],
  photos: examPhotos(gps),
});
export const accept = (gps?: object) => ({
  ...GOOD,
  decision: 'ACCEPT',
  isHighRisk: false,
  photos: examPhotos(gps),
});

/**
 * Bật lại các số thật cho một bộ test (setup-e2e-env.ts tắt khoá giờ và khoảng cách cho các bộ cũ).
 * Gọi trong beforeEach; `jest.restoreAllMocks()` ở afterEach.
 */
export function usePickupRules(
  ctx: AuthTestApp,
  overrides: Record<string, number> = {},
) {
  const config = ctx.app.get(ConfigService);
  const real = config.get.bind(config) as (key: string) => unknown;
  const values: Record<string, number> = {
    HANDOVER_OPEN_BEFORE_MINUTES: 180,
    PICKUP_PHOTO_MAX_DISTANCE_M: 500,
    PICKUP_FEE_COMPLAINT_MINUTES: 4320,
    ...overrides,
  };
  jest
    .spyOn(config, 'get')
    .mockImplementation(((key: string) =>
      key in values ? values[key] : real(key)) as never);
}

/**
 * Đơn mẫu 2 cây × 200.000, khách đã trả 484.000, giờ hẹn cách bây giờ `pickupInMinutes` phút.
 * `started` = vườn đã mở phiên; `declared` = cây A khai giá 3.000.000 (khách nộp thêm 300.000).
 */
export async function paidOrder(
  flow: ReturnFlow,
  seed: OrderSeed,
  {
    pickupInMinutes = 60,
    started = true,
    monitored = true,
    declared = false,
  } = {},
) {
  const customer = await seed.customer();
  const provider = await seed.provider();
  const order = await seed.draftOrder(customer, provider);
  const id = order.orderId;
  const [plantA, plantB] = order.plantIds;
  if (monitored) {
    await flow.sql(
      'UPDATE service_orders SET package_snapshot = $2 WHERE id = $1',
      [id, JSON.stringify(MONITORED_PLAN)],
    );
  }
  if (declared) {
    await flow.sql(
      `UPDATE plants SET is_value_declared = true, declared_value = 3000000,
              declared_deposit = 300000 WHERE id = $1`,
      [plantA],
    );
  }
  await flow.sql(
    `UPDATE customer_profiles
        SET bank_name = 'Vietcombank', bank_account = '9876543210',
            bank_holder = 'NGUYEN VAN MINH', bank_bin = '970436' WHERE id = $1`,
    [customer.profileId],
  );
  await flow.sql(
    `UPDATE provider_profiles
        SET bank_name = 'Vietcombank', bank_account = '0123456789',
            bank_holder = 'VUON LAN', bank_bin = '970436' WHERE id = $1`,
    [provider.profileId],
  );
  await flow.post(`${id}/submit`, customer.auth).expect(200);
  await flow
    .post(`${id}/negotiation/respond`, provider.auth, { response: 'ACCEPT' })
    .expect(200);
  await flow.post(`${id}/agreement/sign`, customer.auth).expect(200);
  await flow.post(`${id}/agreement/sign`, provider.auth).expect(200);
  await seed
    .webhook(order.orderCode, declared ? '784000' : order.amountDue)
    .expect(200);
  const setPickup = (minutes: number) =>
    flow.sql(
      `UPDATE service_orders
          SET scheduled_pickup_at = now() + make_interval(mins => $2::int) WHERE id = $1`,
      [id, minutes],
    );
  await setPickup(pickupInMinutes);
  if (started) {
    await flow.post(`${id}/handover/start`, provider.auth).expect(201);
  }
  const row = async () =>
    (
      await flow.sql(
        `SELECT o.status, o.cancel_code, o.cancelled_by, o.pickup_fee_complaint_due_at,
                p.cancelled_order_count
           FROM service_orders o JOIN provider_profiles p ON p.id = o.provider_id
          WHERE o.id = $1`,
        [id],
      )
    )[0];
  return {
    customer,
    provider,
    order,
    id,
    plantA,
    plantB,
    setPickup,
    row,
    assess: (plantId: string, body: object) =>
      flow.post(`${id}/handover/plants/${plantId}/assess`, provider.auth, body),
    cancel: (reasonCode: string, photos?: object[]) =>
      flow.post(`${id}/handover/cancel`, provider.auth, {
        reason: 'Cây không đạt',
        reasonCode,
        ...(photos ? { photos } : {}),
      }),
  };
}
export type PaidOrder = Awaited<ReturnType<typeof paidOrder>>;
