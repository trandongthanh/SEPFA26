import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { CareReport } from '../care-reports/entities/care-report.entity';
import type { CareReportFeedback } from '../care-reports/entities/care-report-feedback.entity';
import type { CareReportMiss } from '../care-reports/entities/care-report-miss.entity';
import type { ExpertConversation } from '../expert-chats/entities/expert-conversation.entity';
import type { Notification } from '../notifications/entities/notification.entity';
import type { AddonProposal } from '../orders/entities/addon-proposal.entity';
import type { AgreementSignature } from '../orders/entities/agreement-signature.entity';
import type { Dispute } from '../orders/entities/dispute.entity';
import type { Handover } from '../orders/entities/handover.entity';
import type { ServiceAgreement } from '../orders/entities/service-agreement.entity';
import type { ServiceOrder } from '../orders/entities/service-order.entity';
import type { Disbursement } from '../payments/entities/disbursement.entity';
import type { EscrowLedger } from '../payments/entities/escrow-ledger.entity';
import type { PaymentComponent } from '../payments/entities/payment-component.entity';
import type { SecurityDeposit } from '../payments/entities/security-deposit.entity';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import type { ServicePackage } from '../providers/entities/service-package.entity';
import { ProviderDashboardService } from './provider-dashboard.service';

type MockQb = {
  select: jest.Mock;
  addSelect: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  leftJoin: jest.Mock;
  innerJoin: jest.Mock;
  groupBy: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  distinctOn: jest.Mock;
  setParameter: jest.Mock;
  setParameters: jest.Mock;
  skip: jest.Mock;
  take: jest.Mock;
  getRawOne: jest.Mock;
  getRawMany: jest.Mock;
  getMany: jest.Mock;
  getManyAndCount: jest.Mock;
};

function createQb(
  overrides: Partial<{
    getRawOne: unknown;
    getRawMany: unknown[];
    getMany: unknown[];
    getManyAndCount: [unknown[], number];
  }> = {},
): MockQb {
  const qb: MockQb = {
    select: jest.fn(),
    addSelect: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    leftJoin: jest.fn(),
    innerJoin: jest.fn(),
    groupBy: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    distinctOn: jest.fn(),
    setParameter: jest.fn(),
    setParameters: jest.fn(),
    skip: jest.fn(),
    take: jest.fn(),
    getRawOne: jest.fn(() => Promise.resolve(overrides.getRawOne ?? null)),
    getRawMany: jest.fn(() => Promise.resolve(overrides.getRawMany ?? [])),
    getMany: jest.fn(() => Promise.resolve(overrides.getMany ?? [])),
    getManyAndCount: jest.fn(() =>
      Promise.resolve(overrides.getManyAndCount ?? [[], 0]),
    ),
  };
  for (const fn of [
    qb.select,
    qb.addSelect,
    qb.where,
    qb.andWhere,
    qb.leftJoin,
    qb.innerJoin,
    qb.groupBy,
    qb.orderBy,
    qb.addOrderBy,
    qb.distinctOn,
    qb.setParameter,
    qb.setParameters,
    qb.skip,
    qb.take,
  ]) {
    fn.mockReturnValue(qb);
  }
  return qb;
}

describe('ProviderDashboardService', () => {
  const NOW = new Date('2026-12-10T05:00:00.000Z'); // 12:00 VN ngày 10/12
  const ACCOUNT_ID = 'acc-provider-1';
  const PROFILE_ID = 'prof-provider-1';

  const makeProfile = (patch: Partial<ProviderProfile> = {}) =>
    ({
      id: PROFILE_ID,
      accountId: ACCOUNT_ID,
      displayName: 'Vườn Lan Tím',
      providerType: 'NURSERY',
      verificationStatus: 'APPROVED',
      verificationNote: null,
      ratingAvg: '4.80',
      address: '123 Lê Lợi',
      dateOfBirth: '01/01/1990',
      placeOfOrigin: 'Đà Lạt',
      bankName: 'VCB',
      bankAccount: '123456789',
      bankHolder: 'NGUYEN VAN A',
      bankBin: '970436',
      gpsLat: '10.8',
      gpsLng: '106.7',
      cancelledOrderCount: 0,
      lateReturnCount: 0,
      missedReportCount: 0,
      faultVerdictCount: 0,
      account: {
        fullName: 'Nguyễn Văn A',
        phone: 'enc-phone',
        status: 'ACTIVE',
      },
      ...patch,
    }) as unknown as ProviderProfile;

  type AnyMockRepo = Record<string, unknown>;

  function buildService(mocks: {
    profileRepo?: AnyMockRepo;
    packageRepo?: AnyMockRepo;
    orderRepo?: AnyMockRepo;
    agreementRepo?: AnyMockRepo;
    signatureRepo?: AnyMockRepo;
    handoverRepo?: AnyMockRepo;
    securityDepositRepo?: AnyMockRepo;
    disputeRepo?: AnyMockRepo;
    addonRepo?: AnyMockRepo;
    disbursementRepo?: AnyMockRepo;
    escrowLedgerRepo?: AnyMockRepo;
    paymentComponentRepo?: AnyMockRepo;
    careReportRepo?: AnyMockRepo;
    careReportMissRepo?: AnyMockRepo;
    careReportFeedbackRepo?: AnyMockRepo;
    conversationRepo?: AnyMockRepo;
    notificationRepo?: AnyMockRepo;
  }) {
    const config = {
      get: jest.fn(() => undefined),
    } as unknown as ConfigService;

    return new ProviderDashboardService(
      (mocks.profileRepo ?? {
        findOne: jest.fn(() => Promise.resolve(null)),
      }) as unknown as Repository<ProviderProfile>,
      (mocks.packageRepo ?? {}) as unknown as Repository<ServicePackage>,
      (mocks.orderRepo ?? {}) as unknown as Repository<ServiceOrder>,
      (mocks.agreementRepo ?? {
        find: jest.fn(() => Promise.resolve([])),
      }) as unknown as Repository<ServiceAgreement>,
      (mocks.signatureRepo ?? {
        find: jest.fn(() => Promise.resolve([])),
      }) as unknown as Repository<AgreementSignature>,
      (mocks.handoverRepo ?? {
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<Handover>,
      (mocks.securityDepositRepo ?? {
        find: jest.fn(() => Promise.resolve([])),
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<SecurityDeposit>,
      (mocks.disputeRepo ?? {
        find: jest.fn(() => Promise.resolve([])),
      }) as unknown as Repository<Dispute>,
      (mocks.addonRepo ?? {
        find: jest.fn(() => Promise.resolve([])),
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<AddonProposal>,
      (mocks.disbursementRepo ?? {
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<Disbursement>,
      (mocks.escrowLedgerRepo ?? {
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<EscrowLedger>,
      (mocks.paymentComponentRepo ?? {
        find: jest.fn(() => Promise.resolve([])),
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<PaymentComponent>,
      (mocks.careReportRepo ?? {
        find: jest.fn(() => Promise.resolve([])),
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<CareReport>,
      (mocks.careReportMissRepo ?? {
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<CareReportMiss>,
      (mocks.careReportFeedbackRepo ?? {
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<CareReportFeedback>,
      (mocks.conversationRepo ?? {
        createQueryBuilder: jest.fn(() => createQb()),
      }) as unknown as Repository<ExpertConversation>,
      (mocks.notificationRepo ?? {
        count: jest.fn(() => Promise.resolve(0)),
      }) as unknown as Repository<Notification>,
      config,
    );
  }

  describe('khi tài khoản PROVIDER chưa có hồ sơ nhà vườn', () => {
    it('cả 4 endpoint trả về dữ liệu rỗng 200 kèm unreadNotifications thật', async () => {
      const notificationRepo = { count: jest.fn(() => Promise.resolve(7)) };
      const service = buildService({ notificationRepo });

      const overview = await service.getOverview(
        ACCOUNT_ID,
        { range: '7D' },
        NOW,
      );
      expect(overview.profile).toBeNull();
      expect(overview.accountReadiness.hasProfile).toBe(false);
      expect(overview.accountReadiness.missingSteps).toEqual([
        'CREATE_PROFILE',
      ]);
      expect(overview.todo.unreadNotifications).toBe(7);
      expect(overview.revenueSeries).toHaveLength(7);
      expect(overview.kpis.netRevenue.current).toBe('0');

      const analytics = await service.getAnalytics(
        ACCOUNT_ID,
        { range: 'TODAY' },
        NOW,
      );
      expect(analytics.revenueSeries).toHaveLength(24);
      expect(analytics.packagePerformance).toEqual([]);

      const tasks = await service.getTasks(ACCOUNT_ID, {}, NOW);
      expect(tasks.todo.unreadNotifications).toBe(7);
      expect(tasks.data).toEqual([]);
      expect(tasks.total).toBe(0);

      const finance = await service.getFinance(
        ACCOUNT_ID,
        { range: '7D' },
        NOW,
      );
      expect(finance.summary.pendingPayout).toBe('0');
      expect(finance.disbursements.data).toEqual([]);
      expect(finance.revenueSeries).toHaveLength(7);
    });
  });

  describe('getOverview & getTasks với dữ liệu đầy đủ', () => {
    it('tổng hợp đúng TODO, loại bỏ DRAFT, khử trùng COMPLETE_ADDON đầu tiên và giữ add-on PAID thứ 2', async () => {
      const orderPending = {
        id: 'o-pending',
        orderCode: 'LC-01',
        status: 'PENDING_PROVIDER',
        servicePackageId: 'pkg-1',
        plantCount: 2,
        durationDaysSnapshot: 30,
        reportFrequencySnapshot: 7,
        packageSnapshot: null,
        providerRespondDueAt: new Date('2026-12-10T10:00:00.000Z'),
        agreementDueAt: null,
        paymentDueAt: null,
        scheduledPickupAt: new Date('2026-12-12T05:00:00.000Z'),
        careStartedAt: null,
        careDueAt: null,
        serviceEndAt: null,
        returnDueAt: null,
        customerAbsentCount: 0,
        absentReportedAt: null,
        redeliveryAt: null,
        abandonReviewAt: null,
        abandonedAt: null,
        plantHoldUntil: null,
        plantsCollectedAt: null,
        customer: { id: 'c1', account: { fullName: 'Khách Một' } },
        servicePackage: { id: 'pkg-1', name: 'Gói A' },
      };

      const orderAgreement = {
        ...orderPending,
        id: 'o-sign',
        orderCode: 'LC-02',
        status: 'AGREEMENT_PENDING',
        agreementDueAt: new Date('2026-12-10T15:00:00.000Z'),
      };

      const orderDeposit = {
        ...orderPending,
        id: 'o-dep',
        orderCode: 'LC-03',
        status: 'HANDOVER_AWAITING_CONFIRM',
      };

      // Đơn hết hạn chăm -> buildNextAction ưu tiên COMPLETE_ADDON cho add-on PAID đầu tiên; add-on PAID thứ 2 vẫn được thêm.
      const orderCare = {
        ...orderPending,
        id: 'o-care',
        orderCode: 'LC-04',
        status: 'IN_CARE',
        careStartedAt: new Date('2026-11-01T01:00:00.000Z'),
        careDueAt: new Date('2026-12-01T01:00:00.000Z'),
        packageSnapshot: { careSchedule: [] },
      };

      const orderDispute = {
        ...orderPending,
        id: 'o-disp',
        orderCode: 'LC-05',
        status: 'DISPUTED',
      };

      const orderAbandoned = {
        ...orderPending,
        id: 'o-aban',
        orderCode: 'LC-06',
        status: 'COMPLETED',
        abandonedAt: new Date('2026-12-01T00:00:00.000Z'),
        plantHoldUntil: new Date('2026-12-15T00:00:00.000Z'),
        plantsCollectedAt: null,
      };

      const orderRepoQbs: MockQb[] = [];
      const orderRepo = {
        createQueryBuilder: jest.fn(() => {
          const qb = createQb();
          orderRepoQbs.push(qb);
          // Chỉ câu buildTasksAndSchedule mới gọi getMany().
          qb.getMany.mockResolvedValue([
            orderPending,
            orderAgreement,
            orderDeposit,
            orderCare,
            orderDispute,
            orderAbandoned,
          ]);
          qb.getRawOne.mockResolvedValue({
            newOrders: '2',
            completedOrders: '1',
            plantsCared: '5',
            uniqueCustomers: '2',
            returningCustomers: '1',
            acceptedCount: '3',
            rejectedOrExpiredCount: '1',
            providerCancelCount: '0',
            finishedCount: '2',
          });
          qb.getRawMany.mockResolvedValue([]);
          return qb;
        }),
        find: jest.fn(() => Promise.resolve([])),
      };

      const packageRepo = {
        createQueryBuilder: jest.fn(() =>
          createQb({
            getRawOne: {
              total: '4',
              active: '2',
              pendingApproval: '1',
              rejected: '1',
              suspended: '0',
            },
          }),
        ),
        find: jest.fn(() => Promise.resolve([])),
      };

      const agreementRepo = {
        find: jest.fn(() =>
          Promise.resolve([{ id: 'agr-1', serviceOrderId: 'o-sign' }]),
        ),
      };
      const signatureRepo = {
        find: jest.fn(() =>
          Promise.resolve([{ agreementId: 'agr-1', signerRole: 'CUSTOMER' }]),
        ),
      };
      const handoverInQb = createQb({
        getRawMany: [
          {
            serviceOrderId: 'o-dep',
            status: 'AWAITING_DEPOSIT',
            customerConfirmDueAt: null,
          },
        ],
      });
      const handoverOutQb = createQb({ getRawMany: [] });
      let handoverCall = 0;
      const handoverRepo = {
        createQueryBuilder: jest.fn(() =>
          handoverCall++ % 2 === 0 ? handoverInQb : handoverOutQb,
        ),
      };
      const securityDepositRepo = {
        find: jest.fn(() =>
          Promise.resolve([
            {
              serviceOrderId: 'o-dep',
              status: 'PENDING',
              dueAt: new Date('2026-12-10T06:00:00.000Z'),
            },
          ]),
        ),
        createQueryBuilder: jest.fn(() =>
          createQb({ getRawOne: { amount: '3400000', count: '1' } }),
        ),
      };
      const disputeRepo = {
        find: jest.fn(() =>
          Promise.resolve([
            {
              serviceOrderId: 'o-disp',
              status: 'NEGOTIATING',
              negotiationDueAt: new Date('2026-12-12T05:00:00.000Z'),
              adminDueAt: null,
            },
          ]),
        ),
      };
      const addonRepo = {
        find: jest.fn(() =>
          Promise.resolve([
            {
              id: 'ad-1',
              serviceOrderId: 'o-care',
              title: 'Thay vỏ thông',
              status: 'PAID',
              respondDueAt: NOW,
              paymentDueAt: null,
            },
            {
              id: 'ad-2',
              serviceOrderId: 'o-care',
              title: 'Xử lý nấm',
              status: 'PAID',
              respondDueAt: NOW,
              paymentDueAt: null,
            },
          ]),
        ),
        createQueryBuilder: jest.fn(() =>
          createQb({ getRawOne: { addonRevenue: '200000' } }),
        ),
      };
      const careReportFeedbackRepo = {
        createQueryBuilder: jest.fn(() =>
          createQb({
            getMany: [
              {
                id: 'fb-1',
                serviceOrderId: 'o-care',
                periodIndex: 2,
                replyDueAt: new Date('2026-12-11T05:00:00.000Z'),
              },
            ],
          }),
        ),
      };
      const conversationRepo = {
        createQueryBuilder: jest.fn(() =>
          createQb({
            getRawOne: {
              openConversations: '2',
              unreadMessages: '3',
              awaitingReply: '1',
            },
          }),
        ),
      };
      const notificationRepo = {
        count: jest.fn(() => Promise.resolve(5)),
      };

      const service = buildService({
        profileRepo: { findOne: jest.fn(() => Promise.resolve(makeProfile())) },
        packageRepo,
        orderRepo,
        agreementRepo,
        signatureRepo,
        handoverRepo,
        securityDepositRepo,
        disputeRepo,
        addonRepo,
        careReportFeedbackRepo,
        conversationRepo,
        notificationRepo,
      });

      const overview = await service.getOverview(
        ACCOUNT_ID,
        { range: '7D' },
        NOW,
      );

      // Xác nhận các câu đếm / danh sách đơn đều chặn DRAFT.
      const draftChecks = orderRepoQbs.filter((qb) =>
        qb.andWhere.mock.calls.some(
          (args: unknown[]) =>
            typeof args[0] === 'string' && args[0].includes('<> :draft'),
        ),
      );
      expect(draftChecks.length).toBeGreaterThanOrEqual(4);

      expect(overview.todo).toEqual({
        pendingOrders: 1,
        awaitingSignature: 1,
        awaitingPickup: 0,
        awaitingSecurityDeposit: 1,
        careReportsDue: 0,
        awaitingReturn: 0,
        openAddonsToComplete: 2, // ad-1 từ buildNextAction, ad-2 bổ sung (không trùng ad-1)
        feedbacksAwaitingReply: 1,
        openDisputes: 1,
        abandonedPlantsHolding: 1,
        pendingPackages: 1,
        rejectedPackages: 1,
        suspendedPackages: 0,
        unreadMessages: 3,
        unreadNotifications: 5,
        totalActionRequired: 8,
      });
      expect(overview.finance.pendingDepositToPay).toBe('3400000');
      expect(overview.finance.pendingDepositCount).toBe(1);

      const filtered = await service.getTasks(
        ACCOUNT_ID,
        { category: 'ADDON', page: 1, limit: 10 },
        NOW,
      );
      expect(filtered.total).toBe(2);
      expect(filtered.data.every((item) => item.category === 'ADDON')).toBe(
        true,
      );
    });
  });

  describe('getFinance — kiểm tra lọc doanh thu & che giấu trường nhạy cảm', () => {
    it('chỉ trả các field an toàn của lệnh chi và loại trừ field nội bộ admin', async () => {
      const disbSummaryQb = createQb({
        getRawOne: {
          pendingPayout: '900000',
          eligiblePayout: '500000',
          holdingPayout: '300000',
          onHoldByComplaint: '100000',
          paidOutInPeriod: '412000',
          totalPaidOutAllTime: '1412000',
          pendingSecurityReturn: '3400000',
        },
      });
      const disbSeriesQb = createQb({ getRawMany: [] });
      const disbHistoryQb = createQb({
        getManyAndCount: [
          [
            {
              id: 'disb-1',
              serviceOrderId: 'ord-1',
              serviceOrder: { orderCode: 'LC-9999' },
              type: 'PAYOUT',
              amount: '412000',
              status: 'PAID',
              holdReason: null,
              eligibleAt: NOW,
              paidAt: NOW,
              paidSource: 'BANK',
              receiptUrl: 'https://example.com/r.png',
              createdAt: NOW,
              // Field nội bộ giả định có trên row: tuyệt đối không được lọt ra.
              note: 'Ghi chú nội bộ admin',
              paidByAccountId: 'admin-uuid',
              bankTxnId: 'BANK-TXN-SECRET',
              payoutCode: 'GIAINGAN12345678',
              bankAccount: '999988887777',
            },
          ],
          1,
        ],
      });

      const disbursementRepo = {
        createQueryBuilder: jest.fn(),
      };
      disbursementRepo.createQueryBuilder
        .mockReturnValueOnce(disbSummaryQb)
        .mockReturnValueOnce(disbSeriesQb) // revRows
        .mockReturnValueOnce(disbSeriesQb) // paidRows
        .mockReturnValueOnce(disbHistoryQb);

      const service = buildService({
        profileRepo: { findOne: jest.fn(() => Promise.resolve(makeProfile())) },
        disbursementRepo,
        escrowLedgerRepo: {
          createQueryBuilder: jest
            .fn()
            .mockReturnValueOnce(createQb({ getRawOne: { sum: '3400000' } }))
            .mockReturnValueOnce(createQb({ getRawOne: { sum: '-500000' } })),
        },
        securityDepositRepo: {
          createQueryBuilder: jest.fn(() =>
            createQb({ getRawOne: { amount: '0', count: '0' } }),
          ),
        },
        orderRepo: {
          find: jest.fn(() => Promise.resolve([])),
          createQueryBuilder: jest.fn(() => createQb({ getRawMany: [] })),
        },
        paymentComponentRepo: {
          find: jest.fn(() => Promise.resolve([])),
          createQueryBuilder: jest.fn(() =>
            createQb({ getRawOne: { sum: '48000' } }),
          ),
        },
      });

      const finance = await service.getFinance(
        ACCOUNT_ID,
        { range: '7D', status: 'PAID', type: 'PAYOUT', page: 1, limit: 10 },
        NOW,
      );

      expect(finance.summary).toMatchObject({
        pendingPayout: '900000',
        eligiblePayout: '500000',
        holdingPayout: '300000',
        onHoldByComplaint: '100000',
        paidOutInPeriod: '412000',
        totalPaidOutAllTime: '1412000',
        platformFeeInPeriod: '48000',
        currentlyLockedDeposit: '3400000',
        pendingSecurityReturn: '3400000',
        totalCompensationInPeriod: '500000',
      });

      // Lọc doanh thu: phải loại trừ SECURITY_RETURN / OVERPAY_RETURN khỏi revTypes.
      expect(disbSummaryQb.setParameters).toHaveBeenCalledWith(
        expect.objectContaining({
          revTypes: ['PAYOUT', 'DECLARED_FORFEIT'],
          returnTypes: ['SECURITY_RETURN', 'OVERPAY_RETURN'],
        }),
      );

      // Lọc lịch sử theo query.status & query.type.
      expect(disbHistoryQb.andWhere).toHaveBeenCalledWith(
        'd.type IN (:...types)',
        { types: ['PAYOUT'] },
      );
      expect(disbHistoryQb.andWhere).toHaveBeenCalledWith(
        'd.status = :status',
        {
          status: 'PAID',
        },
      );

      const item = finance.disbursements.data[0];
      expect(item).toEqual({
        id: 'disb-1',
        serviceOrderId: 'ord-1',
        orderCode: 'LC-9999',
        type: 'PAYOUT',
        amount: '412000',
        status: 'PAID',
        holdReason: null,
        eligibleAt: NOW,
        paidAt: NOW,
        paidSource: 'BANK',
        receiptUrl: 'https://example.com/r.png',
        createdAt: NOW,
      });
      expect(item).not.toHaveProperty('note');
      expect(item).not.toHaveProperty('paidByAccountId');
      expect(item).not.toHaveProperty('bankTxnId');
      expect(item).not.toHaveProperty('payoutCode');
      expect(item).not.toHaveProperty('bankAccount');
    });
  });
});
