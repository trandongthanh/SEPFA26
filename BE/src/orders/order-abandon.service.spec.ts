import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { CryptoService } from '../crypto/crypto.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { settleOrder } from '../payments/settle-order';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { expireAddon } from './addon-expiry';
import { refundPaidAddon } from './addon-refund';
import { buildSettlementPreview } from './early-return-view';
import { AddonProposal } from './entities/addon-proposal.entity';
import { HandoverCancelPhoto } from './entities/handover-cancel-photo.entity';
import type { Handover } from './entities/handover.entity';
import { ServiceOrder } from './entities/service-order.entity';
import { OrderAbandonService } from './order-abandon.service';
import { OrderStateService } from './order-state.service';

// Tiền đã có spec riêng (settle-order.spec.ts, early-return-view.spec.ts) — ở đây chỉ kiểm thứ tự + điều kiện.
jest.mock('../payments/settle-order', () => ({
  // Kết quả mặc định: lần chia không làm đơn thành "qua cửa".
  settleOrder: jest.fn(() => Promise.resolve({ becameFaultExit: null })),
  disburseHoldMs: jest.fn(() => 5 * 60 * 1000),
}));
jest.mock('./addon-refund', () => ({ refundPaidAddon: jest.fn() }));
jest.mock('./addon-expiry', () => ({ expireAddon: jest.fn() }));
jest.mock('./early-return-view', () => ({
  buildSettlementPreview: jest.fn(),
}));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Admin bấm 09:00 14/12 (giờ Việt Nam).
const NOW = new Date('2026-12-14T02:00:00.000Z');
const ADMIN_ID = 'admin-account';
const NOTE = 'Đã gọi khách 3 lần lúc 19:05, 19:15, 19:25 không nghe máy';

// Đơn IN_CARE, vườn đã báo khách vắng 2 lần (lần gần nhất cách đây 1 giờ) → đủ điều kiện bỏ cây.
const makeOrder = (patch: Partial<ServiceOrder> = {}) =>
  Object.assign(new ServiceOrder(), {
    id: 'order-1',
    orderCode: 'LC-TEST',
    customerId: 'customer-1',
    providerId: 'provider-1',
    status: 'IN_CARE',
    plantCount: 2,
    durationDaysSnapshot: 30,
    pickupAddress: '12 Nguyễn Huệ, Quận 1',
    careStartedAt: new Date('2026-12-01T01:00:00.000Z'),
    careDueAt: new Date('2026-12-31T01:00:00.000Z'),
    serviceEndAt: null,
    returnDueAt: new Date(NOW.getTime() - 30 * 60 * 1000),
    returnLateAt: null,
    customerAbsentCount: 2,
    absentReportedAt: new Date(NOW.getTime() - HOUR),
    redeliveryAt: new Date(NOW.getTime() - HOUR),
    abandonReviewAt: new Date(NOW.getTime() - HOUR),
    abandonedAt: null,
    abandonedByAccountId: null,
    abandonNote: null,
    plantHoldUntil: null,
    plantsCollectedAt: null,
    ...patch,
  });

const makeAddon = (id: string, status: AddonProposal['status']) =>
  Object.assign(new AddonProposal(), {
    id,
    status,
    addonCode: `ADDON-${id}`,
    serviceOrderId: 'order-1',
  });

function setup(options: {
  order?: ServiceOrder | null;
  addons?: AddonProposal[];
}) {
  const order = options.order === undefined ? makeOrder() : options.order;
  const manager = {
    findOne: jest.fn(() => Promise.resolve(order)),
    find: jest.fn((entity: unknown) =>
      Promise.resolve(
        entity === AddonProposal
          ? (options.addons ?? [])
          : entity === HandoverCancelPhoto
            ? []
            : [],
      ),
    ),
    save: jest.fn(<T>(value: T) => Promise.resolve(value)),
  };
  const builder = {
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn(),
  };
  const orderRepo = {
    findOne: jest.fn(),
    createQueryBuilder: jest.fn(() => builder),
  };
  const handoverRepo = { find: jest.fn() };
  const providerRepo = { findOne: jest.fn() };
  const dataSource = {
    manager,
    transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
      work(manager),
    ),
  };
  const crypto = { decrypt: jest.fn((value: string) => `plain:${value}`) };
  const notifications = { notifyOrderPartiesSafe: jest.fn() };
  const service = new OrderAbandonService(
    orderRepo as unknown as Repository<ServiceOrder>,
    handoverRepo as unknown as Repository<Handover>,
    providerRepo as unknown as Repository<ProviderProfile>,
    dataSource as unknown as DataSource,
    new OrderStateService(),
    { get: jest.fn() } as unknown as ConfigService,
    crypto as unknown as CryptoService,
    notifications as unknown as NotificationsService,
  );
  return {
    service,
    order,
    manager,
    builder,
    orderRepo,
    handoverRepo,
    providerRepo,
    dataSource,
    crypto,
    notifications,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(NOW);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('OrderAbandonService.abandon', () => {
  it('vắng 2 lần → COMPLETED, ghi đủ cột bỏ cây, giữ cây 14 ngày, chia tiền, báo hai bên', async () => {
    const { service, order, manager, notifications } = setup({});

    const result = await service.abandon(ADMIN_ID, 'order-1', { note: NOTE });

    const holdUntil = new Date(NOW.getTime() + 14 * DAY);
    expect(result).toEqual({
      orderId: 'order-1',
      status: 'COMPLETED',
      abandonedAt: NOW,
      plantHoldUntil: holdUntil,
    });
    expect(order).toMatchObject({
      status: 'COMPLETED',
      abandonedAt: NOW,
      abandonedByAccountId: ADMIN_ID,
      abandonNote: NOTE,
      plantHoldUntil: holdUntil,
      returnDueAt: null,
    });
    // Khoá dòng đơn trước khi kiểm điều kiện.
    expect(manager.findOne).toHaveBeenCalledWith(ServiceOrder, {
      where: { id: 'order-1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(settleOrder).toHaveBeenCalledTimes(1);
    // Không truyền refund: phần hoàn của đơn lấy sớm do settleOrder tự cộng.
    expect(settleOrder).toHaveBeenCalledWith(
      manager,
      order,
      NOW,
      5 * 60 * 1000,
    );
    expect(notifications.notifyOrderPartiesSafe).toHaveBeenCalledTimes(1);
    const [target, payloads] = notifications.notifyOrderPartiesSafe.mock
      .calls[0] as [
      { customerId: string; providerId: string },
      Record<'customer' | 'provider', Record<string, unknown>>,
    ];
    expect(target).toEqual({
      customerId: 'customer-1',
      providerId: 'provider-1',
    });
    for (const payload of [payloads.customer, payloads.provider]) {
      expect(payload).toMatchObject({
        type: 'SYSTEM_ANNOUNCEMENT',
        refEntity: 'ORDER',
        refId: 'order-1',
        metadata: {
          event: 'ORDER_ABANDONED',
          orderId: 'order-1',
          orderCode: 'LC-TEST',
          plantHoldUntil: holdUntil.toISOString(),
        },
      });
    }
  });

  it('vắng 1 lần, chưa chọn giờ, quá 48 giờ + 1 mili-giây → cho bấm', async () => {
    const { service } = setup({
      order: makeOrder({
        customerAbsentCount: 1,
        redeliveryAt: null,
        absentReportedAt: new Date(NOW.getTime() - 48 * HOUR - 1),
      }),
    });
    await expect(
      service.abandon(ADMIN_ID, 'order-1', { note: NOTE }),
    ).resolves.toMatchObject({ status: 'COMPLETED' });
  });

  it.each([
    [
      'vắng 1 lần, đúng mốc 48 giờ (khách còn được chọn giờ)',
      {
        customerAbsentCount: 1,
        redeliveryAt: null,
        absentReportedAt: new Date(NOW.getTime() - 48 * HOUR),
      },
    ],
    [
      'vắng 1 lần nhưng khách đã chọn giờ giao lại',
      {
        customerAbsentCount: 1,
        redeliveryAt: new Date(NOW.getTime() + 5 * HOUR),
        absentReportedAt: new Date(NOW.getTime() - 72 * HOUR),
      },
    ],
    [
      'chưa có lần vắng nào',
      { customerAbsentCount: 0, absentReportedAt: null },
    ],
    ['đã chốt bỏ cây rồi (dữ liệu lệch)', { abandonedAt: NOW }],
  ] as const)(
    '%s → 409 ABANDON_NOT_ALLOWED, không đổi gì',
    async (_n, patch) => {
      const { service, order, manager, notifications } = setup({
        order: makeOrder(patch),
      });
      await expect(
        service.abandon(ADMIN_ID, 'order-1', { note: NOTE }),
      ).rejects.toThrow(new ConflictException('ABANDON_NOT_ALLOWED'));
      expect(order?.status).toBe('IN_CARE');
      expect(manager.save).not.toHaveBeenCalled();
      expect(settleOrder).not.toHaveBeenCalled();
      expect(notifications.notifyOrderPartiesSafe).not.toHaveBeenCalled();
    },
  );

  it.each(['RETURN_IN_PROGRESS', 'COMPLETED', 'DISPUTED'] as const)(
    'đơn đang %s → 409 INVALID_STATE_TRANSITION',
    async (status) => {
      const { service } = setup({ order: makeOrder({ status }) });
      await expect(
        service.abandon(ADMIN_ID, 'order-1', { note: NOTE }),
      ).rejects.toThrow(new ConflictException('INVALID_STATE_TRANSITION'));
      expect(settleOrder).not.toHaveBeenCalled();
    },
  );

  it('sai id → 404 ORDER_NOT_FOUND', async () => {
    const { service } = setup({ order: null });
    await expect(
      service.abandon(ADMIN_ID, 'order-x', { note: NOTE }),
    ).rejects.toThrow(new NotFoundException('ORDER_NOT_FOUND'));
  });

  it('add-on còn dở: chờ trả lời / chờ tiền → hết hạn ORDER_RETURNING; đã trả chưa làm → hoàn (người hoàn = Admin) TRƯỚC khi chia tiền', async () => {
    const pending = makeAddon('a1', 'PENDING');
    const accepted = makeAddon('a2', 'ACCEPTED');
    const paid = makeAddon('a3', 'PAID');
    const { service, order, manager } = setup({
      addons: [pending, accepted, paid],
    });

    await service.abandon(ADMIN_ID, 'order-1', { note: NOTE });

    // Khoá các đề xuất còn mở (sau khi đã khoá đơn).
    const [entity, findOptions] = manager.find.mock.calls[0] as unknown as [
      unknown,
      { where: { serviceOrderId: string }; order: unknown; lock: unknown },
    ];
    expect(entity).toBe(AddonProposal);
    expect(findOptions.where.serviceOrderId).toBe('order-1');
    expect(findOptions.lock).toEqual({ mode: 'pessimistic_write' });
    // Khoá theo id tăng dần — thứ tự cố định, không khoá chéo với transaction khác.
    expect(findOptions.order).toEqual({ id: 'ASC' });

    expect(expireAddon).toHaveBeenCalledTimes(2);
    expect(expireAddon).toHaveBeenCalledWith(
      manager,
      pending,
      'ORDER_RETURNING',
      NOW,
    );
    expect(expireAddon).toHaveBeenCalledWith(
      manager,
      accepted,
      'ORDER_RETURNING',
      NOW,
    );
    expect(refundPaidAddon).toHaveBeenCalledTimes(1);
    expect(refundPaidAddon).toHaveBeenCalledWith(
      manager,
      order,
      paid,
      NOW,
      expect.objectContaining({
        byAccountId: ADMIN_ID,
        reason: 'Admin chốt khách bỏ cây',
      }),
    );
    // Hoàn add-on xong mới chia tiền: settleOrder chỉ đọc dòng hoá đơn còn PAID.
    expect(
      (refundPaidAddon as jest.Mock).mock.invocationCallOrder[0],
    ).toBeLessThan((settleOrder as jest.Mock).mock.invocationCallOrder[0]);
  });

  it('chia tiền lỗi → ném ra để transaction huỷ, không gửi thông báo', async () => {
    const { service, notifications } = setup({});
    (settleOrder as jest.Mock).mockRejectedValueOnce(
      new Error('ESCROW_BALANCE_INSUFFICIENT'),
    );
    await expect(
      service.abandon(ADMIN_ID, 'order-1', { note: NOTE }),
    ).rejects.toThrow('ESCROW_BALANCE_INSUFFICIENT');
    expect(notifications.notifyOrderPartiesSafe).not.toHaveBeenCalled();
  });
});

describe('OrderAbandonService.markPlantsCollected', () => {
  const abandoned = () =>
    makeOrder({
      status: 'COMPLETED',
      abandonedAt: new Date(NOW.getTime() - DAY),
      plantHoldUntil: new Date(NOW.getTime() + 13 * DAY),
    });

  it('vườn của đơn bấm → ghi plantsCollectedAt = bây giờ', async () => {
    const { service, order, providerRepo, manager } = setup({
      order: abandoned(),
    });
    providerRepo.findOne.mockResolvedValue({ id: 'provider-1' });

    await expect(
      service.markPlantsCollected('provider-account', 'order-1'),
    ).resolves.toEqual({ orderId: 'order-1', plantsCollectedAt: NOW });
    expect(order?.plantsCollectedAt).toEqual(NOW);
    expect(manager.save).toHaveBeenCalledWith(order);
  });

  it('quá hạn giữ cây vẫn bấm được', async () => {
    const { service, providerRepo } = setup({
      order: makeOrder({
        status: 'COMPLETED',
        abandonedAt: new Date(NOW.getTime() - 20 * DAY),
        plantHoldUntil: new Date(NOW.getTime() - 6 * DAY),
      }),
    });
    providerRepo.findOne.mockResolvedValue({ id: 'provider-1' });
    await expect(
      service.markPlantsCollected('provider-account', 'order-1'),
    ).resolves.toMatchObject({ plantsCollectedAt: NOW });
  });

  it('không có hồ sơ vườn / đơn của vườn khác / sai id → 404 ORDER_NOT_FOUND', async () => {
    const noProfile = setup({ order: abandoned() });
    noProfile.providerRepo.findOne.mockResolvedValue(null);
    await expect(
      noProfile.service.markPlantsCollected('x', 'order-1'),
    ).rejects.toThrow(new NotFoundException('ORDER_NOT_FOUND'));

    const other = setup({ order: abandoned() });
    other.providerRepo.findOne.mockResolvedValue({ id: 'provider-2' });
    await expect(
      other.service.markPlantsCollected('x', 'order-1'),
    ).rejects.toThrow(new NotFoundException('ORDER_NOT_FOUND'));
    expect(other.manager.save).not.toHaveBeenCalled();

    const missing = setup({ order: null });
    missing.providerRepo.findOne.mockResolvedValue({ id: 'provider-1' });
    await expect(
      missing.service.markPlantsCollected('x', 'order-x'),
    ).rejects.toThrow(new NotFoundException('ORDER_NOT_FOUND'));
  });

  it('đơn chưa bị chốt bỏ cây → 409 NOT_ABANDONED; đã ghi rồi → 409 ALREADY_COLLECTED', async () => {
    const normal = setup({ order: makeOrder({ status: 'COMPLETED' }) });
    normal.providerRepo.findOne.mockResolvedValue({ id: 'provider-1' });
    await expect(
      normal.service.markPlantsCollected('x', 'order-1'),
    ).rejects.toThrow(new ConflictException('NOT_ABANDONED'));

    const collected = setup({
      order: makeOrder({
        status: 'COMPLETED',
        abandonedAt: new Date(NOW.getTime() - DAY),
        plantsCollectedAt: new Date(NOW.getTime() - HOUR),
      }),
    });
    collected.providerRepo.findOne.mockResolvedValue({ id: 'provider-1' });
    await expect(
      collected.service.markPlantsCollected('x', 'order-1'),
    ).rejects.toThrow(new ConflictException('ALREADY_COLLECTED'));
    expect(collected.manager.save).not.toHaveBeenCalled();
  });
});

describe('OrderAbandonService.listReviews', () => {
  it('lọc đơn chờ xét, phân trang, mỗi dòng đúng tên field contract', async () => {
    const { service, builder } = setup({});
    const waiting = makeOrder({
      serviceEndAt: new Date('2026-12-10T07:00:00.000Z'),
      customer: {
        account: { fullName: 'Nguyễn Văn A', phone: 'enc', passwordHash: 'x' },
      } as ServiceOrder['customer'],
      provider: { displayName: 'Vườn Lan Xanh' } as ServiceOrder['provider'],
    });
    const notYet = makeOrder({
      id: 'order-2',
      customerAbsentCount: 1,
      redeliveryAt: new Date(NOW.getTime() + 5 * HOUR),
    });
    builder.getManyAndCount.mockResolvedValue([[waiting, notYet], 12]);

    const result = await service.listReviews({ page: 2, limit: 5 });

    expect(builder.where).toHaveBeenCalledWith('o.abandonReviewAt IS NOT NULL');
    expect(builder.andWhere).toHaveBeenCalledWith('o.abandonedAt IS NULL');
    expect(builder.andWhere).toHaveBeenCalledWith('o.status = :status', {
      status: 'IN_CARE',
    });
    expect(builder.skip).toHaveBeenCalledWith(5);
    expect(builder.take).toHaveBeenCalledWith(5);
    expect(result).toMatchObject({ total: 12, page: 2, limit: 5 });
    expect(result.data[0]).toEqual({
      orderId: 'order-1',
      orderCode: 'LC-TEST',
      isEarlyReturn: true,
      customer: { fullName: 'Nguyễn Văn A', phone: 'plain:enc' },
      provider: { displayName: 'Vườn Lan Xanh' },
      absentCount: 2,
      absentReportedAt: waiting.absentReportedAt,
      redeliveryAt: waiting.redeliveryAt,
      abandonReviewAt: waiting.abandonReviewAt,
      canAbandon: true,
    });
    expect(result.data[1]).toMatchObject({
      orderId: 'order-2',
      isEarlyReturn: false,
      canAbandon: false,
    });
    expect(JSON.stringify(result)).not.toContain('passwordHash');
  });
});

describe('OrderAbandonService.getReview', () => {
  it('sai id → 404 ORDER_NOT_FOUND', async () => {
    const { service, orderRepo } = setup({});
    orderRepo.findOne.mockResolvedValue(null);
    await expect(service.getReview('order-x')).rejects.toThrow(
      new NotFoundException('ORDER_NOT_FOUND'),
    );
  });

  it('trả đơn + hai bên (không lộ hồ sơ) + các lần vắng kèm ảnh + tiền dự kiến + canAbandon', async () => {
    const { service, orderRepo, handoverRepo, manager } = setup({});
    const order = makeOrder({
      customer: {
        account: {
          fullName: 'Nguyễn Văn A',
          phone: 'enc-c',
          passwordHash: 'x',
        },
        bankAccount: '123456',
      } as ServiceOrder['customer'],
      provider: {
        displayName: 'Vườn Lan Xanh',
        account: { phone: 'enc-p', passwordHash: 'y' },
      } as ServiceOrder['provider'],
    });
    orderRepo.findOne.mockResolvedValue(order);
    const first = new Date(NOW.getTime() - 30 * HOUR);
    const second = new Date(NOW.getTime() - HOUR);
    handoverRepo.find.mockResolvedValue([
      { id: 'h1', updatedAt: first, note: 'Gọi 3 cuộc không nghe' },
      { id: 'h2', updatedAt: second, note: 'Nhà khoá cửa' },
    ]);
    manager.find.mockResolvedValue([
      {
        handoverId: 'h1',
        photoUrl: 'https://img/1.jpg',
        gpsLat: '10.776900',
        gpsLng: '106.700900',
        distanceM: 42,
      },
      {
        handoverId: 'h2',
        photoUrl: 'https://img/2.jpg',
        gpsLat: null,
        gpsLng: null,
        distanceM: null,
      },
    ] as never);
    const preview = {
      customerReceives: '0',
      providerReceives: '412000',
      platformFee: '72000',
      declaredDepositReturned: '300000',
      securityDepositReturned: '3400000',
    };
    (buildSettlementPreview as jest.Mock).mockResolvedValue(preview);

    const result = await service.getReview('order-1');

    expect(handoverRepo.find).toHaveBeenCalledWith({
      where: {
        serviceOrderId: 'order-1',
        handoverType: 'OUT',
        status: 'CANCELLED',
        cancelReasonCode: 'CUSTOMER_ABSENT',
      },
      order: { updatedAt: 'ASC' },
    });
    expect(result.order).toMatchObject({
      id: 'order-1',
      orderCode: 'LC-TEST',
      status: 'IN_CARE',
      isEarlyReturn: false,
      serviceEndAt: null,
    });
    expect(result.customer).toEqual({
      id: 'customer-1',
      fullName: 'Nguyễn Văn A',
      phone: 'plain:enc-c',
    });
    expect(result.provider).toEqual({
      id: 'provider-1',
      displayName: 'Vườn Lan Xanh',
      phone: 'plain:enc-p',
    });
    expect(result.absences).toEqual([
      {
        handoverId: 'h1',
        reportedAt: first,
        note: 'Gọi 3 cuộc không nghe',
        photos: [
          {
            photoUrl: 'https://img/1.jpg',
            gpsLat: '10.776900',
            gpsLng: '106.700900',
            distanceM: 42,
          },
        ],
      },
      {
        handoverId: 'h2',
        reportedAt: second,
        note: 'Nhà khoá cửa',
        photos: [
          {
            photoUrl: 'https://img/2.jpg',
            gpsLat: null,
            gpsLng: null,
            distanceM: null,
          },
        ],
      },
    ]);
    expect(result.redeliveryAt).toEqual(order.redeliveryAt);
    expect(result.returnSchedule).toMatchObject({
      absentCount: 2,
      awaitingAdmin: true,
    });
    expect(result.settlementPreview).toEqual(preview);
    expect(result.canAbandon).toBe(true);
    const json = JSON.stringify(result);
    expect(json).not.toContain('passwordHash');
    expect(json).not.toContain('123456');
  });

  it('reportedAt = created_at của ảnh vắng SỚM NHẤT của phiên (mốc bất biến), không phải updated_at; phiên không ảnh → updated_at; xếp theo mốc này', async () => {
    const { service, orderRepo, handoverRepo, manager } = setup({});
    orderRepo.findOne.mockResolvedValue(makeOrder());
    const firstShot = new Date(NOW.getTime() - 30 * HOUR);
    const secondShot = new Date(firstShot.getTime() + 60_000);
    const laterAbsence = new Date(NOW.getTime() - 2 * HOUR);
    const noPhotoAbsence = new Date(NOW.getTime() - 40 * HOUR);
    // Phiên h1 bị ghi lại SAU khi huỷ (updated_at nhảy tới NOW) nên DB trả nó sau h2 — mốc báo vắng không được đổi theo.
    handoverRepo.find.mockResolvedValue([
      { id: 'h2', updatedAt: laterAbsence, note: 'Lần 2' },
      { id: 'h3', updatedAt: noPhotoAbsence, note: 'Dữ liệu cũ không ảnh' },
      { id: 'h1', updatedAt: NOW, note: 'Lần 1' },
    ]);
    // Truy vấn ảnh đã xếp created_at tăng dần.
    manager.find.mockResolvedValue([
      {
        handoverId: 'h1',
        photoUrl: 'https://img/1a.jpg',
        createdAt: firstShot,
      },
      {
        handoverId: 'h1',
        photoUrl: 'https://img/1b.jpg',
        createdAt: secondShot,
      },
      {
        handoverId: 'h2',
        photoUrl: 'https://img/2.jpg',
        createdAt: laterAbsence,
      },
    ] as never);
    (buildSettlementPreview as jest.Mock).mockResolvedValue(null);

    const result = await service.getReview('order-1');

    const [, photoOptions] = manager.find.mock.calls[0] as unknown as [
      unknown,
      { order: unknown },
    ];
    expect(photoOptions.order).toEqual({ createdAt: 'ASC' });
    expect(
      result.absences.map((absence) => [
        absence.handoverId,
        absence.reportedAt,
        absence.photos.length,
      ]),
    ).toEqual([
      ['h3', noPhotoAbsence, 0],
      ['h1', firstShot, 2],
      ['h2', laterAbsence, 1],
    ]);
  });

  it('đơn đã chốt bỏ cây (COMPLETED) vẫn xem được, canAbandon = false', async () => {
    const { service, orderRepo, handoverRepo } = setup({});
    orderRepo.findOne.mockResolvedValue(
      makeOrder({ status: 'COMPLETED', abandonedAt: NOW }),
    );
    handoverRepo.find.mockResolvedValue([]);
    (buildSettlementPreview as jest.Mock).mockResolvedValue(null);

    const result = await service.getReview('order-1');

    expect(result.canAbandon).toBe(false);
    expect(result.absences).toEqual([]);
    expect(result.settlementPreview).toBeNull();
  });
});
