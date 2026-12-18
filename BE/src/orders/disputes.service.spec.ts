import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { settleOrder } from '../payments/settle-order';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { DisputesService } from './disputes.service';
import { DisputeOffer } from './entities/dispute-offer.entity';
import { DisputePlant } from './entities/dispute-plant.entity';
import { Dispute } from './entities/dispute.entity';
import { Plant } from './entities/plant.entity';
import { ServiceOrder } from './entities/service-order.entity';
import { OrderStateService } from './order-state.service';

// Công thức tiền đã có spec riêng (dispute-rules.spec.ts, settle-order.spec.ts) — ở đây chỉ kiểm service
// NỐI đúng số vào đúng chỗ cho đơn khách lấy cây về sớm. Nguồn hoá đơn (`loadSettlementSource`) chạy thật.
jest.mock('../payments/settle-order', () => {
  const actual = jest.requireActual<typeof import('../payments/settle-order')>(
    '../payments/settle-order',
  );
  return {
    ...actual,
    settleOrder: jest.fn(),
    disburseHoldMs: jest.fn(() => 0),
  };
});
// Sổ bảo đảm 3.400.000; sổ khai giá trống.
jest.mock('../payments/escrow-balance', () => ({
  escrowBalance: jest.fn((_manager: unknown, _orderId: string, book: string) =>
    Promise.resolve(book === 'SECURITY' ? 3_400_000n : 0n),
  ),
}));

// Đơn mẫu 2 cây × 200.000, gói 30 ngày, bắt đầu chăm 08:00 01/12; khách bấm lấy sớm 14:00 10/12 (ngày 10/30):
// đã dùng 133.333, chưa dùng 266.667.
const CARE_STARTED_AT = new Date('2026-12-01T01:00:00.000Z');
const SERVICE_END_AT = new Date('2026-12-10T07:00:00.000Z');

const makeOrder = (patch: Partial<ServiceOrder> = {}) =>
  Object.assign(new ServiceOrder(), {
    id: 'order-1',
    orderCode: 'LC-TEST',
    customerId: 'customer-1',
    providerId: 'provider-1',
    status: 'DISPUTED',
    basePriceSnapshot: '200000',
    provisionalTotal: '400000',
    finalTotal: '400000',
    pickupFeeSnapshot: '60000',
    durationDaysSnapshot: 30,
    careStartedAt: CARE_STARTED_AT,
    careDueAt: new Date('2026-12-31T01:00:00.000Z'),
    serviceEndAt: SERVICE_END_AT,
    ...patch,
  });

const makeDispute = (patch: Partial<Dispute> = {}) =>
  Object.assign(new Dispute(), {
    id: 'dispute-1',
    serviceOrderId: 'order-1',
    status: 'ADMIN_REVIEW',
    outcome: null,
    negotiationDueAt: new Date('2026-12-14T07:00:00.000Z'),
    escalatedAt: new Date('2026-12-14T07:05:00.000Z'),
    adminDueAt: new Date('2026-12-19T07:05:00.000Z'),
    refundAmount: null,
    compensationAmount: null,
    declaredForfeitAmount: null,
    resolvedByAccountId: null,
    resolutionNote: null,
    ...patch,
  });

const PLANTS = [
  { id: 'plant-a', handoverDecision: 'ACCEPT', protectionCap: '3000000' },
  { id: 'plant-b', handoverDecision: 'ACCEPT', protectionCap: '400000' },
];

function setup(options: {
  order: ServiceOrder;
  dispute: Dispute;
  disputePlantIds: string[];
  offers?: Array<Partial<DisputeOffer>>;
  componentStatus?: PaymentComponent['status'];
  // Đề nghị manager.findOne(DisputeOffer) trả về (acceptOffer). Không truyền = null như cũ.
  offerToAccept?: Partial<DisputeOffer>;
}) {
  const { order, dispute } = options;
  const disputePlants = options.disputePlantIds.map((plantId) =>
    Object.assign(new DisputePlant(), {
      disputeId: dispute.id,
      plantId,
      verdict: null,
    }),
  );
  const packageRow = {
    componentType: 'PACKAGE_PRICE',
    amount: '400000',
    customerFee: '24000',
    status: options.componentStatus ?? 'PAID',
  };
  const manager = {
    find: jest.fn(
      (entity: unknown, findOptions: { where?: { componentType?: string } }) =>
        Promise.resolve(
          entity === DisputePlant
            ? disputePlants
            : entity === Plant
              ? PLANTS
              : entity === DisputeOffer
                ? (options.offers ?? [])
                : entity === PaymentComponent &&
                    !findOptions.where?.componentType
                  ? [packageRow]
                  : [],
        ),
    ),
    findOne: jest.fn((entity: unknown) =>
      Promise.resolve(
        entity === ServiceOrder
          ? order
          : entity === Dispute
            ? dispute
            : entity === DisputeOffer
              ? (options.offerToAccept ?? null)
              : null,
      ),
    ),
    save: jest.fn(<T>(value: T) => Promise.resolve(value)),
    update: jest.fn(() => Promise.resolve({ affected: 1 })),
    increment: jest.fn(),
  };
  const emptyRepo = { find: jest.fn(() => Promise.resolve([])) };
  const dataSource = {
    manager,
    getRepository: jest.fn(() => emptyRepo),
    transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
      work(manager),
    ),
  };
  const service = new DisputesService(
    {
      findOne: jest.fn(() => Promise.resolve(dispute)),
    } as unknown as Repository<Dispute>,
    {
      findOneOrFail: jest.fn(() => Promise.resolve(order)),
      findOne: jest.fn(() => Promise.resolve(order)),
    } as unknown as Repository<ServiceOrder>,
    {
      find: jest.fn(() => Promise.resolve(PLANTS)),
    } as unknown as Repository<Plant>,
    {
      findOne: jest.fn(() => Promise.resolve({ id: 'customer-1' })),
    } as unknown as Repository<CustomerProfile>,
    {} as unknown as Repository<ProviderProfile>,
    dataSource as unknown as DataSource,
    new OrderStateService(),
    { get: jest.fn() } as unknown as ConfigService,
  );
  return { service, manager, dispute };
}

describe('DisputesService — đơn khách lấy cây về sớm', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('getForAdmin', () => {
    it('đơn lấy sớm: có khối order.earlyReturn (mỗi cây lỗi hoàn 66.666, không phải giá gói 200.000) và customerReceives của đề nghị khớp bút toán thật', async () => {
      const { service } = setup({
        order: makeOrder(),
        dispute: makeDispute(),
        disputePlantIds: ['plant-a'],
        offers: [
          {
            id: 'offer-1',
            proposedBy: 'PROVIDER',
            refundAmount: '100008',
            compensationAmount: '1000000',
            status: 'SUPERSEDED',
          },
        ],
      });

      const result = await service.getForAdmin('dispute-1');

      expect(result.order).toMatchObject({
        basePrice: '200000',
        finalTotal: '400000',
        earlyReturn: {
          serviceEndAt: SERVICE_END_AT,
          usedDays: 10,
          durationDays: 30,
          usedAmount: '133333',
          refundPerPlant: '66666',
        },
      });
      expect(result.caps).toEqual({
        refundCap: '133333',
        compensationCap: '3000000',
      });
      // Bút toán thật: 266.667 + 100.008 = 366.675, 6% làm tròn MỘT lần = 22.001 → 388.676; khoản lấy sớm
      // 282.667 → đề nghị này đem thêm 106.009 (không phải 100.008 + 6.000 = 106.008), cộng đền 1.000.000.
      expect(result.offers[0].customerReceives).toBe('1106009');
      expect(result.customerReceives).toBeNull();
    });

    it('đơn lấy sớm đã phân xử (đơn COMPLETED, dòng hoá đơn RELEASED) → customerReceives vẫn đọc được và khớp bút toán', async () => {
      const { service, manager } = setup({
        order: makeOrder({ status: 'COMPLETED' }),
        dispute: makeDispute({
          status: 'RESOLVED',
          outcome: 'AGREED',
          refundAmount: '100008',
          compensationAmount: '0',
          declaredForfeitAmount: '0',
        }),
        disputePlantIds: ['plant-a'],
        componentStatus: 'RELEASED',
      });

      const result = await service.getForAdmin('dispute-1');

      expect(result.customerReceives).toBe('106009');
      expect(result.caps).toBeNull();
      // Nguồn hoá đơn đọc cả PAID lẫn RELEASED (đơn đã chia tiền).
      const sourceCall = manager.find.mock.calls.find(
        ([entity]) => entity === PaymentComponent,
      ) as unknown as [
        unknown,
        { where: { status: { value: string[] } | string } },
      ];
      expect(sourceCall[1].where.status).toMatchObject({
        value: ['PAID', 'RELEASED'],
      });
    });

    it('đơn thường: order.earlyReturn = null, customerReceives vẫn là R + 6% + C', async () => {
      const { service } = setup({
        order: makeOrder({ serviceEndAt: null }),
        dispute: makeDispute(),
        disputePlantIds: ['plant-a'],
        offers: [
          {
            id: 'offer-1',
            proposedBy: 'PROVIDER',
            refundAmount: '100008',
            compensationAmount: '1000000',
            status: 'SUPERSEDED',
          },
        ],
      });

      const result = await service.getForAdmin('dispute-1');

      expect(result.order.earlyReturn).toBeNull();
      expect(result.order.basePrice).toBe('200000');
      expect(result.caps).toEqual({
        refundCap: '400000',
        compensationCap: '3000000',
      });
      expect(result.offers[0].customerReceives).toBe('1106008');
    });
  });

  describe('resolve', () => {
    const resolveWith = async (
      order: ServiceOrder,
      disputePlantIds: string[],
      verdicts: Array<
        [string, 'NOT_AT_FAULT' | 'SERVICE_FAULT' | 'VALUE_LOST']
      >,
    ) => {
      const { service } = setup({
        order,
        dispute: makeDispute(),
        disputePlantIds,
      });
      const result = await service.resolve('admin-1', 'dispute-1', {
        plants: verdicts.map(([plantId, verdict]) => ({ plantId, verdict })),
        note: 'Kết luận của admin',
      });
      const [, , , , opts] = (settleOrder as jest.Mock).mock.calls[0] as [
        unknown,
        unknown,
        unknown,
        unknown,
        { refund: bigint; compensation: bigint },
      ];
      return { result, opts };
    };

    it('đơn lấy sớm, MỌI cây đang chăm đều mất giá trị → hoàn trọn phần đã dùng 133.333 (không phải 133.332), đền 3.400.000', async () => {
      const { result, opts } = await resolveWith(
        makeOrder(),
        ['plant-a', 'plant-b'],
        [
          ['plant-a', 'VALUE_LOST'],
          ['plant-b', 'VALUE_LOST'],
        ],
      );

      expect(opts.refund).toBe(133_333n);
      expect(opts.compensation).toBe(3_400_000n);
      expect(result).toMatchObject({
        status: 'RESOLVED',
        outcome: 'ADJUDICATED',
        refundAmount: '133333',
        compensationAmount: '3400000',
      });
    });

    it('đơn lấy sớm, chỉ cây A (1/2 cây đang chăm) mất giá trị → vẫn 66.666 như nghiệp vụ đã chốt', async () => {
      const { opts } = await resolveWith(
        makeOrder(),
        ['plant-a'],
        [['plant-a', 'VALUE_LOST']],
      );

      expect(opts.refund).toBe(66_666n);
      expect(opts.compensation).toBe(3_000_000n);
    });

    it('đơn lấy sớm, khiếu nại cả hai nhưng chỉ cây A lỗi → 66.666 (cây B không lỗi không kéo theo phần lẻ)', async () => {
      const { opts } = await resolveWith(
        makeOrder(),
        ['plant-a', 'plant-b'],
        [
          ['plant-a', 'SERVICE_FAULT'],
          ['plant-b', 'NOT_AT_FAULT'],
        ],
      );

      expect(opts.refund).toBe(66_666n);
      expect(opts.compensation).toBe(0n);
    });

    it('đơn thường, cả hai cây mất giá trị → 2 × giá gói = 400.000 như cũ', async () => {
      const { opts } = await resolveWith(
        makeOrder({ serviceEndAt: null }),
        ['plant-a', 'plant-b'],
        [
          ['plant-a', 'VALUE_LOST'],
          ['plant-b', 'VALUE_LOST'],
        ],
      );

      expect(opts.refund).toBe(400_000n);
      expect(opts.compensation).toBe(3_400_000n);
    });
  });

  describe('acceptOffer — kiểm lại trần trước khi đóng', () => {
    const acceptWith = (refundAmount: string) => {
      const { service } = setup({
        order: makeOrder(),
        dispute: makeDispute({
          status: 'NEGOTIATING',
          negotiationDueAt: new Date('2099-01-01T00:00:00.000Z'),
        }),
        disputePlantIds: ['plant-a'],
        offerToAccept: {
          id: 'offer-1',
          disputeId: 'dispute-1',
          proposedBy: 'PROVIDER',
          refundAmount,
          compensationAmount: '0',
          status: 'PENDING',
        },
      });
      return service.acceptOffer('account-1', 'CUSTOMER', 'order-1', 'offer-1');
    };

    it('đơn lấy sớm ngày 10/30 (trần 133.333): đề nghị 133.334 → 400 OFFER_EXCEEDS_CAP, không chia tiền', async () => {
      await expect(acceptWith('133334')).rejects.toMatchObject({
        status: 400,
        message: 'OFFER_EXCEEDS_CAP',
      });
      expect(settleOrder).not.toHaveBeenCalled();
    });
  });
});
