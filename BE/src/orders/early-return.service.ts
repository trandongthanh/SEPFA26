import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { parseIsoWithTz } from '../common/iso-datetime';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { expireAddon } from './addon-expiry';
import { refundPaidAddon } from './addon-refund';
import { buildEarlyReturnView } from './early-return-view';
import { RequestEarlyReturnDto } from './dto/request-early-return.dto';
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
   * POST /orders/:orderId/early-return — khách bấm "lấy cây về sớm" (không rút lại được).
   * Một transaction, khoá ĐƠN rồi mới khoá các ĐỀ XUẤT add-on (cùng thứ tự webhook tiền add-on):
   *  1. Đơn của khách (không phải → 404 ORDER_NOT_FOUND); status IN_CARE (khác → 409 INVALID_STATE_TRANSITION).
   *  2. serviceEndAt đã có → 409 EARLY_RETURN_ALREADY_REQUESTED; now ≥ careDueAt → 409 CARE_ALREADY_DUE;
   *     đã có lần báo vắng → 409 RETURN_ABSENCE_PENDING (khách phải chọn lại giờ giao).
   *  3. Add-on PAID (chưa DONE): mỗi cái đúng 1 quyết định; thiếu / trùng / addonId lạ → 400 ADDON_DECISION_REQUIRED.
   *  4. Add-on PENDING / ACCEPTED → EXPIRED lý do EARLY_RETURN.
   *  5. CANCEL → hoàn ngay (giá + 6%); KEEP → giữ PAID (vườn làm nốt; chưa xong lúc return/start thì tự hoàn).
   *  6. Ghi serviceEndAt = max(now, careStartedAt), returnDueAt = now + 24 giờ, returnRemindedAt = null.
   * `now` lấy SAU khi khoá đơn (chờ khoá lâu cũng không dùng mốc cũ); max(...) chống lệch đồng hồ vài ms giữa
   * máy chủ và DB làm serviceEndAt < careStartedAt (earlyReturnRefundForOrder sẽ ném RangeError lúc chia tiền).
   * Đơn mẫu: bấm 14:00 10/12 → hạn vườn trả 14:00 11/12; add-on "Thay giá thể" 100.000 chọn Huỷ → hoàn 106.000.
   */
  async request(
    accountId: string,
    orderId: string,
    dto: RequestEarlyReturnDto,
  ) {
    const order = await this.getOrderAsCustomer(accountId, orderId);
    const decisions = dto.addonDecisions ?? [];

    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
      const now = new Date();
      if (
        locked.status !== 'IN_CARE' ||
        !locked.careStartedAt ||
        !locked.careDueAt
      ) {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      if (locked.serviceEndAt) {
        throw new ConflictException('EARLY_RETURN_ALREADY_REQUESTED');
      }
      if (now.getTime() >= locked.careDueAt.getTime()) {
        throw new ConflictException('CARE_ALREADY_DUE');
      }
      if (locked.customerAbsentCount > 0) {
        throw new ConflictException('RETURN_ABSENCE_PENDING');
      }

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
          reason: 'Khách huỷ khi lấy cây về sớm',
          ledgerNote: `Khách huỷ add-on ${proposal.addonCode} của đơn ${locked.orderCode} khi lấy cây về sớm: giá + phí 6%`,
        });
        refundedAddons.push({
          addonId: proposal.id,
          amount: (
            BigInt(proposal.price) + BigInt(proposal.customerFee)
          ).toString(),
        });
      }

      const serviceEndAt = new Date(
        Math.max(now.getTime(), locked.careStartedAt.getTime()),
      );
      const returnDueAt = new Date(now.getTime() + EARLY_RETURN_DUE_MS);
      await manager.update(
        ServiceOrder,
        { id: locked.id },
        { serviceEndAt, returnDueAt, returnRemindedAt: null },
      );
      return { serviceEndAt, returnDueAt, refundedAddons };
    });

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

    return {
      orderId: order.id,
      serviceEndAt: result.serviceEndAt,
      returnDueAt: result.returnDueAt,
      earlyReturn: await buildEarlyReturnView(this.dataSource.manager, {
        ...order,
        serviceEndAt: result.serviceEndAt,
      }),
      refundedAddons: result.refundedAddons,
    };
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
