import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { formatVnd } from '../notifications/notification.constants';
import { NotificationsService } from '../notifications/notifications.service';
import { Disbursement } from '../payments/entities/disbursement.entity';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { escrowBalance } from '../payments/escrow-balance';
import {
  createCustomerDisbursement,
  writeLedgerEntries,
} from '../payments/settle-order';
import { OpenPickupFeeComplaintDto } from './dto/open-pickup-fee-complaint.dto';
import { QueryPickupFeeComplaintDto } from './dto/query-pickup-fee-complaint.dto';
import {
  type PickupFeeComplaintDecision,
  ResolvePickupFeeComplaintDto,
} from './dto/resolve-pickup-fee-complaint.dto';
import { AssessmentPhoto } from './entities/assessment-photo.entity';
import { Handover } from './entities/handover.entity';
import { HandoverCancelPhoto } from './entities/handover-cancel-photo.entity';
import { InitialPhoto } from './entities/initial-photo.entity';
import { PickupFeeComplaint } from './entities/pickup-fee-complaint.entity';
import { Plant } from './entities/plant.entity';
import { PlantAssessment } from './entities/plant-assessment.entity';
import { ServiceOrder } from './entities/service-order.entity';
import { OrderCancelService } from './order-cancel.service';
import { OrderStateService } from './order-state.service';
import { photoDistanceM } from './pickup-presence';

/**
 * Tiền đi đâu sau khi Admin phán:
 *   REFUNDED      — phí lấy cây đã chuyển sang lệnh hoàn khách;
 *   PROVIDER_KEEPS — vườn giữ, lệnh chi hết bị giữ;
 *   MANUAL        — khách đúng nhưng ngân hàng báo đã chuyển cho vườn từ trước → Admin thu lại / hoàn khách bằng tay.
 */
export type PickupFeeMoneyOutcome = 'REFUNDED' | 'PROVIDER_KEEPS' | 'MANUAL';

export interface PickupFeeComplaintView {
  status: PickupFeeComplaint['status'] | null;
  // Hạn khiếu nại; sau mốc này khách không mở được nữa.
  dueAt: Date;
  canOpen: boolean;
  reason: string | null;
  photoUrls: string[];
  createdAt: Date | null;
  resolutionNote: string | null;
  resolvedAt: Date | null;
}

/**
 * Khối khiếu nại phí lấy cây cho màn chi tiết đơn (khách và vườn). Đơn không thuộc diện khiếu nại → null.
 * `canOpen` dùng đúng các điều kiện của route mở khiếu nại nên nút hiện ra là bấm được.
 */
export async function loadPickupFeeComplaintView(
  manager: EntityManager,
  order: Pick<ServiceOrder, 'id' | 'pickupFeeComplaintDueAt'>,
  now: Date,
  role: 'CUSTOMER' | 'PROVIDER',
): Promise<PickupFeeComplaintView | null> {
  const dueAt = order.pickupFeeComplaintDueAt;
  if (!dueAt) return null;
  const complaint = await manager.findOne(PickupFeeComplaint, {
    where: { serviceOrderId: order.id },
  });
  const payout = complaint
    ? null
    : await manager.findOne(Disbursement, {
        where: { serviceOrderId: order.id, type: 'PAYOUT' },
      });
  const isCustomer = role === 'CUSTOMER';
  return {
    status: complaint?.status ?? null,
    dueAt,
    canOpen:
      isCustomer &&
      !complaint &&
      payout?.status === 'PENDING' &&
      now.getTime() < dueAt.getTime(),
    // Lời và ảnh khách gửi chỉ để khách và Admin xem; vườn đọc trạng thái + kết luận.
    reason: isCustomer ? (complaint?.reason ?? null) : null,
    photoUrls: isCustomer ? (complaint?.photoUrls ?? []) : [],
    createdAt: complaint?.createdAt ?? null,
    resolutionNote: complaint?.resolutionNote ?? null,
    resolvedAt: complaint?.resolvedAt ?? null,
  };
}

/**
 * Khách khiếu nại việc vườn giữ phí lấy cây ở đơn đã huỷ (chốt 28/12/2026). Mở khiếu nại → lệnh chi cho vườn bị giữ;
 * Admin so ảnh khách lúc đặt đơn với ảnh vườn chụp rồi phán. Đơn vẫn CANCELLED suốt quá trình.
 * Thứ tự khoá: đơn → khiếu nại → lệnh chi. Nút "Đã chuyển" chỉ khoá lệnh chi → không khoá chéo.
 * Webhook tiền ra khoá lệnh chi rồi mới ghi giao dịch gắn đơn: trùng đúng lúc thì Postgres huỷ một bên, SePay gửi lại.
 * Đơn mẫu, khách đúng: khách nhận thêm 60.000 (tổng 484.000), vườn 0, +1 lần bỏ đơn.
 */
@Injectable()
export class PickupFeeComplaintService {
  constructor(
    @InjectRepository(PickupFeeComplaint)
    private readonly complaintRepo: Repository<PickupFeeComplaint>,
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    private readonly dataSource: DataSource,
    private readonly orderState: OrderStateService,
    private readonly orderCancel: OrderCancelService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /** POST /orders/:orderId/pickup-fee-complaint — khách mở khiếu nại, mỗi đơn một lần, trong hạn. */
  async open(
    accountId: string,
    orderId: string,
    dto: OpenPickupFeeComplaintDto,
  ) {
    const customer = await this.customerRepo.findOne({ where: { accountId } });
    const order = customer
      ? await this.orderRepo.findOne({
          where: { id: orderId, customerId: customer.id },
        })
      : null;
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }

    const view = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      // Khoá đơn: hai lần bấm cùng lúc thì lần sau thấy khiếu nại đã có.
      const locked = await this.orderState.lock(manager, order.id);
      if (
        !locked ||
        locked.status !== 'CANCELLED' ||
        !locked.pickupFeeComplaintDueAt
      ) {
        throw new ConflictException('COMPLAINT_NOT_ALLOWED');
      }
      const existed = await manager.exists(PickupFeeComplaint, {
        where: { serviceOrderId: locked.id },
      });
      if (existed) {
        throw new ConflictException('COMPLAINT_ALREADY_EXISTS');
      }
      if (now.getTime() >= locked.pickupFeeComplaintDueAt.getTime()) {
        throw new ConflictException('COMPLAINT_WINDOW_CLOSED');
      }
      const payout = await this.lockPayout(manager, locked.id);
      // Phí lấy cây 0đ → không có lệnh chi, không có gì để khiếu nại.
      if (!payout) {
        throw new ConflictException('COMPLAINT_NOT_ALLOWED');
      }
      if (payout.status !== 'PENDING') {
        throw new ConflictException('PICKUP_FEE_ALREADY_PAID');
      }
      await manager.save(
        manager.create(PickupFeeComplaint, {
          serviceOrderId: locked.id,
          customerId: locked.customerId,
          reason: dto.reason,
          photoUrls: dto.photoUrls ?? [],
          status: 'OPEN' as const,
        }),
      );
      payout.holdReason = 'PICKUP_FEE_COMPLAINT';
      await manager.save(payout);
      return loadPickupFeeComplaintView(manager, locked, now, 'CUSTOMER');
    });

    const metadata = {
      event: 'PICKUP_FEE_COMPLAINT_OPENED',
      orderId: order.id,
      orderCode: order.orderCode,
    };
    await this.notifications?.notifyOrderProviderSafe(order, {
      type: 'SYSTEM_ANNOUNCEMENT',
      title: `Khách khiếu nại phí lấy cây đơn ${order.orderCode}`,
      body: `Khách khiếu nại việc bạn giữ phí lấy cây đơn ${order.orderCode}. Khoản này tạm giữ tới khi quản trị viên xem ảnh và kết luận.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata,
    });
    await this.notifications?.notifyAdminsSafe({
      type: 'SYSTEM_ANNOUNCEMENT',
      title: `Khiếu nại phí lấy cây đơn ${order.orderCode}`,
      body: `Khách khiếu nại đơn ${order.orderCode}: ${dto.reason}`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata,
    });
    return view;
  }

  /** GET /admin/pickup-fee-complaints — cũ nhất lên đầu để không ai chờ quá lâu. */
  async list(query: QueryPickupFeeComplaintDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const [rows, total] = await this.complaintRepo.findAndCount({
      where: query.status ? { status: query.status } : {},
      relations: {
        serviceOrder: { provider: true },
        customer: { account: true },
      },
      order: { createdAt: 'ASC', id: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    const paidOrderIds = new Set(
      rows.length
        ? (
            await this.dataSource.manager.find(Disbursement, {
              where: {
                serviceOrderId: In(rows.map((row) => row.serviceOrderId)),
                type: 'PAYOUT',
                status: 'PAID',
              },
              select: { id: true, serviceOrderId: true },
            })
          ).map((payout) => payout.serviceOrderId)
        : [],
    );
    return {
      // KHÔNG spread hồ sơ / Account (passwordHash, SĐT, STK) — chỉ field Admin cần.
      data: rows.map((row) => ({
        id: row.id,
        orderId: row.serviceOrderId,
        orderCode: row.serviceOrder.orderCode,
        cancelCode: row.serviceOrder.cancelCode,
        customerName: row.customer?.account?.fullName ?? null,
        providerName: row.serviceOrder.provider?.displayName ?? null,
        pickupFee: row.serviceOrder.pickupFeeSnapshot,
        status: row.status,
        // Khách đúng mà tiền đã chuyển cho vườn: Admin phải thu lại / hoàn khách bằng tay.
        needsManualRefund:
          row.status === 'UPHELD' && paidOrderIds.has(row.serviceOrderId),
        createdAt: row.createdAt,
        resolvedAt: row.resolvedAt,
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * GET /admin/pickup-fee-complaints/:id — hồ sơ để so ảnh: từng cây có ảnh khách lúc đặt đơn cạnh MỌI lần vườn chấm
   * (mới nhất trước, kèm khoảng cách tới nhà khách), ảnh vườn gửi lúc huỷ, giờ hẹn và giờ vườn mở phiên.
   */
  async get(complaintId: string) {
    const complaint = await this.complaintRepo.findOne({
      where: { id: complaintId },
      relations: {
        serviceOrder: { provider: true },
        customer: { account: true },
      },
    });
    if (!complaint) {
      throw new NotFoundException('COMPLAINT_NOT_FOUND');
    }
    const order = complaint.serviceOrder;
    const manager = this.dataSource.manager;
    const plants = await manager.find(Plant, {
      where: { serviceOrderId: order.id },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    const initialPhotos = plants.length
      ? await manager.find(InitialPhoto, {
          where: { plantId: In(plants.map((plant) => plant.id)) },
          order: { createdAt: 'ASC' },
        })
      : [];
    // Đơn huỷ ở chặng nhận cây chỉ có một phiên IN.
    const handover = await manager.findOne(Handover, {
      where: { serviceOrderId: order.id, handoverType: 'IN' },
      order: { createdAt: 'DESC' },
    });
    const assessments = handover
      ? await manager.find(PlantAssessment, {
          where: { handoverId: handover.id },
          order: { createdAt: 'DESC' },
        })
      : [];
    const assessmentPhotos = assessments.length
      ? await manager.find(AssessmentPhoto, {
          where: { assessmentId: In(assessments.map((row) => row.id)) },
          order: { createdAt: 'ASC' },
        })
      : [];
    const cancelPhotos = handover
      ? await manager.find(HandoverCancelPhoto, {
          where: { handoverId: handover.id },
          order: { createdAt: 'ASC' },
        })
      : [];
    const payout = await manager.findOne(Disbursement, {
      where: { serviceOrderId: order.id, type: 'PAYOUT' },
    });
    return {
      id: complaint.id,
      status: complaint.status,
      reason: complaint.reason,
      photoUrls: complaint.photoUrls,
      createdAt: complaint.createdAt,
      dueAt: order.pickupFeeComplaintDueAt,
      resolutionNote: complaint.resolutionNote,
      resolvedAt: complaint.resolvedAt,
      order: {
        id: order.id,
        orderCode: order.orderCode,
        cancelCode: order.cancelCode,
        cancelReason: order.cancelReason,
        cancelledAt: order.cancelledAt,
        scheduledPickupAt: order.scheduledPickupAt,
        pickupAddress: order.pickupAddress,
        pickupGpsLat: order.pickupGpsLat,
        pickupGpsLng: order.pickupGpsLng,
      },
      customer: {
        id: complaint.customerId,
        fullName: complaint.customer?.account?.fullName ?? null,
      },
      provider: {
        id: order.providerId,
        displayName: order.provider?.displayName ?? null,
        cancelledOrderCount: order.provider?.cancelledOrderCount ?? 0,
      },
      payout: payout
        ? {
            id: payout.id,
            amount: payout.amount,
            status: payout.status,
            holdReason: payout.holdReason,
            eligibleAt: payout.eligibleAt,
            paidAt: payout.paidAt,
          }
        : null,
      handoverStartedAt: handover?.createdAt ?? null,
      cancelPhotos: cancelPhotos.map((photo) => ({
        photoUrl: photo.photoUrl,
        gpsLat: photo.gpsLat,
        gpsLng: photo.gpsLng,
        distanceM: photo.distanceM,
        createdAt: photo.createdAt,
      })),
      plants: plants.map((plant) => ({
        plantId: plant.id,
        name: plant.name,
        speciesName: plant.speciesName,
        handoverDecision: plant.handoverDecision,
        rejectReason: plant.rejectReason,
        riskParts: plant.riskParts,
        customerPhotos: initialPhotos
          .filter((photo) => photo.plantId === plant.id)
          .map((photo) => ({
            photoUrl: photo.photoUrl,
            caption: photo.caption,
          })),
        assessments: assessments
          .filter((row) => row.plantId === plant.id)
          .map((row) => ({
            id: row.id,
            assessedAt: row.createdAt,
            leafCondition: row.leafCondition,
            stemCondition: row.stemCondition,
            rootCondition: row.rootCondition,
            riskParts: row.riskParts,
            rejectReason: row.rejectReason,
            note: row.note,
            photos: assessmentPhotos
              .filter((photo) => photo.assessmentId === row.id)
              .map((photo) => ({
                photoUrl: photo.photoUrl,
                caption: photo.caption,
                evidenceType: photo.evidenceType,
                gpsLat: photo.gpsLat,
                gpsLng: photo.gpsLng,
                distanceM: photoDistanceM(photo, order),
              })),
          })),
      })),
    };
  }

  /** POST /admin/pickup-fee-complaints/:id/resolve — phán một lần, một transaction với việc chuyển tiền. */
  async resolve(
    adminAccountId: string,
    complaintId: string,
    dto: ResolvePickupFeeComplaintDto,
  ) {
    const found = await this.complaintRepo.findOne({
      where: { id: complaintId },
    });
    if (!found) {
      throw new NotFoundException('COMPLAINT_NOT_FOUND');
    }

    const { order, moneyOutcome, amount } = await this.dataSource.transaction(
      async (manager) => {
        const now = new Date();
        const locked = await this.orderState.lock(
          manager,
          found.serviceOrderId,
        );
        const complaint = await manager.findOne(PickupFeeComplaint, {
          where: { id: complaintId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked || !complaint) {
          throw new NotFoundException('COMPLAINT_NOT_FOUND');
        }
        // Hai Admin bấm cùng lúc: người sau thấy khiếu nại đã phán.
        if (complaint.status !== 'OPEN') {
          throw new ConflictException('COMPLAINT_ALREADY_RESOLVED');
        }
        const payout = await this.lockPayout(manager, locked.id);
        complaint.status = dto.decision;
        complaint.resolutionNote = dto.note;
        complaint.resolvedByAccountId = adminAccountId;
        complaint.resolvedAt = now;
        await manager.save(complaint);
        const outcome = await this.applyMoney(
          manager,
          locked,
          payout,
          dto.decision,
          now,
        );
        if (dto.decision === 'UPHELD') {
          await this.orderCancel.countProviderCancel(
            manager,
            locked.providerId,
          );
        }
        return {
          order: locked,
          moneyOutcome: outcome,
          amount: payout?.amount ?? '0',
        };
      },
    );

    await this.notifyResolved(order, dto, moneyOutcome, amount);
    return {
      id: complaintId,
      status: dto.decision,
      moneyOutcome,
      amount,
    };
  }

  /**
   * Chuyển tiền theo kết luận. Lúc huỷ đơn sổ đã ghi PAYOUT −60.000 (số dư 0), nên khách đúng thì ghi dòng ĐẢO
   * PAYOUT +60.000 rồi REFUND −60.000 → số dư lại về 0, tổng REFUND của đơn = 484.000. Sổ chỉ thêm dòng, không sửa.
   */
  private async applyMoney(
    manager: EntityManager,
    order: ServiceOrder,
    payout: Disbursement | null,
    decision: PickupFeeComplaintDecision,
    now: Date,
  ): Promise<PickupFeeMoneyOutcome> {
    if (!payout) return 'MANUAL';
    payout.holdReason = null;
    if (decision === 'REJECTED') {
      await manager.save(payout);
      return 'PROVIDER_KEEPS';
    }
    if (payout.status !== 'PENDING') {
      // Ngân hàng báo đã chuyển trong lúc giữ: tiền không còn ở nền tảng → không ghi sổ khống.
      await manager.save(payout);
      return 'MANUAL';
    }
    payout.status = 'CANCELLED';
    await manager.save(payout);
    const fee = BigInt(payout.amount);
    await writeLedgerEntries(
      manager,
      order.id,
      'ORDER',
      await escrowBalance(manager, order.id, 'ORDER'),
      [
        {
          type: 'PAYOUT',
          amount: -fee,
          note: `Đảo phí lấy cây trả vườn của đơn ${order.orderCode}: Admin phán khách khiếu nại đúng`,
        },
        {
          type: 'REFUND',
          amount: fee,
          note: `Hoàn khách phí lấy cây đơn ${order.orderCode} sau khiếu nại`,
        },
      ],
    );
    await manager.update(
      PaymentComponent,
      { serviceOrderId: order.id, componentType: 'PICKUP_FEE' },
      { status: 'REFUNDED' },
    );
    await createCustomerDisbursement(manager, order, 'REFUND', fee, now);
    return 'REFUNDED';
  }

  // Khoá dòng lệnh chi trả vườn của đơn — cùng khoá với nút "Đã chuyển" và webhook tiền ra.
  private lockPayout(
    manager: EntityManager,
    orderId: string,
  ): Promise<Disbursement | null> {
    return manager.findOne(Disbursement, {
      where: { serviceOrderId: orderId, type: 'PAYOUT' },
      lock: { mode: 'pessimistic_write' },
    });
  }

  private async notifyResolved(
    order: ServiceOrder,
    dto: ResolvePickupFeeComplaintDto,
    moneyOutcome: PickupFeeMoneyOutcome,
    amount: string,
  ): Promise<void> {
    const money = `${formatVnd(amount)}đ`;
    const upheld = dto.decision === 'UPHELD';
    const base = {
      type: 'SYSTEM_ANNOUNCEMENT' as const,
      title: `Kết quả khiếu nại phí lấy cây đơn ${order.orderCode}`,
      refEntity: 'ORDER' as const,
      refId: order.id,
      metadata: {
        event: 'PICKUP_FEE_COMPLAINT_RESOLVED',
        orderId: order.id,
        orderCode: order.orderCode,
        decision: dto.decision,
        moneyOutcome,
      },
    };
    await this.notifications?.notifyOrderPartiesSafe(order, {
      customer: {
        ...base,
        body: upheld
          ? `Khiếu nại của bạn được chấp nhận. ${
              moneyOutcome === 'MANUAL'
                ? `Phí lấy cây ${money} đã lỡ chuyển cho nhà vườn, quản trị viên sẽ liên hệ để xử lý khoản này.`
                : `Bạn được hoàn thêm phí lấy cây ${money}.`
            } Lý do: ${dto.note}`
          : `Khiếu nại không được chấp nhận, nhà vườn giữ phí lấy cây ${money}. Lý do: ${dto.note}`,
      },
      provider: {
        ...base,
        body: upheld
          ? `Khiếu nại của khách được chấp nhận. ${
              moneyOutcome === 'MANUAL'
                ? `Phí lấy cây ${money} đã chuyển cho bạn, quản trị viên sẽ liên hệ để thu lại.`
                : `Bạn không được giữ phí lấy cây ${money}.`
            } Bạn bị tính 1 lần bỏ đơn. Lý do: ${dto.note}`
          : `Khiếu nại của khách không được chấp nhận. Bạn giữ phí lấy cây ${money}. Lý do: ${dto.note}`,
      },
    });
  }
}
