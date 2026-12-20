import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import type { ReportPeriodView } from '../care-reports/report-windows';
import { CryptoService } from '../crypto/crypto.service';
import { NotificationsService } from '../notifications/notifications.service';
import { disburseHoldMs, settleOrder } from '../payments/settle-order';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { expireAddon } from './addon-expiry';
import { refundPaidAddon } from './addon-refund';
import { AbandonOrderDto } from './dto/abandon-order.dto';
import { QueryAbandonReviewDto } from './dto/query-abandon-review.dto';
import { buildSettlementPreview } from './early-return-view';
import { AddonProposal } from './entities/addon-proposal.entity';
import { HandoverCancelPhoto } from './entities/handover-cancel-photo.entity';
import { Handover } from './entities/handover.entity';
import { ServiceOrder } from './entities/service-order.entity';
import { OrderStateService } from './order-state.service';
import { type BecameFaultExit, notifyBecameFaultExit } from './fault-exit';
import { notifyMissedReports, recordClosedMisses } from './report-misses';
import { PLANT_HOLD_MS, canAbandon } from './return-deadlines';
import { buildReturnSchedule } from './return-schedule-view';

// Lý do ghi vào add-on được hoàn lúc Admin chốt bỏ cây (khách đọc được ở danh sách add-on).
const ABANDON_ADDON_REFUND_REASON = 'Admin chốt khách bỏ cây';

/**
 * Admin chốt "khách bỏ cây" + vườn ghi "khách đã tới lấy cây".
 * Khoá cứng ở canAbandon (return-deadlines.ts): vắng 2 lần, hoặc vắng 1 lần + quá 48 giờ chưa chọn giờ giao lại.
 * Chia tiền qua settleOrder như một đơn hoàn tất (đơn khách đã bấm lấy sớm thì tự cộng phần công chưa dùng).
 * Đơn mẫu 2 cây × 200.000, phí lấy cây 60.000 (sổ đơn 484.000), khai giá 300.000, bảo đảm 3.400.000:
 *   đơn thường bỏ cây            → khách 0       · vườn 412.000 · nền tảng 72.000
 *   đơn lấy sớm ngày 10/30 bỏ cây → khách 282.667 · vườn 177.333 · nền tảng 24.000
 *   cả hai: khai giá 300.000 trả khách, bảo đảm 3.400.000 trả vườn → ba sổ về 0; vườn giữ cây 14 ngày.
 * Thông báo: type SYSTEM_ANNOUNCEMENT + metadata.event.
 */
@Injectable()
export class OrderAbandonService {
  constructor(
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(Handover)
    private readonly handoverRepo: Repository<Handover>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    private readonly dataSource: DataSource,
    private readonly orderState: OrderStateService,
    private readonly config: ConfigService,
    private readonly crypto: CryptoService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * GET /admin/orders/abandon-reviews — danh sách đơn chờ Admin xét bỏ cây.
   * Lọc: abandonReviewAt IS NOT NULL, abandonedAt IS NULL, status IN_CARE; vào danh sách lâu nhất lên đầu;
   * phân trang page/limit → { data, total, page, limit }.
   * `canAbandon` tính tại lúc gọi (cùng hàm khoá cứng với nút bấm thật).
   */
  async listReviews(query: QueryAbandonReviewDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const now = new Date();
    const [orders, total] = await this.orderRepo
      .createQueryBuilder('o')
      .leftJoinAndSelect('o.customer', 'customer')
      .leftJoinAndSelect('customer.account', 'customerAccount')
      .leftJoinAndSelect('o.provider', 'provider')
      .where('o.abandonReviewAt IS NOT NULL')
      .andWhere('o.abandonedAt IS NULL')
      .andWhere('o.status = :status', { status: 'IN_CARE' })
      .orderBy('o.abandonReviewAt', 'ASC')
      .addOrderBy('o.id', 'ASC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return {
      data: orders.map((order) => ({
        orderId: order.id,
        orderCode: order.orderCode,
        isEarlyReturn: order.serviceEndAt !== null,
        // KHÔNG spread hồ sơ / Account (passwordHash, CCCD, STK) — chỉ field Admin cần để gọi khách.
        customer: {
          fullName: order.customer?.account?.fullName ?? null,
          phone: this.safeDecrypt(order.customer?.account?.phone),
        },
        provider: { displayName: order.provider?.displayName ?? null },
        absentCount: order.customerAbsentCount,
        absentReportedAt: order.absentReportedAt,
        redeliveryAt: order.redeliveryAt,
        abandonReviewAt: order.abandonReviewAt,
        canAbandon: canAbandon(order, now),
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * GET /admin/orders/:orderId/abandon-review — hồ sơ xét bỏ cây: đơn + các phiên trả bị huỷ vì khách vắng
   * (cancel_reason_code CUSTOMER_ABSENT: ảnh, GPS, khoảng cách, ghi chú) + canAbandon + số tiền dự kiến mỗi bên.
   * Đơn không có → 404 ORDER_NOT_FOUND. Mở được với mọi đơn (kể cả đơn đã chốt) để Admin xem lại hồ sơ;
   * `canAbandon` chỉ true khi bấm thật sẽ qua (IN_CARE, chưa chốt, đủ khoá cứng).
   * `absences[].reportedAt` = lúc vườn báo vắng = created_at của ảnh vắng SỚM NHẤT của phiên đó
   * (handover_cancel_photos chỉ thêm, không sửa → mốc bất biến; ảnh lưu cùng transaction với việc huỷ phiên).
   * Phiên không có ảnh (dữ liệu cũ) → lấy tạm handovers.updated_at. Danh sách xếp theo mốc này, cũ nhất trước.
   * `settlementPreview` null khi đơn không còn tiền chờ chia (đã COMPLETED) hoặc sổ lệch.
   */
  async getReview(orderId: string) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId },
      relations: {
        customer: { account: true },
        provider: { account: true },
      },
    });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    const now = new Date();
    const absentHandovers = await this.handoverRepo.find({
      where: {
        serviceOrderId: order.id,
        handoverType: 'OUT',
        status: 'CANCELLED',
        cancelReasonCode: 'CUSTOMER_ABSENT',
      },
      order: { updatedAt: 'ASC' },
    });
    const photos =
      absentHandovers.length > 0
        ? await this.dataSource.manager.find(HandoverCancelPhoto, {
            where: {
              handoverId: In(absentHandovers.map((handover) => handover.id)),
            },
            order: { createdAt: 'ASC' },
          })
        : [];
    const settlementPreview = await buildSettlementPreview(
      this.dataSource.manager,
      order,
      now,
    );
    return {
      order: {
        id: order.id,
        orderCode: order.orderCode,
        status: order.status,
        isEarlyReturn: order.serviceEndAt !== null,
        plantCount: order.plantCount,
        durationDays: order.durationDaysSnapshot,
        pickupAddress: order.pickupAddress,
        careStartedAt: order.careStartedAt,
        careDueAt: order.careDueAt,
        serviceEndAt: order.serviceEndAt,
        abandonReviewAt: order.abandonReviewAt,
        abandonedAt: order.abandonedAt,
        abandonNote: order.abandonNote,
        plantHoldUntil: order.plantHoldUntil,
        plantsCollectedAt: order.plantsCollectedAt,
      },
      // KHÔNG spread hồ sơ / Account (passwordHash, CCCD, STK) — chỉ field Admin cần để gọi xác minh.
      customer: {
        id: order.customerId,
        fullName: order.customer?.account?.fullName ?? null,
        phone: this.safeDecrypt(order.customer?.account?.phone),
      },
      provider: {
        id: order.providerId,
        displayName: order.provider?.displayName ?? null,
        phone: this.safeDecrypt(order.provider?.account?.phone),
      },
      absences: absentHandovers
        .map((handover) => {
          // `photos` đã xếp created_at tăng dần → ảnh đầu tiên của phiên là ảnh sớm nhất.
          const own = photos.filter(
            (photo) => photo.handoverId === handover.id,
          );
          return {
            handoverId: handover.id,
            reportedAt: own[0]?.createdAt ?? handover.updatedAt,
            note: handover.note,
            photos: own.map((photo) => ({
              photoUrl: photo.photoUrl,
              gpsLat: photo.gpsLat,
              gpsLng: photo.gpsLng,
              distanceM: photo.distanceM,
            })),
          };
        })
        .sort((a, b) => a.reportedAt.getTime() - b.reportedAt.getTime()),
      redeliveryAt: order.redeliveryAt,
      returnSchedule: buildReturnSchedule(order, 'ADMIN', now),
      settlementPreview,
      canAbandon:
        order.status === 'IN_CARE' &&
        order.abandonedAt === null &&
        canAbandon(order, now),
    };
  }

  /**
   * POST /admin/orders/:orderId/abandon — Admin chốt "khách bỏ cây". Một transaction, khoá ĐƠN rồi khoá ĐỀ XUẤT:
   *  1. Đơn không có → 404 ORDER_NOT_FOUND; status khác IN_CARE → 409 INVALID_STATE_TRANSITION.
   *  2. Đã chốt rồi hoặc !canAbandon(order, now) → 409 ABANDON_NOT_ALLOWED.
   *  3. Add-on còn dở: PENDING / ACCEPTED → EXPIRED (ORDER_RETURNING); PAID chưa làm → hoàn trọn cho khách
   *     (refundPaidAddon, người hoàn = Admin) — vườn không được tính công việc chưa làm.
   *  3b. Kỳ báo cáo đã đóng chưa nộp (đơn có bản chụp gói) → ghi bỏ lỡ ngay (report-misses.ts).
   *  4. IN_CARE → COMPLETED; ghi abandonedAt = now, abandonedByAccountId, abandonNote, plantHoldUntil = now + 14 ngày,
   *     returnDueAt = null (hết đồng hồ hạn trả).
   *  5. settleOrder — chia tiền như đơn xong (tự cộng phần công chưa dùng nếu khách đã bấm lấy sớm).
   *     Lỗi bất kỳ bước nào → cả transaction huỷ, đơn vẫn IN_CARE.
   *  6. Sau commit: báo khách + vườn (metadata.event ORDER_ABANDONED).
   * Đơn mẫu thường: vườn 412.000 · nền tảng 72.000; đơn lấy sớm ngày 10/30: khách 282.667 · vườn 177.333 · nền tảng 24.000.
   * Khách không mở tranh chấp được nữa (đơn đã COMPLETED); cây hỏng trong 14 ngày giữ là rủi ro của khách.
   */
  async abandon(adminAccountId: string, orderId: string, dto: AbandonOrderDto) {
    let missedReports: ReportPeriodView[] = [];
    let missedOrder: ServiceOrder | null = null;
    // Lúc chia vừa ghi lần lấy về thành "qua cửa" → báo hai bên sau commit.
    let faultExitNotice: { order: ServiceOrder; info: BecameFaultExit } | null =
      null;
    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, orderId);
      if (!locked) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
      if (locked.status !== 'IN_CARE') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      const now = new Date();
      if (locked.abandonedAt !== null || !canAbandon(locked, now)) {
        throw new ConflictException('ABANDON_NOT_ALLOWED');
      }

      // Thứ tự khoá: đơn → đề xuất (cùng thứ tự webhook tiền add-on) nên tiền add-on về cùng lúc phải chờ.
      // Nhiều đề xuất thì khoá theo id tăng dần — thứ tự cố định để hai transaction không khoá chéo nhau.
      const openAddons = await manager.find(AddonProposal, {
        where: {
          serviceOrderId: locked.id,
          status: In(['PENDING', 'ACCEPTED', 'PAID']),
        },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      for (const proposal of openAddons) {
        if (proposal.status === 'PAID') {
          await refundPaidAddon(manager, locked, proposal, now, {
            byAccountId: adminAccountId,
            reason: ABANDON_ADDON_REFUND_REASON,
            ledgerNote: `Hoàn add-on ${proposal.addonCode} chưa làm của đơn ${locked.orderCode} (Admin chốt khách bỏ cây): giá + phí 6%`,
          });
        } else {
          await expireAddon(manager, proposal, 'ORDER_RETURNING', now);
        }
      }

      // Kỳ báo cáo đã đóng mà chưa nộp → ghi bỏ lỡ ngay (đơn sắp rời IN_CARE, bộ quét không quét nữa).
      // Kỳ còn mở lúc chốt → lịch hiện CANCELLED (ORDER_ENDED), không tính bỏ lỡ.
      missedReports = await recordClosedMisses(manager, locked, now);
      missedOrder = locked;

      const plantHoldUntil = new Date(now.getTime() + PLANT_HOLD_MS);
      locked.abandonedAt = now;
      locked.abandonedByAccountId = adminAccountId;
      locked.abandonNote = dto.note;
      locked.plantHoldUntil = plantHoldUntil;
      locked.returnDueAt = null;
      // apply kiểm bảng chuyển (IN_CARE → COMPLETED) rồi lưu đơn kèm các cột vừa gán — một lần ghi.
      const completed = await this.orderState.apply(
        manager,
        locked,
        'COMPLETED',
      );
      const { becameFaultExit } = await settleOrder(
        manager,
        completed,
        now,
        disburseHoldMs(this.config),
      );
      faultExitNotice = becameFaultExit
        ? { order: completed, info: becameFaultExit }
        : null;
      return {
        orderId: completed.id,
        orderCode: completed.orderCode,
        customerId: completed.customerId,
        providerId: completed.providerId,
        status: completed.status,
        abandonedAt: now,
        plantHoldUntil,
      };
    });

    if (missedOrder) {
      await notifyMissedReports(this.notifications, missedOrder, missedReports);
    }
    const notice = faultExitNotice as {
      order: ServiceOrder;
      info: BecameFaultExit;
    } | null;
    if (notice) {
      await notifyBecameFaultExit(
        this.notifications,
        notice.order,
        notice.info,
      );
    }
    const metadata = {
      event: 'ORDER_ABANDONED',
      orderId: result.orderId,
      orderCode: result.orderCode,
      plantHoldUntil: result.plantHoldUntil.toISOString(),
    };
    await this.notifications?.notifyOrderPartiesSafe(
      { customerId: result.customerId, providerId: result.providerId },
      {
        customer: {
          type: 'SYSTEM_ANNOUNCEMENT',
          title: `Đơn ${result.orderCode} đã được chốt là khách không nhận lại cây`,
          body: `Quản trị viên đã chốt đơn ${result.orderCode} là khách không nhận lại cây. Đơn đã hoàn tất và tiền đã được chia. Nhà vườn giữ cây cho anh/chị trong 14 ngày, vui lòng liên hệ nhà vườn để tới lấy cây.`,
          refEntity: 'ORDER',
          refId: result.orderId,
          metadata,
        },
        provider: {
          type: 'SYSTEM_ANNOUNCEMENT',
          title: `Đơn ${result.orderCode} đã được chốt là khách không nhận lại cây`,
          body: `Quản trị viên đã chốt đơn ${result.orderCode} là khách không nhận lại cây. Đơn đã hoàn tất, hệ thống đã tạo lệnh giải ngân theo lịch đối soát. Vui lòng giữ cây cho khách trong 14 ngày và bấm "Khách đã lấy cây" khi khách tới nhận.`,
          refEntity: 'ORDER',
          refId: result.orderId,
          metadata,
        },
      },
    );
    return {
      orderId: result.orderId,
      status: result.status,
      abandonedAt: result.abandonedAt,
      plantHoldUntil: result.plantHoldUntil,
    };
  }

  /**
   * POST /orders/:orderId/plants-collected — vườn ghi "khách đã tới lấy cây" cho đơn bỏ cây.
   * Đơn của vườn (không phải → 404 ORDER_NOT_FOUND, chống IDOR); abandonedAt null → 409 NOT_ABANDONED;
   * plantsCollectedAt đã có → 409 ALREADY_COLLECTED. Ghi plantsCollectedAt = now (khoá ĐƠN nên bấm đúp chỉ ghi 1 lần).
   * Quá plantHoldUntil vẫn bấm được (khách tới muộn mà vườn còn giữ cây). Không chặn vườn đã bị tước APPROVED:
   * đây chỉ là ghi nhận việc trả cây của đơn đã xong, không mở việc mới.
   */
  async markPlantsCollected(accountId: string, orderId: string) {
    const provider = await this.providerRepo.findOne({ where: { accountId } });
    if (!provider) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    return this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, orderId);
      if (!locked || locked.providerId !== provider.id) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
      if (locked.abandonedAt === null) {
        throw new ConflictException('NOT_ABANDONED');
      }
      if (locked.plantsCollectedAt !== null) {
        throw new ConflictException('ALREADY_COLLECTED');
      }
      const now = new Date();
      locked.plantsCollectedAt = now;
      await manager.save(locked);
      return { orderId: locked.id, plantsCollectedAt: now };
    });
  }

  // Giải mã SĐT. Dữ liệu seed cũ có thể còn là bản rõ → decrypt ném lỗi; khi đó trả nguyên giá trị
  // (cùng cách với orders.service.ts) thay vì làm hỏng cả màn Admin.
  private safeDecrypt(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
      return this.crypto.decrypt(value);
    } catch {
      return value;
    }
  }
}
