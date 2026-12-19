import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { parseIsoWithTz } from '../common/iso-datetime';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { hasMonitoringRules } from '../providers/care-plan';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { CareReport } from '../care-reports/entities/care-report.entity';
import { loadLaborFacts } from '../payments/settle-order';
import type { ReportPeriodView } from '../care-reports/report-windows';
import { expireAddon } from './addon-expiry';
import { refundPaidAddon } from './addon-refund';
import { buildEarlyReturnView } from './early-return-view';
import { markFaultExit } from './fault-exit';
import type { ExitReason } from './labor-facts';
import { providerFaultStatus } from './provider-fault';
import { notifyMissedReports, recordClosedMisses } from './report-misses';
import {
  EarlyReturnAddonDecisionDto,
  RequestEarlyReturnDto,
} from './dto/request-early-return.dto';
import { RescheduleReturnDto } from './dto/reschedule-return.dto';
import { AddonProposal } from './entities/addon-proposal.entity';
import { ServiceOrder } from './entities/service-order.entity';
import { OrderStateService } from './order-state.service';
import {
  EARLY_RETURN_DUE_MS,
  MAX_CUSTOMER_ABSENCES,
  REDELIVERY_GRACE_MS,
  REDELIVERY_LEAD_TOLERANCE_MS,
  RESCHEDULE_WINDOW_MS,
  redeliveryWindow,
} from './return-deadlines';

export interface RefundedAddonView {
  addonId: string;
  // Giá + phí 6% (chuỗi số nguyên VND) — đúng số tiền lệnh chi REFUND cho khách.
  amount: string;
}

/**
 * Khách lấy cây về sớm + khách chọn giờ giao lại sau khi vườn báo vắng.
 * Mốc giờ ở return-deadlines.ts, tiền (số ngày đã dùng, phần hoàn) ở early-return.ts, hoàn add-on ở
 * addon-refund.ts. Thông báo: type SYSTEM_ANNOUNCEMENT + metadata.event.
 */
@Injectable()
export class EarlyReturnService {
  constructor(
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    private readonly dataSource: DataSource,
    private readonly orderState: OrderStateService,
    private readonly config: ConfigService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * POST /orders/:orderId/early-return — khách bấm "lấy cây về" (nút thường, không rút lại được).
   * Cửa "vườn có lỗi" đang mở → TỰ tính theo cửa (reason PROVIDER_FAULT, chốt 19/12); cửa đóng → lấy về thường.
   * Sau hạn chăm vẫn bấm được nếu cửa mở vì bỏ báo cáo; còn lại tới hạn chăm → 409 CARE_ALREADY_DUE.
   * Chi tiết các bước ở `exit`. Đơn mẫu: bấm 14:00 10/12 → hạn vườn trả 14:00 11/12; add-on "Thay giá thể"
   * 100.000 chọn Huỷ → hoàn 106.000.
   */
  request(accountId: string, orderId: string, dto: RequestEarlyReturnDto) {
    return this.exit(accountId, orderId, dto, 'ANY');
  }

  /**
   * POST /orders/:orderId/provider-fault-termination — khách đòi điều khoản "lấy cây về vì vườn có lỗi"
   * (giữ đường dẫn cho app cũ). Cửa mở (bỏ báo cáo liên tiếp ≥ 6 ngày, hoặc phản ánh thành lỗi vườn còn trong
   * 48 giờ) → như nút thường; cửa đóng → 409 PROVIDER_FAULT_NOT_REACHED (đơn không có luật giám sát →
   * 409 PROVIDER_FAULT_NOT_SUPPORTED), không ghi gì.
   * Đơn mẫu bấm 09:00 08/12, bỏ kỳ 1 + 2: khách 455.734 · vườn 23.466 · nền tảng 4.800.
   */
  requestProviderFault(
    accountId: string,
    orderId: string,
    dto: RequestEarlyReturnDto,
  ) {
    return this.exit(accountId, orderId, dto, 'FAULT_ONLY');
  }

  /**
   * Một đường bấm lấy về cho cả 2 nút. Một transaction, khoá ĐƠN (thứ tự ĐƠN → ĐỀ XUẤT add-on, như webhook tiền
   * add-on), `now` lấy SAU khi khoá:
   *  1. Đơn của khách (404 ORDER_NOT_FOUND) · IN_CARE + có careStartedAt (409 INVALID_STATE_TRANSITION) ·
   *     chưa bấm (409 EARLY_RETURN_ALREADY_REQUESTED) · chưa có lần vắng (409 RETURN_ABSENCE_PENDING).
   *  2. Ghi bù kỳ bỏ lỡ bộ quét chưa kịp ghi (cả hai nút) → số trả về khớp lúc chia thật.
   *  3. Cửa tại T = max(now, careStartedAt): `loadLaborFacts` (dòng phản ánh còn chờ coi như không lỗi).
   *  4. Cửa đóng: FAULT_ONLY → 409 PROVIDER_FAULT_NOT_SUPPORTED / NOT_REACHED; ANY → now ≥ hạn chăm thì
   *     409 CARE_ALREADY_DUE, còn lại lấy về thường. Lỗi → cả transaction huỷ (kể cả kỳ bỏ lỡ vừa ghi bù).
   *  5. Add-on: PAID mỗi cái đúng 1 quyết định (400 ADDON_DECISION_REQUIRED); CANCEL hoàn ngay (giá + 6%);
   *     PENDING / ACCEPTED → EXPIRED. Ghi serviceEndAt, returnDueAt = now + 24 giờ.
   *  6. Cửa mở: faultMissedDays = tổng ngày các kỳ bỏ lỡ nếu có lý do MISSED_REPORTS (ngược lại null);
   *     `markFaultExit` → fault_exit_at = T, vườn +1 bỏ đơn đúng 1 lần.
   * Sau commit: báo kỳ bỏ lỡ vừa ghi; qua cửa → PROVIDER_FAULT_TERMINATED (2 bên, metadata.reasons);
   * lấy về thường → EARLY_RETURN_REQUESTED (vườn).
   */
  private async exit(
    accountId: string,
    orderId: string,
    dto: RequestEarlyReturnDto,
    mode: 'ANY' | 'FAULT_ONLY',
  ) {
    const order = await this.getOrderAsCustomer(accountId, orderId);
    const decisions = dto.addonDecisions ?? [];
    let missedReports: ReportPeriodView[] = [];
    let requestNow = new Date();

    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
      const now = new Date();
      requestNow = now;
      const careStartedAt = locked.careStartedAt;
      if (locked.status !== 'IN_CARE' || !careStartedAt) {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      if (locked.serviceEndAt) {
        throw new ConflictException('EARLY_RETURN_ALREADY_REQUESTED');
      }
      if (locked.customerAbsentCount > 0) {
        throw new ConflictException('RETURN_ABSENCE_PENDING');
      }

      // Bộ quét mỗi phút có thể chưa kịp ghi kỳ vừa đóng → ghi bù trong cùng transaction (đơn đã khoá).
      missedReports = await recordClosedMisses(manager, locked, now);
      const serviceEndAt = new Date(
        Math.max(now.getTime(), careStartedAt.getTime()),
      );
      const facts = await loadLaborFacts(manager, locked, now, {
        assumeServiceEndAt: serviceEndAt,
        pendingAs: 'NOT_FAULT',
      });
      const monitored = hasMonitoringRules(locked.packageSnapshot);
      if (!facts.faultExit) {
        if (mode === 'FAULT_ONLY') {
          throw new ConflictException(
            monitored
              ? 'PROVIDER_FAULT_NOT_REACHED'
              : 'PROVIDER_FAULT_NOT_SUPPORTED',
          );
        }
        if (!locked.careDueAt || now.getTime() >= locked.careDueAt.getTime()) {
          throw new ConflictException('CARE_ALREADY_DUE');
        }
      }
      const missedByDoor = facts.reasons.includes('MISSED_REPORTS');
      const faultMissedDays = missedByDoor
        ? facts.orderGaps.reduce(
            (sum, gap) => sum + (gap.toDay ?? gap.fromDay) - gap.fromDay + 1,
            0,
          )
        : null;
      let missedRunDays = 0;
      if (monitored) {
        const submitted = await manager.find(CareReport, {
          where: { serviceOrderId: locked.id },
          select: { periodIndex: true },
        });
        missedRunDays = providerFaultStatus({
          durationDays: locked.durationDaysSnapshot,
          reportFrequencyDays: locked.reportFrequencySnapshot,
          careStartedAt,
          now,
          submittedPeriods: submitted.map((report) => report.periodIndex),
        }).missedRunDays;
      }

      const ended = await this.endCareEarly(
        manager,
        locked,
        careStartedAt,
        accountId,
        decisions,
        now,
        facts.faultExit
          ? {
              faultMissedDays,
              addonRefundReason: 'Khách huỷ khi lấy cây về vì vườn có lỗi',
              addonLedgerReason: 'khi lấy cây về vì vườn có lỗi',
            }
          : {
              faultMissedDays: null,
              addonRefundReason: 'Khách huỷ khi lấy cây về sớm',
              addonLedgerReason: 'khi lấy cây về sớm',
            },
      );
      let faultExitAt: Date | null = null;
      if (facts.faultExit) {
        locked.serviceEndAt = ended.serviceEndAt;
        await markFaultExit(manager, locked, ended.serviceEndAt);
        faultExitAt = ended.serviceEndAt;
      }
      return {
        ...ended,
        faultExit: facts.faultExit,
        reasons: facts.reasons,
        faultMissedDays,
        faultExitAt,
        missedRunDays,
        feedbackPeriods: [
          ...new Set(
            facts.plantGaps
              .filter((gap) => gap.withinRight)
              .map((gap) => gap.periodIndex),
          ),
        ].sort((x, y) => x - y),
      };
    });

    await notifyMissedReports(this.notifications, order, missedReports);
    if (result.faultExit) {
      await this.notifyFaultExit(order, result);
    } else {
      await this.notifications?.notifyOrderProviderSafe(order, {
        type: 'SYSTEM_ANNOUNCEMENT',
        title: `Khách lấy cây về sớm — đơn ${order.orderCode}`,
        body: `Khách đã yêu cầu lấy cây về sớm cho đơn ${order.orderCode}. Vui lòng liên hệ khách và chốt biên bản trả cây trước hạn 24 giờ.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata: {
          event: 'EARLY_RETURN_REQUESTED',
          orderId: order.id,
          orderCode: order.orderCode,
          returnDueAt: result.returnDueAt.toISOString(),
        },
      });
    }

    return {
      orderId: order.id,
      serviceEndAt: result.serviceEndAt,
      returnDueAt: result.returnDueAt,
      // Dựng từ đơn ĐÃ GHI → khớp khối `earlyReturn` của GET /orders/:orderId.
      earlyReturn: await buildEarlyReturnView(
        this.dataSource.manager,
        {
          ...order,
          serviceEndAt: result.serviceEndAt,
          returnDueAt: result.returnDueAt,
          faultMissedDays: result.faultMissedDays,
          faultExitAt: result.faultExitAt,
        },
        requestNow,
      ),
      refundedAddons: result.refundedAddons,
    };
  }

  // Báo 2 bên lần lấy về qua cửa "vườn có lỗi" — câu chữ theo lý do (bỏ báo cáo N ngày liền / phản ánh kỳ k).
  private async notifyFaultExit(
    order: ServiceOrder,
    result: {
      reasons: ExitReason[];
      missedRunDays: number;
      faultMissedDays: number | null;
      feedbackPeriods: number[];
      returnDueAt: Date;
    },
  ) {
    const why: string[] = [];
    if (result.reasons.includes('MISSED_REPORTS')) {
      why.push(`nhà vườn bỏ báo cáo ${result.missedRunDays} ngày liên tiếp`);
    }
    if (result.reasons.includes('CARE_FEEDBACK_FAULT')) {
      why.push(
        `phản ánh báo cáo kỳ ${result.feedbackPeriods.join(', ')} thành lỗi vườn`,
      );
    }
    const reasonText = why.join(' và ');
    const metadata = {
      event: 'PROVIDER_FAULT_TERMINATED',
      orderId: order.id,
      orderCode: order.orderCode,
      reasons: result.reasons,
      missedRunDays: result.missedRunDays,
      missedDaysDeducted: result.faultMissedDays ?? 0,
      returnDueAt: result.returnDueAt.toISOString(),
    };
    await this.notifications?.notifyOrderPartiesSafe(order, {
      customer: {
        type: 'SYSTEM_ANNOUNCEMENT',
        title: `Đã lấy cây về đơn ${order.orderCode} vì vườn có lỗi`,
        body: `Do ${reasonText}, lần lấy cây về của đơn ${order.orderCode} được tính là do vườn có lỗi. Vườn phải giao trả cây trong 24 giờ; khi đơn kết thúc bạn được hoàn tiền công các ngày chưa chăm và các ngày không được trả công, kèm phí lấy cây.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata,
      },
      provider: {
        type: 'SYSTEM_ANNOUNCEMENT',
        title: `Khách lấy cây về đơn ${order.orderCode} vì vườn có lỗi`,
        body: `Do ${reasonText}, khách đã lấy cây về đơn ${order.orderCode}. Vui lòng giao trả cây và chốt biên bản trước hạn 24 giờ. Vườn không được trả công các ngày bị gạch, mất phí lấy cây và bị ghi 1 lần bỏ đơn.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata,
      },
    });
  }

  /**
   * Phần chung của "lấy cây về thường" và "lấy cây về vì vườn có lỗi" — trong transaction, đơn ĐÃ KHOÁ và đã kiểm:
   * add-on (PAID mỗi cái đúng 1 quyết định Giữ/Huỷ; PENDING/ACCEPTED → EXPIRED lý do EARLY_RETURN), rồi ghi
   * serviceEndAt = max(now, careStartedAt), returnDueAt = now + 24 giờ, faultMissedDays.
   */
  private async endCareEarly(
    manager: EntityManager,
    locked: ServiceOrder,
    careStartedAt: Date,
    accountId: string,
    decisions: EarlyReturnAddonDecisionDto[],
    now: Date,
    opts: {
      faultMissedDays: number | null;
      addonRefundReason: string;
      addonLedgerReason: string;
    },
  ) {
    const open = await manager.find(AddonProposal, {
      where: {
        serviceOrderId: locked.id,
        status: In(['PENDING', 'ACCEPTED', 'PAID']),
      },
      // Khoá theo thứ tự id cố định → hai giao dịch cùng khoá nhiều đề xuất không deadlock.
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
    const paid = open.filter((p) => p.status === 'PAID');
    const decisionById = new Map(decisions.map((d) => [d.addonId, d]));
    const paidIds = new Set(paid.map((p) => p.id));
    if (
      decisionById.size !== decisions.length ||
      decisions.length !== paid.length ||
      decisions.some((d) => !paidIds.has(d.addonId))
    ) {
      throw new BadRequestException('ADDON_DECISION_REQUIRED');
    }

    for (const proposal of open) {
      if (proposal.status !== 'PAID') {
        await expireAddon(manager, proposal, 'EARLY_RETURN', now);
      }
    }
    const refundedAddons: RefundedAddonView[] = [];
    for (const proposal of paid) {
      if (decisionById.get(proposal.id)?.decision !== 'CANCEL') {
        continue;
      }
      await refundPaidAddon(manager, locked, proposal, now, {
        byAccountId: accountId,
        reason: opts.addonRefundReason,
        ledgerNote: `Khách huỷ add-on ${proposal.addonCode} của đơn ${locked.orderCode} ${opts.addonLedgerReason}: giá + phí 6%`,
      });
      refundedAddons.push({
        addonId: proposal.id,
        amount: (
          BigInt(proposal.price) + BigInt(proposal.customerFee)
        ).toString(),
      });
    }

    const serviceEndAt = new Date(
      Math.max(now.getTime(), careStartedAt.getTime()),
    );
    const returnDueAt = new Date(now.getTime() + EARLY_RETURN_DUE_MS);
    await manager.update(
      ServiceOrder,
      { id: locked.id },
      {
        serviceEndAt,
        returnDueAt,
        returnRemindedAt: null,
        faultMissedDays: opts.faultMissedDays,
      },
    );
    return { serviceEndAt, returnDueAt, refundedAddons };
  }

  /**
   * POST /orders/:orderId/return/reschedule — khách chọn giờ giao lại sau khi vườn báo vắng (chỉ 1 lần).
   * Một transaction, khoá ĐƠN:
   *  1. Đơn của khách; status IN_CARE và đã có lần vắng (khác → 409 RESCHEDULE_NOT_AVAILABLE).
   *  2. Đã chọn rồi / đã vắng 2 lần → 409 RESCHEDULE_ALREADY_USED;
   *     now + 3 giờ > báo vắng + 48 giờ (3 giờ cuối của khung, không còn giờ hợp lệ) → 409 RESCHEDULE_WINDOW_CLOSED.
   *  3. Giờ chọn ∈ [now + 3 giờ − 5 phút sai số, báo vắng + 48 giờ]: sớm hơn → 400 REDELIVERY_TOO_SOON;
   *     muộn hơn → 400 REDELIVERY_TOO_LATE. Sai số 5 phút: FE gửi đúng redeliveryEarliest lấy từ GET trước đó.
   *  `now` lấy SAU khi khoá đơn.
   *  4. Ghi redeliveryAt, returnDueAt = giờ chọn + 30 phút, returnRemindedAt = null (giữ returnLateAt: trễ
   *     đã ghi trước lần vắng vẫn tính).
   * Đơn mẫu: báo vắng 18:00 01/12, khách chọn 19:00 02/12 → hạn trả 19:30 02/12.
   */
  async reschedule(
    accountId: string,
    orderId: string,
    dto: RescheduleReturnDto,
  ) {
    const order = await this.getOrderAsCustomer(accountId, orderId);
    // DTO đã kiểm đúng dạng ISO kèm múi giờ; null ở đây chỉ khi gọi thẳng service.
    const chosen = parseIsoWithTz(dto.redeliveryAt);
    if (!chosen) {
      throw new BadRequestException('REDELIVERY_AT_INVALID');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
      const now = new Date();
      if (
        locked.status !== 'IN_CARE' ||
        locked.customerAbsentCount === 0 ||
        !locked.absentReportedAt
      ) {
        throw new ConflictException('RESCHEDULE_NOT_AVAILABLE');
      }
      if (
        locked.redeliveryAt ||
        locked.customerAbsentCount >= MAX_CUSTOMER_ABSENCES
      ) {
        throw new ConflictException('RESCHEDULE_ALREADY_USED');
      }
      if (
        now.getTime() >
        locked.absentReportedAt.getTime() + RESCHEDULE_WINDOW_MS
      ) {
        throw new ConflictException('RESCHEDULE_WINDOW_CLOSED');
      }
      const { earliest, latest } = redeliveryWindow(
        locked.absentReportedAt,
        now,
      );
      // 3 giờ cuối của khung 48 giờ: không còn giờ nào hợp lệ để chọn.
      if (earliest.getTime() > latest.getTime()) {
        throw new ConflictException('RESCHEDULE_WINDOW_CLOSED');
      }
      if (
        chosen.getTime() <
        earliest.getTime() - REDELIVERY_LEAD_TOLERANCE_MS
      ) {
        throw new BadRequestException('REDELIVERY_TOO_SOON');
      }
      if (chosen.getTime() > latest.getTime()) {
        throw new BadRequestException('REDELIVERY_TOO_LATE');
      }

      const returnDueAt = new Date(chosen.getTime() + REDELIVERY_GRACE_MS);
      await manager.update(
        ServiceOrder,
        { id: locked.id },
        { redeliveryAt: chosen, returnDueAt, returnRemindedAt: null },
      );
      return { redeliveryAt: chosen, returnDueAt };
    });

    await this.notifications?.notifyOrderProviderSafe(order, {
      type: 'SYSTEM_ANNOUNCEMENT',
      title: `Khách đã chọn lại giờ giao — đơn ${order.orderCode}`,
      body: `Khách đã chọn giờ giao lại cây cho đơn ${order.orderCode}. Vui lòng trả cây đúng giờ hẹn (chốt biên bản trong 30 phút sau giờ hẹn).`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        event: 'REDELIVERY_SCHEDULED',
        orderId: order.id,
        orderCode: order.orderCode,
        redeliveryAt: result.redeliveryAt.toISOString(),
        returnDueAt: result.returnDueAt.toISOString(),
      },
    });

    return {
      orderId: order.id,
      redeliveryAt: result.redeliveryAt,
      returnDueAt: result.returnDueAt,
    };
  }

  // Đơn của khách đang đăng nhập — người ngoài → 404, chống IDOR.
  private async getOrderAsCustomer(accountId: string, orderId: string) {
    const customer = await this.customerRepo.findOne({ where: { accountId } });
    if (!customer) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    const order = await this.orderRepo.findOne({
      where: { id: orderId, customerId: customer.id },
    });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    return order;
  }
}
