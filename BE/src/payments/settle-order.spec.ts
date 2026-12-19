import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { type EntityManager, FindOperator } from 'typeorm';
import { CareReportFeedback } from '../care-reports/entities/care-report-feedback.entity';
import { CareReportFeedbackPlant } from '../care-reports/entities/care-report-feedback-plant.entity';
import { Dispute } from '../orders/entities/dispute.entity';
import { Plant } from '../orders/entities/plant.entity';
import type { ServiceOrder } from '../orders/entities/service-order.entity';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { Disbursement } from './entities/disbursement.entity';
import { EscrowLedger } from './entities/escrow-ledger.entity';
import { PaymentComponent } from './entities/payment-component.entity';
import { assertProviderScreenAddsUp } from '../orders/labor-grid.invariants.testkit';
import {
  loadCustomerSettlement,
  loadProviderSettlement,
} from './customer-settlement';
import {
  DEFAULT_DISBURSE_HOLD_MINUTES,
  disburseHoldMs,
  settleOrder,
} from './settle-order';

const config = (value: unknown) =>
  ({ get: jest.fn(() => value) }) as unknown as ConfigService;

describe('disburseHoldMs', () => {
  it('không đặt env → mặc định 4320 phút (3 ngày)', () => {
    expect(DEFAULT_DISBURSE_HOLD_MINUTES).toBe(4320);
    expect(disburseHoldMs(config(undefined))).toBe(3 * 24 * 60 * 60 * 1000);
  });

  it('env = 0 (máy demo) → chi ngay, không rơi về mặc định', () => {
    expect(disburseHoldMs(config(0))).toBe(0);
  });

  it('env = 5 phút → 300.000 ms', () => {
    expect(disburseHoldMs(config(5))).toBe(300_000);
  });
});

// ---- settleOrder trên sổ giả trong bộ nhớ: kiểm từng bút toán + ba sổ về 0 ----

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) =>
    expected instanceof FindOperator
      ? (expected.value as unknown[]).includes(row[key])
      : row[key] === expected,
  );
}

/**
 * EntityManager giả đủ cho settleOrder: hoá đơn, sổ ký quỹ, lệnh chi nằm trong mảng; số dư sổ = tổng bút toán
 * (đúng cách escrowBalance tính). Không có hồ sơ khách / vườn → lệnh chi để trống tài khoản nhận.
 */
function fakeManager(seed: {
  components: Row[];
  ledger: Row[];
  plants?: Row[];
  feedbacks?: Row[];
  feedbackPlants?: Row[];
}) {
  const components = seed.components.map((row, index) => ({
    id: `component-${index}`,
    providerFee: '0',
    addonId: null,
    ...row,
  })) as Row[];
  const ledger = [...seed.ledger];
  const disbursements: Row[] = [];
  // Tranh chấp đã xong (màn tiền vườn trừ refund_amount của các dòng RESOLVED).
  const disputes: Row[] = [];
  const plants = seed.plants ?? [];
  const feedbacks = seed.feedbacks ?? [];
  const feedbackPlants = seed.feedbackPlants ?? [];
  // Lần ghi fault_exit_at (markFaultExit) + số lần vườn +1 bỏ đơn.
  const faultExit: { at: Date | null; cancelledIncrements: number } = {
    at: null,
    cancelledIncrements: 0,
  };
  const storeOf = (entity: unknown): Row[] | null => {
    if (entity === PaymentComponent) return components;
    if (entity === EscrowLedger) return ledger;
    if (entity === Disbursement) return disbursements;
    if (entity === Plant) return plants;
    if (entity === CareReportFeedback) return feedbacks;
    if (entity === CareReportFeedbackPlant) return feedbackPlants;
    return null;
  };
  const balanceOf = (book: string) =>
    ledger
      .filter((row) => row.book === book)
      .reduce((sum, row) => sum + BigInt(row.amount as string), 0n);
  const manager = {
    find: (entity: unknown, options: { where: Row }) =>
      Promise.resolve(
        (storeOf(entity) ?? []).filter((row) => matches(row, options.where)),
      ),
    // Bảng không có trong bộ nhớ (hồ sơ khách / vườn) → null; lệnh chi → dòng khớp đầu tiên (màn tiền vườn đọc PAYOUT).
    findOne: (entity: unknown, options?: { where: Row }) =>
      Promise.resolve(
        (storeOf(entity) ?? []).find((row) =>
          matches(row, options?.where ?? {}),
        ) ?? null,
      ),
    exists: () => Promise.resolve(false),
    create: (entity: unknown, value: Row) => ({ __entity: entity, ...value }),
    save: (value: Row) => {
      storeOf(value.__entity)?.push(value);
      return Promise.resolve(value);
    },
    update: (entity: unknown, criteria: string | Row, patch: Row) => {
      const where = typeof criteria === 'string' ? { id: criteria } : criteria;
      for (const row of storeOf(entity) ?? []) {
        if (matches(row, where)) Object.assign(row, patch);
      }
      return Promise.resolve();
    },
    // markFaultExit: UPDATE … WHERE fault_exit_at IS NULL (đúng 1 lần); màn tiền (customer-settlement.ts
    // sumLedgerOut): SUM(amount) của một sổ + một loại bút toán.
    createQueryBuilder: (entity?: unknown) => {
      if (entity === Dispute) {
        const params: Row = {};
        const sum = {
          select: () => sum,
          where: (_sql: string, value: Row) => {
            Object.assign(params, value);
            return sum;
          },
          andWhere: () => sum,
          getRawOne: () =>
            Promise.resolve({
              sum: disputes
                .filter(
                  (row) =>
                    row.serviceOrderId === params.orderId &&
                    row.status === 'RESOLVED',
                )
                .reduce(
                  (total, row) => total + BigInt(row.refundAmount as string),
                  0n,
                )
                .toString(),
            }),
        };
        return sum;
      }
      if (entity === EscrowLedger) {
        const params: Row = {};
        const sum: {
          select: () => typeof sum;
          where: (_sql: string, value: Row) => typeof sum;
          andWhere: (_sql: string, value: Row) => typeof sum;
          getRawOne: () => Promise<{ sum: string }>;
        } = {
          select: () => sum,
          where: (_sql, value) => {
            Object.assign(params, value);
            return sum;
          },
          andWhere: (_sql, value) => {
            Object.assign(params, value);
            return sum;
          },
          getRawOne: () =>
            Promise.resolve({
              sum: ledger
                .filter(
                  (row) =>
                    row.book === params.book && row.entryType === params.type,
                )
                .reduce(
                  (total, row) => total + BigInt(row.amount as string),
                  0n,
                )
                .toString(),
            }),
        };
        return sum;
      }
      let at: Date | null = null;
      const builder = {
        update: () => builder,
        set: (value: { faultExitAt: Date }) => {
          at = value.faultExitAt;
          return builder;
        },
        where: () => builder,
        andWhere: () => builder,
        execute: () => {
          if (faultExit.at !== null) return Promise.resolve({ affected: 0 });
          faultExit.at = at;
          return Promise.resolve({ affected: 1 });
        },
      };
      return builder;
    },
    increment: (entity: unknown, _where: Row, column: string) => {
      if (entity === ProviderProfile && column === 'cancelledOrderCount') {
        faultExit.cancelledIncrements += 1;
      }
      return Promise.resolve();
    },
    getRepository: () => ({
      createQueryBuilder: () => {
        const params: Row = {};
        const builder = {
          select: () => builder,
          where: (_sql: string, value: Row) => {
            Object.assign(params, value);
            return builder;
          },
          andWhere: (_sql: string, value: Row) => {
            Object.assign(params, value);
            return builder;
          },
          getRawOne: () =>
            Promise.resolve({
              balance: balanceOf(params.book as string).toString(),
            }),
        };
        return builder;
      },
    }),
  };
  return {
    manager: manager as unknown as EntityManager,
    disputes,
    components,
    ledger,
    disbursements,
    faultExit,
    balanceOf,
    // Tổng tiền RA của một loại bút toán (đổi dấu về số dương).
    out: (type: string) =>
      -ledger
        .filter((row) => row.entryType === type)
        .reduce((sum, row) => sum + BigInt(row.amount as string), 0n),
    disbursed: (type: string) =>
      disbursements
        .filter((row) => row.type === type)
        .reduce((sum, row) => sum + BigInt(row.amount as string), 0n),
  };
}

describe('settleOrder — đơn mẫu 2 cây × 200.000, gói 30 ngày, phí lấy cây 60.000', () => {
  const NOW = new Date('2026-12-14T02:00:00.000Z');
  const HOLD_MS = 3 * 24 * 60 * 60 * 1000;
  // Bắt đầu chăm 08:00 01/12 (giờ Việt Nam).
  const CARE_START = new Date('2026-12-01T01:00:00.000Z');

  const order = (patch: Partial<ServiceOrder> = {}) =>
    ({
      id: 'order-1',
      orderCode: 'LC-TEST',
      customerId: 'customer-1',
      providerId: 'provider-1',
      finalTotal: '400000',
      provisionalTotal: '400000',
      pickupFeeSnapshot: '60000',
      durationDaysSnapshot: 30,
      careStartedAt: CARE_START,
      serviceEndAt: null,
      ...patch,
    }) as ServiceOrder;

  // Sổ đơn 484.000 (gói 400.000 + 6% 24.000 + phí lấy cây 60.000), bảo đảm 3.400.000, khai giá 300.000.
  const seed = (addon?: { amount: string; customerFee: string }) => {
    const components: Row[] = [
      {
        serviceOrderId: 'order-1',
        componentType: 'PACKAGE_PRICE',
        amount: '400000',
        customerFee: '24000',
        status: 'PAID',
      },
      {
        serviceOrderId: 'order-1',
        componentType: 'PICKUP_FEE',
        amount: '60000',
        customerFee: '0',
        status: 'PAID',
      },
      {
        serviceOrderId: 'order-1',
        componentType: 'DECLARED_DEPOSIT',
        amount: '300000',
        customerFee: '0',
        status: 'PAID',
      },
    ];
    const ledger: Row[] = [
      { book: 'ORDER', entryType: 'DEPOSIT', amount: '484000' },
      { book: 'SECURITY', entryType: 'SECURITY_IN', amount: '3400000' },
      { book: 'DECLARED', entryType: 'DECLARED_IN', amount: '300000' },
    ];
    if (addon) {
      components.push({
        serviceOrderId: 'order-1',
        componentType: 'ADD_ON',
        addonId: 'addon-1',
        amount: addon.amount,
        customerFee: addon.customerFee,
        status: 'PAID',
      });
      ledger.push({
        book: 'ORDER',
        entryType: 'DEPOSIT',
        amount: (BigInt(addon.amount) + BigInt(addon.customerFee)).toString(),
      });
    }
    return fakeManager({ components, ledger });
  };

  // Cây A, B vườn nhận; phản ánh kỳ 2 (ngày 4–6) của cây A ở trạng thái `outcome`.
  const withFeedback = (row: Row) => {
    const db = seed();
    const base = fakeManager({
      components: db.components,
      ledger: db.ledger,
      plants: [
        { id: 'A', serviceOrderId: 'order-1', handoverDecision: 'ACCEPT' },
        { id: 'B', serviceOrderId: 'order-1', handoverDecision: 'ACCEPT' },
      ],
      feedbacks: [
        {
          id: 'feedback-1',
          serviceOrderId: 'order-1',
          periodIndex: 2,
          // Gửi 09:00 06/12, hạn trả lời 09:00 08/12 (giờ VN).
          createdAt: new Date('2026-12-06T02:00:00.000Z'),
          replyDueAt: new Date('2026-12-08T02:00:00.000Z'),
          repliedAt: new Date('2026-12-06T13:00:00.000Z'),
        },
      ],
      feedbackPlants: [
        {
          id: 'row-1',
          feedbackId: 'feedback-1',
          plantId: 'A',
          periodFromDay: 4,
          periodToDay: 6,
          appealed: false,
          adminDueAt: null,
          resolvedAt: null,
          faultAt: null,
          ...row,
        },
      ],
    });
    return base;
  };

  const expectBooksEmpty = (db: ReturnType<typeof fakeManager>) => {
    expect(db.balanceOf('ORDER')).toBe(0n);
    expect(db.balanceOf('SECURITY')).toBe(0n);
    expect(db.balanceOf('DECLARED')).toBe(0n);
  };

  // Bất biến màn tiền vườn (đọc lại bằng chính loadProviderSettlement sau khi chia): cộng ra đúng lệnh chi PAYOUT.
  const expectProviderScreen = async (
    db: ReturnType<typeof fakeManager>,
    target: ServiceOrder,
  ) => {
    const customerPart = await loadCustomerSettlement(db.manager, target.id);
    expect(customerPart).not.toBeNull();
    const screen = await loadProviderSettlement(
      db.manager,
      target,
      customerPart!,
      NOW,
    );
    assertProviderScreenAddsUp(screen, db.disbursed('PAYOUT'));
    return screen;
  };

  it('đơn thường (kể cả Admin chốt bỏ cây): vườn 412.000, nền tảng 72.000, khách không có hoàn công', async () => {
    const db = seed();
    expect(await settleOrder(db.manager, order(), NOW, HOLD_MS)).toEqual({
      becameFaultExit: null,
    });
    expect(await expectProviderScreen(db, order())).toMatchObject({
      serviceAmount: '400000',
      providerFee: '48000',
      pickupFeeForfeited: '0',
      providerReceives: '412000',
    });

    expect(db.out('REFUND')).toBe(0n);
    expect(db.out('PLATFORM_FEE')).toBe(72_000n);
    expect(db.out('PAYOUT')).toBe(412_000n);
    expect(db.out('SECURITY_RETURN')).toBe(3_400_000n);
    expect(db.out('DECLARED_RETURN')).toBe(300_000n);
    expectBooksEmpty(db);
    expect(db.disbursed('PAYOUT')).toBe(412_000n);
    expect(db.disbursed('REFUND')).toBe(0n);
    // Vườn chờ đối soát, khách (tiền khai giá) chi ngay.
    const payout = db.disbursements.find((row) => row.type === 'PAYOUT');
    expect(payout?.eligibleAt).toEqual(new Date(NOW.getTime() + HOLD_MS));
    const declared = db.disbursements.find(
      (row) => row.type === 'DECLARED_RETURN',
    );
    expect(declared?.eligibleAt).toEqual(NOW);
  });

  it('khách lấy sớm 14:00 10/12 (10/30 ngày): khách 282.667, vườn 177.333, nền tảng 24.000 — nơi gọi không truyền gì', async () => {
    const db = seed();
    await settleOrder(
      db.manager,
      order({ serviceEndAt: new Date('2026-12-10T07:00:00.000Z') }),
      NOW,
      HOLD_MS,
    );

    expect(db.out('REFUND')).toBe(282_667n);
    expect(db.out('PLATFORM_FEE')).toBe(24_000n);
    expect(db.out('PAYOUT')).toBe(177_333n);
    expectBooksEmpty(db);
    expect(db.disbursed('REFUND')).toBe(282_667n);
    expect(db.disbursed('PAYOUT')).toBe(177_333n);
    expect(db.disbursed('SECURITY_RETURN')).toBe(3_400_000n);
    expect(db.disbursed('DECLARED_RETURN')).toBe(300_000n);
    // Lệnh hoàn cho khách chi được ngay.
    const refund = db.disbursements.find((row) => row.type === 'REFUND');
    expect(refund?.eligibleAt).toEqual(NOW);
    // Phí 12% ghi trên dòng gói = 12% × phần công đã dùng 133.333.
    const packageRow = db.components.find(
      (row) => row.componentType === 'PACKAGE_PRICE',
    );
    expect(packageRow?.providerFee).toBe('16000');
    expect(packageRow?.status).toBe('RELEASED');
    // Bút toán hoàn ghi rõ phần chưa dùng.
    const refundEntry = db.ledger.find((row) => row.entryType === 'REFUND');
    expect(refundEntry?.note).toContain('266667');
    // Màn vườn: 133.333 − 16.000 + 60.000 = 177.333 = lệnh chi.
    await expectProviderScreen(
      db,
      order({ serviceEndAt: new Date('2026-12-10T07:00:00.000Z') }),
    );
  });

  it('lấy sớm sau 2 giờ (1/30 ngày): khách 409.867, vườn 71.733, nền tảng 2.400', async () => {
    const db = seed();
    await settleOrder(
      db.manager,
      order({ serviceEndAt: new Date('2026-12-01T03:00:00.000Z') }),
      NOW,
      HOLD_MS,
    );

    expect(db.out('REFUND')).toBe(409_867n);
    expect(db.out('PAYOUT')).toBe(71_733n);
    expect(db.out('PLATFORM_FEE')).toBe(2_400n);
    expectBooksEmpty(db);
  });

  it('lấy sớm trong 24 giờ cuối (09:00 30/12): chia như đơn thường', async () => {
    const db = seed();
    await settleOrder(
      db.manager,
      order({ serviceEndAt: new Date('2026-12-30T02:00:00.000Z') }),
      NOW,
      HOLD_MS,
    );

    expect(db.out('REFUND')).toBe(0n);
    expect(db.out('PAYOUT')).toBe(412_000n);
    expect(db.out('PLATFORM_FEE')).toBe(72_000n);
    expectBooksEmpty(db);
  });

  it('lấy sớm ngày 10 + admin xử cây A mất giá trị (hoàn thêm 66.666, đền 3.000.000): khách 353.333 + 3.000.000, vườn 118.667 + 400.000, nền tảng 12.000', async () => {
    const db = seed();
    await settleOrder(
      db.manager,
      order({ serviceEndAt: new Date('2026-12-10T07:00:00.000Z') }),
      NOW,
      HOLD_MS,
      { refund: 66_666n, compensation: 3_000_000n },
    );

    expect(db.out('REFUND')).toBe(353_333n);
    expect(db.out('PAYOUT')).toBe(118_667n);
    expect(db.out('PLATFORM_FEE')).toBe(12_000n);
    expect(db.out('COMPENSATION')).toBe(3_000_000n);
    expect(db.out('SECURITY_RETURN')).toBe(400_000n);
    expect(db.out('DECLARED_RETURN')).toBe(300_000n);
    expectBooksEmpty(db);
    // Màn vườn trừ cả tiền công hoàn qua tranh chấp: (133.333 − 66.666) − 8.000 + 60.000 = 118.667 = lệnh chi.
    // (Trước đây quên trừ → hiện 133.333, cộng ra 185.333 ≠ 118.667.)
    db.disputes.push({
      serviceOrderId: 'order-1',
      status: 'RESOLVED',
      refundAmount: '66666',
    });
    expect(
      await expectProviderScreen(
        db,
        order({ serviceEndAt: new Date('2026-12-10T07:00:00.000Z') }),
      ),
    ).toMatchObject({ serviceAmount: '66667', providerFee: '8000' });
  });

  it('lấy sớm ngày 10 + add-on 100.000 đã làm xong: khách 282.667, vườn 265.333, nền tảng 42.000', async () => {
    const db = seed({ amount: '100000', customerFee: '6000' });
    await settleOrder(
      db.manager,
      order({ serviceEndAt: new Date('2026-12-10T07:00:00.000Z') }),
      NOW,
      HOLD_MS,
    );

    expect(db.out('REFUND')).toBe(282_667n);
    expect(db.out('PAYOUT')).toBe(265_333n);
    expect(db.out('PLATFORM_FEE')).toBe(42_000n);
    expectBooksEmpty(db);
    // Màn vườn: (133.333 + 100.000) − 28.000 + 60.000 = 265.333.
    expect(
      await expectProviderScreen(
        db,
        order({ serviceEndAt: new Date('2026-12-10T07:00:00.000Z') }),
      ),
    ).toMatchObject({ serviceAmount: '233333', providerFee: '28000' });
  });

  it('lấy sớm + hoàn thêm vượt phần công đã dùng (133.334 > 133.333) → RangeError, không ghi bút toán nào', async () => {
    const db = seed();
    await expect(
      settleOrder(
        db.manager,
        order({ serviceEndAt: new Date('2026-12-10T07:00:00.000Z') }),
        NOW,
        HOLD_MS,
        { refund: 133_334n },
      ),
    ).rejects.toThrow(RangeError);
    expect(db.ledger).toHaveLength(3);
    expect(db.disbursements).toHaveLength(0);
  });

  it('đơn có serviceEndAt mà thiếu careStartedAt (dữ liệu hỏng) → RangeError, không âm thầm trả đủ cho vườn', async () => {
    const db = seed();
    await expect(
      settleOrder(
        db.manager,
        order({
          serviceEndAt: new Date('2026-12-10T07:00:00.000Z'),
          careStartedAt: null,
        }),
        NOW,
        HOLD_MS,
      ),
    ).rejects.toThrow(RangeError);
    expect(db.ledger).toHaveLength(3);
    expect(db.disbursements).toHaveLength(0);
  });

  it('còn dòng phản ánh chờ Admin → 409 CARE_FEEDBACK_PENDING, không ghi bút toán / lệnh chi nào', async () => {
    const db = withFeedback({
      outcome: 'PENDING_ADMIN',
      appealed: true,
      adminDueAt: new Date('2026-12-09T13:00:00.000Z'),
    });
    await expect(
      settleOrder(
        db.manager,
        order({ serviceEndAt: new Date('2026-12-08T02:00:00.000Z') }),
        NOW,
        HOLD_MS,
      ),
    ).rejects.toThrow(ConflictException);
    expect(db.ledger).toHaveLength(3);
    expect(db.disbursements).toHaveLength(0);
    expect(db.faultExit).toEqual({ at: null, cancelledIncrements: 0 });
  });

  it('vườn nhận lỗi 20:00 06/12, khách lấy về 09:00 08/12 (3 + 8 ô, qua cửa) → khách 406.267 · vườn 64.533 · nền tảng 13.200; lưới an toàn ghi fault_exit_at = lúc bấm, +1 bỏ đơn đúng 1 lần', async () => {
    const db = withFeedback({
      outcome: 'FAULT',
      faultAt: new Date('2026-12-06T13:00:00.000Z'),
    });
    const pressedAt = new Date('2026-12-08T02:00:00.000Z');
    const target = order({ serviceEndAt: pressedAt, faultExitAt: null });
    // Vừa ghi được dấu "qua cửa" → trả về để nơi gọi báo hai bên sau commit (trước đây kết quả bị bỏ).
    expect(await settleOrder(db.manager, target, NOW, HOLD_MS)).toEqual({
      becameFaultExit: {
        faultExitAt: pressedAt,
        reasons: ['CARE_FEEDBACK_FAULT'],
      },
    });
    expect(db.out('REFUND')).toBe(406_267n);
    expect(db.out('PAYOUT')).toBe(64_533n);
    expect(db.out('PLATFORM_FEE')).toBe(13_200n);
    expectBooksEmpty(db);
    expect(db.faultExit).toEqual({ at: pressedAt, cancelledIncrements: 1 });
    expect(target.faultExitAt).toEqual(pressedAt);
    // Màn vườn: 73.333 (11 ô) − 8.800 + 60.000 − 60.000 (phí lấy cây về khách) = 64.533.
    expect(await expectProviderScreen(db, target)).toMatchObject({
      pickupFeeForfeited: '60000',
      providerReceives: '64533',
    });
  });

  it('đơn đã có fault_exit_at → chia tiền không ghi lại, không +1 bỏ đơn lần hai', async () => {
    const db = withFeedback({
      outcome: 'FAULT',
      faultAt: new Date('2026-12-06T13:00:00.000Z'),
    });
    db.faultExit.at = new Date('2026-12-08T02:00:00.000Z');
    const result = await settleOrder(
      db.manager,
      order({
        serviceEndAt: new Date('2026-12-08T02:00:00.000Z'),
        faultExitAt: new Date('2026-12-08T02:00:00.000Z'),
      }),
      NOW,
      HOLD_MS,
    );
    expect(result).toEqual({ becameFaultExit: null });
    expect(db.out('REFUND')).toBe(406_267n);
    expect(db.faultExit.cancelledIncrements).toBe(0);
  });
});
