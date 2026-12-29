import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { hasFeedbackAwaitingReply } from '../care-reports/care-report-feedbacks.service';
import { CareReport } from '../care-reports/entities/care-report.entity';
import type { ReportPeriodView } from '../care-reports/report-windows';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { formatVnd } from '../notifications/notification.constants';
import { NotificationsService } from '../notifications/notifications.service';
import { refundCancelledOrder } from '../payments/cancel-order-refund';
import { loadCustomerSettlement } from '../payments/customer-settlement';
import { SecurityDeposit } from '../payments/entities/security-deposit.entity';
import { disburseHoldMs, settleOrder } from '../payments/settle-order';
import { agreedServiceTotal } from '../payments/settlement';
import type { PartCondition } from '../care-reports/care-report.constants';
import { hasMonitoringRules } from '../providers/care-plan';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { canServeAcceptedOrders } from '../providers/provider-access';
import {
  closeAddonsForCancel,
  closeAddonsForRejectedPlants,
  closeAddonsForReturn,
} from './addon-expiry';
import { refundPaidAddon } from './addon-refund';
import {
  CANCEL_LABELS,
  type CancelledBy,
  distanceToPickupMeters,
  handoverConfirmDueAt,
  isPastDue,
  noShowAutoCancelAt,
  noShowFrom,
} from './cancel-rules';
import { compensationCapFor } from './compensation-cap';
import {
  allPlantsRejected,
  checkAssessment,
  everyRejectHasEvidence,
  type RejectReason,
  type RiskPart,
} from './handover-assessment.rules';
import { AssessPlantDto } from './dto/assess-plant.dto';
import { AssessReturnPlantDto } from './dto/assess-return-plant.dto';
import {
  CancelHandoverDto,
  type HandoverCancelPhotoDto,
} from './dto/cancel-handover.dto';
import { CancelReturnDto } from './dto/cancel-return.dto';
import { ConfirmHandoverDto } from './dto/confirm-handover.dto';
import { DeclineHandoverDto } from './dto/decline-handover.dto';
import { AddonProposal } from './entities/addon-proposal.entity';
import { AgreementSignature } from './entities/agreement-signature.entity';
import { AssessmentPhoto } from './entities/assessment-photo.entity';
import { Handover } from './entities/handover.entity';
import { HandoverCancelPhoto } from './entities/handover-cancel-photo.entity';
import { HandoverObjectionPhoto } from './entities/handover-objection-photo.entity';
import { Plant } from './entities/plant.entity';
import { PlantAssessment } from './entities/plant-assessment.entity';
import { ServiceAgreement } from './entities/service-agreement.entity';

import { ServiceOrder } from './entities/service-order.entity';
import { notifyBecameFaultExit } from './fault-exit';
import {
  finalReportPending,
  notifyMissedReports,
  recordClosedMisses,
} from './report-misses';
import { generateSecurityDepositCode } from './order-code';
import { loadSessionPhotos, OrderCancelService } from './order-cancel.service';
import { OrderStateService } from './order-state.service';
import { assertTransition } from './order-status';
import {
  handoverOpenBeforeMs,
  handoverOpenFrom,
  hasPhotoAtPickup,
  photoDistanceM,
  pickupFeeComplaintMs,
  pickupPhotoMaxDistanceM,
} from './pickup-presence';
import {
  ABSENCE_MAX_DISTANCE_M,
  canReportSecondAbsence,
  formatVnHourDay,
  hasPhotoWithin,
  MAX_CUSTOMER_ABSENCES,
  RESCHEDULE_WINDOW_MS,
  rescheduleChooseBy,
} from './return-deadlines';

// Hạn khách xác nhận đã nhận LẠI cây (chặng trả cây): 48 giờ, quá hạn bộ quét tự hoàn tất đơn.
// Hạn khách trả lời biên bản NHẬN cây là 2 giờ (handoverConfirmDueAt ở cancel-rules.ts).
const RETURN_CONFIRM_WINDOW_MS = 48 * 60 * 60 * 1000;

// Vườn có 2 giờ kể từ lúc khách đồng ý biên bản để nộp tiền bảo đảm; quá hạn thì bộ quét huỷ đơn.
export const SECURITY_DEPOSIT_WINDOW_MS = 2 * 60 * 60 * 1000;
const DEPOSIT_CODE_MAX_RETRY = 3;

/**
 * Các endpoint bàn giao nhận cây (PAID → IN_CARE): giá tạm khóa lúc ký online, giá CHÍNH THỨC
 * (giá gói × số cây vườn nhận) chốt lúc vườn chốt biên bản. Thứ tự tại chỗ: vườn khám, chọn cây →
 * khách đồng ý (có thể kèm phản đối) → vườn nộp tiền bảo đảm → tiền về (webhook SePay) → IN_CARE.
 * Hai lối huỷ tại chỗ: khách không giao cây (decline), vườn không nộp tiền bảo đảm (cancel / quá 2 giờ).
 * Nguồn thiết kế: docs/sequence-diagrams/orders-handover.md.
 */
@Injectable()
export class HandoverService {
  constructor(
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(Plant)
    private readonly plantRepo: Repository<Plant>,
    @InjectRepository(Handover)
    private readonly handoverRepo: Repository<Handover>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    private readonly dataSource: DataSource,
    private readonly orderState: OrderStateService,
    private readonly orderCancel: OrderCancelService,
    private readonly config: ConfigService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * POST /orders/:id/handover/start — provider mở phiên bàn giao
   * (PAID → HANDOVER_IN_PROGRESS). Khóa dòng đơn + re-check trong transaction:
   * bấm 2 lần cùng lúc chỉ 1 phiên được mở.
   * Chỉ mở được từ giờ hẹn − 3 giờ (HANDOVER_OPEN_BEFORE_MINUTES): mở sớm hơn thì vườn ngồi nhà cũng từ chối cây
   * được để giữ phí lấy cây, và khách mất quyền huỷ miễn phí khi còn trong hạn.
   */
  async startHandover(accountId: string, orderId: string) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (order.status !== 'PAID') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    assertTransition(order.status, 'HANDOVER_IN_PROGRESS');

    const result = await this.dataSource.transaction(async (manager) => {
      const paid = await this.orderState.lock(manager, order.id);
      if (!paid || paid.status !== 'PAID') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      const now = new Date();
      this.assertBeforeNoShowCutoff(paid, now);
      const openFrom = handoverOpenFrom(
        paid.scheduledPickupAt,
        handoverOpenBeforeMs(this.config),
      );
      if (now.getTime() < openFrom.getTime()) {
        throw new ConflictException('HANDOVER_TOO_EARLY');
      }
      const locked = await this.orderState.apply(
        manager,
        paid,
        'HANDOVER_IN_PROGRESS',
      );
      const handover = await manager.save(
        manager.create(Handover, {
          serviceOrderId: order.id,
          handoverType: 'IN' as const,
          status: 'IN_PROGRESS' as const,
        }),
      );
      return { handoverId: handover.id, status: locked.status };
    });

    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'HANDOVER_STARTED',
      title: 'Nhà vườn bắt đầu nhận cây',
      body: `Nhà vườn đã mở phiên bàn giao nhận cây cho đơn ${order.orderCode}.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        handoverId: result.handoverId,
      },
    });
    return result;
  }

  /**
   * POST /orders/:id/handover/plants/:plantId/assess — thẩm định TỪNG cây.
   * Append-only: re-assess trước complete tạo bản ghi MỚI, plant lấy quyết định
   * mới nhất, chuỗi bằng chứng cũ giữ nguyên. Vườn chỉ nhận / nhận kèm cờ rủi ro /
   * từ chối — không sửa giá công (chăm thêm thì đề xuất add-on).
   */
  async assessPlant(
    accountId: string,
    orderId: string,
    plantId: string,
    dto: AssessPlantDto,
  ) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (order.status !== 'HANDOVER_IN_PROGRESS') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    const plant = await this.plantRepo.findOne({
      where: { id: plantId, serviceOrderId: order.id },
    });
    if (!plant) {
      throw new NotFoundException('PLANT_NOT_FOUND');
    }
    // D9: cờ isHighRisk phải khớp decision — chống lệch bằng chứng trách nhiệm
    // (ACCEPT_HIGH_RISK mà cờ false, hoặc ngược lại).
    if ((dto.decision === 'ACCEPT_HIGH_RISK') !== dto.isHighRisk) {
      throw new BadRequestException('HIGH_RISK_FLAG_MISMATCH');
    }
    const sheet = assessmentSheetOf(order, dto);
    const handover = await this.getActiveHandover(order.id);

    const result = await this.dataSource.transaction(async (manager) => {
      // Khoá đơn trước khi ghi: không ghi kết quả khám vào đơn đã chốt / đã huỷ, và kiểm hạn 24 giờ sau khoá.
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked || locked.status !== 'HANDOVER_IN_PROGRESS') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      this.assertBeforeNoShowCutoff(locked, new Date());
      const assessment = await manager.save(
        manager.create(PlantAssessment, {
          plantId: plant.id,
          handoverId: handover.id,
          assessorId: accountId,
          checklist: sheet.checklist,
          note: dto.note ?? null,
          leafCondition: sheet.leafCondition,
          stemCondition: sheet.stemCondition,
          rootCondition: sheet.rootCondition,
          riskParts: sheet.riskParts.length > 0 ? sheet.riskParts : null,
          rejectReason: sheet.rejectReason,
        }),
      );
      await manager.save(
        dto.photos.map((photo) =>
          manager.create(AssessmentPhoto, {
            assessmentId: assessment.id,
            photoUrl: photo.photoUrl,
            caption: photo.caption ?? null,
            evidenceType: photo.evidenceType ?? null,
            gpsLat: photo.gpsLat !== undefined ? String(photo.gpsLat) : null,
            gpsLng: photo.gpsLng !== undefined ? String(photo.gpsLng) : null,
          }),
        ),
      );
      plant.handoverDecision = dto.decision;
      plant.isHighRisk = dto.isHighRisk;
      plant.riskParts = sheet.riskParts;
      // Ghi cùng lúc với quyết định: chấm lại sang Nhận thì lý do từ chối về null.
      plant.rejectReason = sheet.rejectReason;
      await manager.save(plant);
      return { assessmentId: assessment.id, decision: dto.decision };
    });
    return result;
  }

  /**
   * POST /orders/:id/handover/complete — chốt thẩm định
   * (→ HANDOVER_AWAITING_CONFIRM). Giá công chốt = giá đã ký (provisionalTotal) × số cây được nhận
   * / tổng số cây, server tự tính (vườn không sửa giá lúc này; giá gói đã khoá từ 01/12/2026, công thức vẫn đúng
   * cho đơn cũ từng đổi giá). Mỗi cây được nhận có mức đền: có khai giá = giá khai,
   * không khai = 2 × giá gói; tổng mức đền = tiền bảo đảm vườn sẽ phải nộp.
   * Đơn mẫu 2 cây × 200.000, cây A khai 3.000.000, cây B không khai: finalTotal 400.000,
   * mức đền 3.000.000 + 400.000 → securityDepositAmount 3.400.000.
   * REJECT toàn bộ thì không cho complete — ép đường cancel để logic tiền hủy nằm 1 chỗ.
   * Không ảnh khám nào chụp gần điểm lấy cây thì VẪN gửi được (khách có thể ghim sai chỗ), nhưng vườn mất quyền giữ
   * phí lấy cây nếu khách không giao cây / im lặng (OrderCancelService.declineRefund); `pickupPresenceVerified` = false.
   * Khách có 2 giờ trả lời, tính từ giờ hẹn nếu vườn gửi trước giờ hẹn.
   * Đề xuất add-on còn chờ trả lời gắn với cây bị REJECT → đóng (EXPIRED / PLANT_REJECTED) cùng transaction;
   * từ lúc này vườn không đề xuất thêm được (khách đang xem đúng bộ đề xuất đi kèm biên bản).
   */
  async completeHandover(accountId: string, orderId: string) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (order.status !== 'HANDOVER_IN_PROGRESS') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    assertTransition(order.status, 'HANDOVER_AWAITING_CONFIRM');

    const plants = await this.plantRepo.find({
      where: { serviceOrderId: order.id },
    });
    if (plants.some((plant) => plant.handoverDecision === null)) {
      throw new BadRequestException('UNASSESSED_PLANTS');
    }
    const keptPlants = plants.filter(
      (plant) => plant.handoverDecision !== 'REJECT',
    );
    if (keptPlants.length === 0) {
      // Không còn gì để chăm — vườn HUỶ đơn tại cửa: PLANTS_REJECTED (đủ bằng chứng) hoặc PROVIDER_CANNOT_SERVE.
      throw new BadRequestException('ALL_PLANTS_REJECTED');
    }
    // Mức đền tính theo giá gói (basePrice); giá công tính theo giá ĐÃ KÝ (provisionalTotal) chia đều theo cây.
    // Giá gói đã khoá từ 01/12/2026 (vườn không đổi giá lúc Nhận đơn nữa) nên hai giá này trùng nhau với đơn mới;
    // công thức vẫn giữ để đúng cho đơn cũ từng đổi giá (đơn cũ hạ giá mà tính theo giá gói thì finalTotal >
    // số khách đã trả → RangeError lúc chia tiền; đơn cũ tăng giá thì hoàn nhầm phần tăng).
    const basePrice = BigInt(order.basePriceSnapshot);
    const finalTotal = agreedServiceTotal(
      BigInt(order.provisionalTotal),
      keptPlants.length,
      plants.length,
    ).toString();
    const handover = await this.getActiveHandover(order.id);

    const result = await this.dataSource.transaction(async (manager) => {
      const open = await this.orderState.lock(manager, order.id);
      if (!open || open.status !== 'HANDOVER_IN_PROGRESS') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      this.assertBeforeNoShowCutoff(open, new Date());
      const refundOnDecline = await this.orderCancel.declineRefund(
        manager,
        open,
        handover.id,
      );
      const locked = await this.orderState.apply(
        manager,
        open,
        'HANDOVER_AWAITING_CONFIRM',
      );
      // Đề xuất add-on gắn cây bị từ chối: cây ở lại nhà khách → đóng (đơn đã khoá ở trên, rồi mới khoá đề xuất).
      await closeAddonsForRejectedPlants(
        manager,
        order.id,
        plants
          .filter((plant) => plant.handoverDecision === 'REJECT')
          .map((plant) => plant.id),
        new Date(),
      );
      // Mức đền cho MỌI cây được nhận: có khai giá = giá khai, không khai = 2 × giá gói.
      // (isValueDeclared mà thiếu declaredValue là dữ liệu cũ — coi như không khai.)
      let securityDepositAmount = 0n;
      for (const plant of keptPlants) {
        const cap = compensationCapFor(plant, basePrice);
        plant.protectionCap = cap.toString();
        securityDepositAmount += cap;
      }
      await manager.save(keptPlants);

      const customerConfirmDueAt = handoverConfirmDueAt(
        new Date(),
        open.scheduledPickupAt,
      );
      await manager.update(Handover, handover.id, {
        status: 'AWAITING_CUSTOMER',
        customerConfirmDueAt,
      });
      locked.finalTotal = finalTotal;
      await manager.save(locked);
      return {
        finalTotal,
        customerConfirmDueAt,
        // false = không ảnh khám nào gần nhà khách: khách không giao cây thì vườn không giữ được phí lấy cây.
        pickupPresenceVerified: refundOnDecline === 'KEEP_PICKUP_FEE',
        // Tổng mức đền các cây được nhận = tiền bảo đảm vườn phải nộp.
        securityDepositAmount: securityDepositAmount.toString(),
        plants: keptPlants.map((plant) => ({
          plantId: plant.id,
          compensationCap: plant.protectionCap,
        })),
      };
    });

    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'HANDOVER_AWAITING_CONFIRM',
      title: 'Biên bản nhận cây đã sẵn sàng',
      body: `Nhà vườn đã chốt biên bản nhận cây cho đơn ${order.orderCode}. Vui lòng kiểm tra và trả lời trước ${formatVnHourDay(result.customerConfirmDueAt)}.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        customerConfirmDueAt: result.customerConfirmDueAt.toISOString(),
        finalTotal: result.finalTotal,
      },
    });
    return result;
  }

  /**
   * POST /orders/:id/handover/confirm — khách đồng ý biên bản nhận cây (có thể kèm ý kiến phản đối + ảnh).
   * Đơn GIỮ NGUYÊN HANDOVER_AWAITING_CONFIRM; phiên nhận cây sang AWAITING_DEPOSIT và sinh khoản tiền bảo đảm
   * vườn phải nộp trong 2 giờ = tổng mức đền các cây được nhận (đơn mẫu 3.000.000 + 400.000 = 3.400.000).
   * Tiền bảo đảm về (webhook SePay) thì đơn mới sang IN_CARE và mới bắt đầu tính ngày chăm.
   * Chữ ký giai đoạn HANDOVER của khách vẫn ghi ở đây. KHÔNG đụng sổ đơn.
   * Bấm lần 2 → 409 (phiên không còn AWAITING_CUSTOMER).
   */
  async confirmHandover(
    accountId: string,
    orderId: string,
    dto: ConfirmHandoverDto,
    ip: string | undefined,
  ) {
    const order = await this.getOrderAsCustomer(accountId, orderId);
    if (order.status !== 'HANDOVER_AWAITING_CONFIRM') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      // Khoá dòng đơn + kiểm lại: bấm đúp / khách bấm "không giao cây" cùng lúc chỉ một bên thắng.
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked || locked.status !== 'HANDOVER_AWAITING_CONFIRM') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      const handover = await manager.findOne(Handover, {
        where: {
          serviceOrderId: order.id,
          handoverType: 'IN',
          status: 'AWAITING_CUSTOMER',
        },
      });
      if (!handover) {
        // Khách đã đồng ý rồi (phiên đang AWAITING_DEPOSIT).
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      const now = new Date();
      // Quá 2 giờ kể từ lúc vườn chốt biên bản (hoặc từ giờ hẹn nếu chốt sớm; bộ quét chưa kịp huỷ đơn) → không trả lời được nữa.
      if (isPastDue(handover.customerConfirmDueAt, now)) {
        throw new ConflictException('ORDER_DEADLINE_PASSED');
      }

      // Khách giữ lại cây gắn cờ rủi ro (17/12/2026) — làm TRƯỚC khi tính tiền bảo đảm để số bảo đảm tự giảm.
      const plants = await manager.find(Plant, {
        where: { serviceOrderId: order.id },
      });
      const withdrawnPlantIds = await withdrawFlaggedPlants(
        manager,
        locked,
        plants,
        dto.keepPlantIds ?? [],
        now,
      );

      // Chữ ký giai đoạn HANDOVER — cùng bảng chữ ký online, phase khác.
      const agreement = await manager.findOne(ServiceAgreement, {
        where: { serviceOrderId: order.id },
      });
      if (!agreement) {
        throw new InternalServerErrorException('AGREEMENT_NOT_FOUND');
      }
      await manager.save(
        manager.create(AgreementSignature, {
          agreementId: agreement.id,
          signerId: accountId,
          signerRole: 'CUSTOMER' as const,
          signPhase: 'HANDOVER' as const,
          signedAt: now,
          signatureHash: createHash('sha256')
            .update(
              `${agreement.id}|${accountId}|HANDOVER|${now.toISOString()}`,
            )
            .digest('hex'),
          ipAddress: ip ?? null,
        }),
      );

      // Ý kiến phản đối + ảnh của khách: khoá cùng biên bản, làm bằng chứng lúc tranh chấp.
      const objectionPhotos = dto.objectionPhotos ?? [];
      if (objectionPhotos.length > 0) {
        await manager.save(
          objectionPhotos.map((photo) =>
            manager.create(HandoverObjectionPhoto, {
              handoverId: handover.id,
              photoUrl: photo.photoUrl,
              caption: photo.caption || null,
            }),
          ),
        );
      }

      // Tiền bảo đảm = Σ mức đền (protection_cap đã ghi lúc vườn chốt biên bản) của cây được nhận
      // (cây khách vừa giữ lại đã thành REJECT ở trên → không tính).
      const amount = plants
        .filter(
          (plant) =>
            plant.handoverDecision !== null &&
            plant.handoverDecision !== 'REJECT',
        )
        .reduce((sum, plant) => sum + BigInt(plant.protectionCap ?? '0'), 0n);
      const dueAt = new Date(now.getTime() + SECURITY_DEPOSIT_WINDOW_MS);
      const deposit = await manager.save(
        manager.create(SecurityDeposit, {
          serviceOrderId: order.id,
          providerId: order.providerId,
          amount: amount.toString(),
          depositCode: await this.newDepositCode(manager),
          dueAt,
          status: 'PENDING' as const,
        }),
      );

      await manager.update(Handover, handover.id, {
        status: 'AWAITING_DEPOSIT',
        customerObjectionNote: dto.objectionNote || null,
      });
      return {
        status: locked.status,
        handoverStatus: 'AWAITING_DEPOSIT' as const,
        finalTotal: locked.finalTotal,
        securityDepositAmount: deposit.amount,
        depositDueAt: deposit.dueAt,
        // Cây gắn cờ khách giữ lại (không giao cho vườn); [] nếu không giữ cây nào.
        withdrawnPlantIds,
      };
    });

    const withdrawnNote =
      result.withdrawnPlantIds.length > 0
        ? ` Khách giữ lại ${result.withdrawnPlantIds.length} cây gắn cờ rủi ro, tiền bảo đảm đã tính trên số cây còn lại.`
        : '';
    await this.notifications?.notifyOrderProviderSafe(order, {
      type: 'HANDOVER_CONFIRMED',
      title: 'Khách hàng đã đồng ý biên bản nhận cây',
      body: `Khách hàng đã ký biên bản nhận cây đơn ${order.orderCode}. Vui lòng nộp tiền bảo đảm ${formatVnd(result.securityDepositAmount)}đ trong vòng 2 giờ.${withdrawnNote}`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        securityDepositAmount: result.securityDepositAmount,
        depositDueAt: result.depositDueAt.toISOString(),
        withdrawnPlantIds: result.withdrawnPlantIds,
        finalTotal: result.finalTotal,
      },
    });
    return result;
  }

  /**
   * POST /orders/:id/handover/decline — khách KHÔNG giao cây sau khi xem biên bản (phiên đang
   * AWAITING_CUSTOMER, vườn chưa nộp gì). Đơn → CANCELLED. Vườn đã mất công tới nơi nên giữ phí lấy cây;
   * khách nhận lại giá gói + 6%; nền tảng không thu. Đơn mẫu: khách 424.000, vườn 60.000.
   * Mọi cây đều gắn cờ rủi ro cũng tính như vậy (28/12/2026, thay BR-191): vườn đã tới và chịu nhận, khách đổi ý.
   * Khách thấy vườn gắn cờ khống thì khiếu nại (pickup-fee-complaint.service.ts). Response có `cancelCode`.
   * Khách đã đồng ý biên bản rồi (phiên AWAITING_DEPOSIT) → 409, vì khách đã ký.
   */
  async declineHandover(
    accountId: string,
    orderId: string,
    dto: DeclineHandoverDto,
  ) {
    const order = await this.getOrderAsCustomer(accountId, orderId);
    if (order.status !== 'HANDOVER_AWAITING_CONFIRM') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    assertTransition(order.status, 'CANCELLED');

    let keepsPickupFee = true;
    const result = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked || locked.status !== 'HANDOVER_AWAITING_CONFIRM') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      // Quá 2 giờ trả lời biên bản → 409; bộ quét sẽ huỷ đơn với cùng cách chia tiền.
      const pending = await manager.findOne(Handover, {
        where: {
          serviceOrderId: order.id,
          handoverType: 'IN',
          status: 'AWAITING_CUSTOMER',
        },
      });
      if (pending && isPastDue(pending.customerConfirmDueAt, now)) {
        throw new ConflictException('ORDER_DEADLINE_PASSED');
      }
      // Khách đã đồng ý biên bản (phiên AWAITING_DEPOSIT) → không còn phiên chờ khách trả lời.
      if (!pending) {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      const refund = await this.orderCancel.declineRefund(
        manager,
        locked,
        pending.id,
      );
      const { customerRefund, declaredReturn } =
        await this.orderCancel.closeOrder(manager, locked, {
          by: 'CUSTOMER',
          code: 'CUSTOMER_DECLINED',
          reason: dto.reason,
          refund,
          countsAgainstProvider: false,
          now,
        });
      keepsPickupFee = refund === 'KEEP_PICKUP_FEE';
      // Route của KHÁCH: chỉ trả số khách nhận lại, không trả phần của vườn.
      return {
        status: locked.status,
        refundAmount: customerRefund.toString(),
        // Tiền bảo đảm khai giá khách đã nộp, trả lại đủ (đơn không có khoản này → "0").
        declaredDepositReturned: declaredReturn.toString(),
        cancelCode: 'CUSTOMER_DECLINED' as const,
      };
    });

    await this.notifications?.notifyOrderProviderSafe(order, {
      type: 'ORDER_CANCELLED',
      title: `Đơn ${order.orderCode} đã bị huỷ`,
      body: `Khách hàng từ chối giao cây sau khi xem biên bản bàn giao đơn ${order.orderCode}. ${keepsPickupFee ? 'Bạn giữ phí lấy cây.' : 'Không ảnh khám nào chụp gần nhà khách nên bạn không giữ được phí lấy cây.'} Lý do: ${dto.reason}.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        cancelCode: result.cancelCode,
        reason: dto.reason,
      },
    });
    return result;
  }

  /**
   * Vườn từ chối hết cây vì cây (chốt 28/12/2026) — gọi trong transaction, đơn đã khoá. Đơn mẫu: khách 424.000,
   * vườn 60.000, không tính bỏ đơn. Thứ tự kiểm: phiên còn mở → chưa quá hạn → mọi cây REJECT → bằng chứng → vị trí.
   */
  private async rejectAllPlants(
    manager: EntityManager,
    locked: ServiceOrder,
    handover: Handover,
    dto: CancelHandoverDto,
    now: Date,
  ): Promise<void> {
    // Đã chốt biên bản = vườn đã nhận ít nhất 1 cây.
    if (handover.status !== 'IN_PROGRESS') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    this.assertBeforeNoShowCutoff(locked, now);
    const plants = await manager.find(Plant, {
      where: { serviceOrderId: locked.id },
    });
    if (!allPlantsRejected(plants)) {
      throw new ConflictException('PLANTS_NOT_ALL_REJECTED');
    }
    if (!everyRejectHasEvidence(plants)) {
      throw new BadRequestException('REJECT_EVIDENCE_REQUIRED');
    }
    const photos = dto.photos ?? [];
    const maxDistanceM = pickupPhotoMaxDistanceM(this.config);
    if (
      maxDistanceM > 0 &&
      !hasPhotoAtPickup(
        [...photos, ...(await loadSessionPhotos(manager, handover.id))],
        locked,
        maxDistanceM,
      )
    ) {
      throw new BadRequestException('PICKUP_GPS_TOO_FAR');
    }
    await this.saveCancelPhotos(manager, handover.id, locked, photos);
    await this.orderCancel.closeOrder(manager, locked, {
      by: 'PROVIDER',
      code: 'PLANTS_REJECTED',
      reason: dto.reason,
      refund: 'KEEP_PICKUP_FEE',
      countsAgainstProvider: false,
      now,
    });
  }

  /** Lưu ảnh vườn gửi lúc huỷ tại cửa, kèm khoảng cách tới điểm lấy cây (ảnh không có vị trí → null). */
  private async saveCancelPhotos(
    manager: EntityManager,
    handoverId: string,
    order: ServiceOrder,
    photos: HandoverCancelPhotoDto[],
  ): Promise<void> {
    if (photos.length === 0) return;
    await manager.save(
      photos.map((photo) =>
        manager.create(HandoverCancelPhoto, {
          handoverId,
          photoUrl: photo.photoUrl,
          gpsLat: photo.gpsLat?.toString() ?? null,
          gpsLng: photo.gpsLng?.toString() ?? null,
          distanceM: photoDistanceM(photo, order),
        }),
      ),
    );
  }

  /**
   * POST /orders/:id/handover/cancel — vườn huỷ ở chặng nhận cây. Bốn trường hợp theo phiên nhận cây:
   *   1. Phiên AWAITING_DEPOSIT (khách đã đồng ý biên bản, vườn không nộp được tiền bảo đảm): như cũ —
   *      lỗi của vườn, khách nhận lại 100% kể cả phí lấy cây. Không cần `reasonCode`.
   *   2. `CUSTOMER_ABSENT` (khách vắng nhà): chỉ khi phiên còn IN_PROGRESS (chưa chốt biên bản), đã qua
   *      giờ hẹn + 30 phút, kèm 1–5 ảnh chụp tại chỗ → vườn giữ phí lấy cây (đơn mẫu khách 424.000, vườn 60.000).
   *      Ít nhất 1 ảnh cách điểm lấy cây ≤ 500 m (400 ABSENCE_GPS_TOO_FAR).
   *   3. `PLANTS_REJECTED` (vườn từ chối hết cây vì cây): phiên IN_PROGRESS, mọi cây REJECT, mỗi cây có bằng chứng,
   *      ≥ 1 ảnh ≤ 500 m → vườn giữ phí lấy cây, không tính bỏ đơn. Thiếu điều kiện thì báo lỗi, không tự đổi tiền.
   *   4. `PROVIDER_CANNOT_SERVE` (vườn tự bỏ: hết chỗ, đổi ý, không chăm được): phiên IN_PROGRESS hoặc AWAITING_CUSTOMER
   *      (đã chốt biên bản, khách chưa trả lời) → khách nhận lại 100%, vườn +1 lần huỷ.
   * Không có phiên nào đang mở → 409 SECURITY_DEPOSIT_NOT_PENDING như cũ.
   */
  async cancelHandover(
    accountId: string,
    orderId: string,
    dto: CancelHandoverDto,
  ) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    const result = await this.dataSource.transaction(async (manager) => {
      // Khoá ĐƠN trước rồi mới đọc phiên — cùng thứ tự với khách đồng ý / không giao cây và bộ quét.
      const locked = await this.orderState.lock(manager, order.id);
      const handover = locked
        ? await manager.findOne(Handover, {
            where: {
              serviceOrderId: order.id,
              handoverType: 'IN',
              status: In(['IN_PROGRESS', 'AWAITING_CUSTOMER']),
            },
          })
        : null;
      if (!locked || !handover) {
        // Trường hợp 1 (hoặc không có gì để huỷ → 409 SECURITY_DEPOSIT_NOT_PENDING).
        await this.cancelForUnpaidDeposit(manager, order.id, dto.reason);
        return { status: 'CANCELLED' as const, cancelCode: 'DEPOSIT_UNPAID' };
      }

      if (!dto.reasonCode) {
        throw new BadRequestException('REASON_CODE_REQUIRED');
      }
      const now = new Date();
      if (dto.reasonCode === 'CUSTOMER_ABSENT') {
        // Đã chốt biên bản nghĩa là hai bên đã gặp nhau → không còn là "khách vắng".
        if (handover.status !== 'IN_PROGRESS') {
          throw new ConflictException('INVALID_STATE_TRANSITION');
        }
        const photos = dto.photos ?? [];
        if (photos.length === 0) {
          throw new BadRequestException('ABSENCE_PHOTO_REQUIRED');
        }
        // Chặn vườn bấm "khách vắng" từ trước giờ hẹn để ăn phí lấy cây.
        if (now.getTime() < noShowFrom(locked.scheduledPickupAt).getTime()) {
          throw new ConflictException('CUSTOMER_ABSENT_TOO_EARLY');
        }
        // Và chặn trên: quá giờ hẹn 24 giờ thì đơn thuộc về bộ quét (vườn không tới, hoàn khách 100%),
        // vườn không đổi được thành "khách vắng" để giữ phí lấy cây.
        this.assertBeforeNoShowCutoff(locked, now);
        // Ngồi nhà không báo "khách vắng" được: ít nhất 1 ảnh chụp gần điểm lấy cây (như chặng trả cây).
        if (
          !hasPhotoAtPickup(
            photos,
            locked,
            pickupPhotoMaxDistanceM(this.config),
          )
        ) {
          throw new BadRequestException('ABSENCE_GPS_TOO_FAR');
        }
        await this.saveCancelPhotos(manager, handover.id, locked, photos);
        await this.orderCancel.closeOrder(manager, locked, {
          by: 'PROVIDER',
          code: 'CUSTOMER_ABSENT',
          reason: dto.reason,
          refund: 'KEEP_PICKUP_FEE',
          countsAgainstProvider: false,
          now,
        });
        return { status: 'CANCELLED' as const, cancelCode: 'CUSTOMER_ABSENT' };
      }

      if (dto.reasonCode === 'PLANTS_REJECTED') {
        await this.rejectAllPlants(manager, locked, handover, dto, now);
        return { status: 'CANCELLED' as const, cancelCode: 'PLANTS_REJECTED' };
      }

      await this.orderCancel.closeOrder(manager, locked, {
        by: 'PROVIDER',
        code: 'PROVIDER_CANNOT_SERVE',
        reason: dto.reason,
        refund: 'FULL',
        countsAgainstProvider: true,
        now,
      });
      return {
        status: 'CANCELLED' as const,
        cancelCode: 'PROVIDER_CANNOT_SERVE',
      };
    });

    // Vườn giữ phí lấy cây → nói rõ số tiền và hạn khiếu nại ngay trong thông báo.
    const complaintMs = pickupFeeComplaintMs(this.config);
    const complaintHint =
      complaintMs > 0 &&
      (result.cancelCode === 'PLANTS_REJECTED' ||
        result.cancelCode === 'CUSTOMER_ABSENT')
        ? ` Nhà vườn giữ phí lấy cây ${formatVnd(order.pickupFeeSnapshot)}đ. Nếu không đồng ý, bạn khiếu nại được tới ${formatVnHourDay(new Date(Date.now() + complaintMs))}.`
        : '';
    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'ORDER_CANCELLED',
      title: `Đơn ${order.orderCode} đã bị huỷ`,
      body: `Đơn ${order.orderCode} đã bị huỷ trong quá trình bàn giao nhận cây. Lý do: ${dto.reason}.${complaintHint}`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        cancelCode: result.cancelCode,
        reason: dto.reason,
      },
    });
    return result;
  }

  /**
   * Lõi của nhánh "vườn không nộp tiền bảo đảm" — dùng chung cho vườn bấm huỷ và bộ quét hết 2 giờ.
   * Gọi BÊN TRONG transaction của nơi gọi (mỗi đơn một transaction). Khoá dòng đơn rồi kiểm lại khoản
   * bảo đảm còn PENDING: tiền vừa về (webhook) hoặc đã huỷ rồi → 409 SECURITY_DEPOSIT_NOT_PENDING,
   * không đổi gì. Đơn mẫu: sổ đơn REFUND −484.000 → 0, 1 lệnh chi REFUND 484.000 cho khách,
   * mọi dòng hoá đơn REFUNDED, khoản bảo đảm + phiên nhận cây + hợp đồng CANCELLED.
   * Hàm này KHÔNG kiểm hạn 2 giờ — nơi gọi tự quyết lúc nào được huỷ.
   * `by` = ai bấm: vườn tự bấm huỷ → PROVIDER; bộ quét hết 2 giờ → SYSTEM. Cả hai đều ghi mã DEPOSIT_UNPAID
   * và cộng một lần "nhận đơn rồi bỏ" cho vườn.
   */
  async cancelForUnpaidDeposit(
    manager: EntityManager,
    orderId: string,
    reason: string,
    by: CancelledBy = 'PROVIDER',
  ): Promise<void> {
    const locked = await this.orderState.lock(manager, orderId);
    const deposit = locked
      ? await manager.findOne(SecurityDeposit, {
          where: { serviceOrderId: orderId, status: 'PENDING' },
          lock: { mode: 'pessimistic_write' },
        })
      : null;
    if (!locked || !deposit) {
      throw new ConflictException('SECURITY_DEPOSIT_NOT_PENDING');
    }
    await this.orderState.apply(manager, locked, 'CANCELLED');
    const now = new Date();
    deposit.status = 'CANCELLED';
    await manager.save(deposit);
    await manager.update(
      Handover,
      {
        serviceOrderId: orderId,
        handoverType: 'IN',
        status: 'AWAITING_DEPOSIT',
      },
      { status: 'CANCELLED', note: reason },
    );
    locked.cancelledBy = by;
    locked.cancelCode = 'DEPOSIT_UNPAID';
    locked.cancelledAt = now;
    locked.cancelReason = reason;
    await manager.save(locked);
    // Đề xuất add-on tạo lúc khám cây (chỉ có thể còn PENDING, chưa có tiền) → đóng ORDER_CANCELLED.
    await closeAddonsForCancel(manager, orderId, now);
    // Đơn huỷ thì hợp đồng cũng huỷ (giống closeOrder, declineHandover) — không để "đã ký" trên đơn đã huỷ.
    await manager.update(
      ServiceAgreement,
      { serviceOrderId: orderId },
      { status: 'CANCELLED' },
    );

    await refundCancelledOrder(
      manager,
      locked,
      now,
      disburseHoldMs(this.config),
      'FULL',
      CANCEL_LABELS.DEPOSIT_UNPAID,
    );
    await this.orderCancel.countProviderCancel(manager, locked.providerId);
  }

  // ---- Trả cây (IN_CARE → COMPLETED) ----

  /**
   * POST /orders/:id/return/start — vườn bắt đầu trả cây (IN_CARE → RETURN_IN_PROGRESS).
   * Đơn thường: chỉ khi đã hết hạn chăm (care_due_at). Đơn khách lấy sớm (service_end_at) hoặc đã được khách
   * chọn lại giờ giao (redelivery_at): mở phiên ngay, không chặn CARE_NOT_DUE.
   * Đơn thường còn add-on đã trả tiền mà chưa báo xong thì chưa trả cây được (ADDON_OPEN). Đơn lấy sớm: add-on
   * khách chọn Giữ mà vườn chưa làm xong → hệ thống tự hoàn khách (giá + 6%) thay vì chặn.
   * Còn add-on khách đã đồng ý và đang trong hạn trả tiền thì cũng chờ (ADDON_AWAITING_PAYMENT).
   * Sau khi khoá đơn: khách vắng 1 lần mà chưa chọn lại giờ giao → 409 AWAITING_REDELIVERY_TIME; vắng 2 lần
   * (chờ Admin xét "khách bỏ cây") → 409 AWAITING_ADMIN_REVIEW. Khách đã chọn giờ thì mở lúc nào cũng được.
   * Đơn có bản chụp gói: hết hạn chăm mà kỳ báo cáo cuối còn mở, chưa nộp → 409 FINAL_REPORT_REQUIRED; các kỳ
   * đã đóng chưa nộp được ghi bỏ lỡ ngay trong transaction này (report-misses.ts).
   */
  async startReturn(accountId: string, orderId: string) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (order.status !== 'IN_CARE') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    const returnScheduled =
      order.serviceEndAt != null || order.redeliveryAt != null;
    if (
      !returnScheduled &&
      (!order.careDueAt || Date.now() < order.careDueAt.getTime())
    ) {
      throw new ConflictException('CARE_NOT_DUE');
    }

    let missedReports: ReportPeriodView[] = [];
    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.transition(
        manager,
        order.id,
        'IN_CARE',
        'RETURN_IN_PROGRESS',
      );
      // Kiểm trên bản đã khoá (lỗi → rollback, đơn vẫn IN_CARE).
      if (locked.customerAbsentCount >= MAX_CUSTOMER_ABSENCES) {
        throw new ConflictException('AWAITING_ADMIN_REVIEW');
      }
      if (locked.customerAbsentCount === 1 && locked.redeliveryAt == null) {
        throw new ConflictException('AWAITING_REDELIVERY_TIME');
      }
      const now = new Date();
      // Báo cáo kỳ (đơn có bản chụp gói, chốt 07/12): hết hạn chăm mà kỳ cuối còn mở, chưa nộp → 409
      // (rollback, đơn vẫn IN_CARE) — vườn nộp rồi mới trả. Rồi ghi NGAY các kỳ bỏ lỡ còn thiếu: đơn sắp rời
      // IN_CARE nên bộ quét không quét nữa (chặn né bằng cách bấm trả chen trước bộ quét lúc 00:00).
      if (locked.packageSnapshot) {
        const submitted = await manager.find(CareReport, {
          where: { serviceOrderId: locked.id },
          select: { periodIndex: true },
        });
        if (
          finalReportPending(
            locked,
            submitted.map((report) => report.periodIndex),
            now,
          )
        ) {
          throw new ConflictException('FINAL_REPORT_REQUIRED');
        }
        missedReports = await recordClosedMisses(manager, locked, now);
      }
      if (locked.serviceEndAt != null) {
        // Đơn lấy sớm: add-on KEEP chưa xong lúc mở phiên trả → tự hoàn (khoá ĐỀ XUẤT sau khi đã khoá ĐƠN).
        const paidOpen = await manager.find(AddonProposal, {
          where: { serviceOrderId: order.id, status: 'PAID' },
          // Khoá theo thứ tự id cố định → không deadlock với giao dịch khác khoá cùng các đề xuất.
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        });
        for (const proposal of paidOpen) {
          await refundPaidAddon(manager, locked, proposal, now, {
            byAccountId: null,
            reason: 'Tự hoàn: chưa làm xong lúc mở phiên trả',
            ledgerNote: `Tự hoàn add-on ${proposal.addonCode} của đơn ${locked.orderCode} (lấy cây về sớm, vườn chưa làm xong): giá + phí 6%`,
          });
        }
      }
      // Add-on khách đã trả tiền mà chưa làm xong (đơn thường) → 409 ADDON_OPEN (huỷ cả transaction, đơn vẫn
      // IN_CARE); đề xuất còn chờ trả lời / chờ trả tiền → đóng lại vì cây sắp về nhà khách.
      await closeAddonsForReturn(manager, order.id, now);
      const handover = await manager.save(
        manager.create(Handover, {
          serviceOrderId: order.id,
          handoverType: 'OUT' as const,
          status: 'IN_PROGRESS' as const,
        }),
      );
      return { handoverId: handover.id, status: locked.status };
    });

    await notifyMissedReports(this.notifications, order, missedReports);
    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'RETURN_STARTED',
      title: 'Nhà vườn bắt đầu trả cây',
      body: `Nhà vườn đã mở phiên bàn giao trả cây cho đơn ${order.orderCode}.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        handoverId: result.handoverId,
      },
    });
    return result;
  }

  /**
   * POST /orders/:id/return/plants/:plantId/assess — ghi tình trạng 1 cây lúc trả.
   * Append-only như lúc nhận; KHÔNG đụng plants.handover_decision / is_high_risk
   * (đó là mốc lúc nhận, giữ làm bằng chứng so sánh).
   */
  async assessReturnPlant(
    accountId: string,
    orderId: string,
    plantId: string,
    dto: AssessReturnPlantDto,
  ) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (order.status !== 'RETURN_IN_PROGRESS') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    const plant = await this.plantRepo.findOne({
      where: { id: plantId, serviceOrderId: order.id },
    });
    if (!plant) {
      throw new NotFoundException('PLANT_NOT_FOUND');
    }
    if (plant.handoverDecision === 'REJECT') {
      // Cây bị từ chối lúc nhận: vườn chưa từng giữ, không có gì để trả.
      throw new BadRequestException('PLANT_NOT_IN_CARE');
    }
    const handover = await this.getActiveHandover(order.id, 'OUT');

    const result = await this.dataSource.transaction(async (manager) => {
      const assessment = await manager.save(
        manager.create(PlantAssessment, {
          plantId: plant.id,
          handoverId: handover.id,
          assessorId: accountId,
          checklist: dto.checklist,
          note: dto.note ?? null,
        }),
      );
      await manager.save(
        dto.photos.map((photo) =>
          manager.create(AssessmentPhoto, {
            assessmentId: assessment.id,
            photoUrl: photo.photoUrl,
            caption: photo.caption ?? null,
            evidenceType: photo.evidenceType ?? null,
            gpsLat: photo.gpsLat !== undefined ? String(photo.gpsLat) : null,
            gpsLng: photo.gpsLng !== undefined ? String(photo.gpsLng) : null,
          }),
        ),
      );
      return { assessmentId: assessment.id };
    });
    return result;
  }

  /**
   * POST /orders/:id/return/complete — vườn kiểm xong mọi cây đang chăm
   * (→ RETURN_AWAITING_CONFIRM), hẹn khách xác nhận trong 48h.
   * Còn phản ánh báo cáo kỳ chờ vườn trả lời → 409 CARE_FEEDBACK_PENDING.
   */
  async completeReturn(accountId: string, orderId: string) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (order.status !== 'RETURN_IN_PROGRESS') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    const handover = await this.getActiveHandover(order.id, 'OUT');
    const plants = await this.plantRepo.find({
      where: { serviceOrderId: order.id },
    });
    const caredIds = plants
      .filter((plant) => plant.handoverDecision !== 'REJECT')
      .map((plant) => plant.id);
    const assessed = await this.dataSource
      .getRepository(PlantAssessment)
      .createQueryBuilder('pa')
      .select('DISTINCT pa.plant_id', 'plantId')
      .where('pa.handover_id = :handoverId', { handoverId: handover.id })
      .getRawMany<{ plantId: string }>();
    const assessedIds = new Set(assessed.map((row) => row.plantId));
    if (caredIds.some((id) => !assessedIds.has(id))) {
      throw new BadRequestException('UNASSESSED_PLANTS');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.transition(
        manager,
        order.id,
        'RETURN_IN_PROGRESS',
        'RETURN_AWAITING_CONFIRM',
      );
      // Còn phản ánh báo cáo kỳ CHỜ VƯỜN TRẢ LỜI (tính theo giờ, đơn đã khoá) → vườn trả lời trước rồi mới chốt
      // phiếu (rollback, đơn vẫn RETURN_IN_PROGRESS). Lâu nhất 48 giờ: quá hạn là im lặng, hết chặn.
      // Dòng chờ Admin KHÔNG chặn chốt phiếu (giữ tiền, không giữ cây — PR2 chặn ở bước chia tiền).
      if (await hasFeedbackAwaitingReply(manager, order.id, new Date())) {
        throw new ConflictException('CARE_FEEDBACK_PENDING');
      }
      const customerConfirmDueAt = new Date(
        Date.now() + RETURN_CONFIRM_WINDOW_MS,
      );
      await manager.update(Handover, handover.id, {
        status: 'AWAITING_CUSTOMER',
        customerConfirmDueAt,
      });
      return { status: locked.status, customerConfirmDueAt };
    });

    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'RETURN_AWAITING_CONFIRM',
      title: 'Biên bản trả cây chờ xác nhận',
      body: `Nhà vườn đã chốt biên bản trả cây cho đơn ${order.orderCode}. Vui lòng kiểm tra và xác nhận trong vòng 48 giờ.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        customerConfirmDueAt: result.customerConfirmDueAt.toISOString(),
      },
    });
    return result;
  }

  /**
   * POST /orders/:id/return/cancel — vườn huỷ phiên trả → đơn về IN_CARE để hẹn lại. Ảnh và bản ghi đã chụp giữ nguyên.
   *  - `OTHER` (mặc định, như cũ): chỉ cần lý do; KHÔNG dừng hạn trả (return_due_at) — quá hạn vẫn tính trễ.
   *  - `CUSTOMER_ABSENT`: tối đa 2 lần/đợt trả (lần 3 → 409 ABSENCE_LIMIT_REACHED); lần 2 chỉ trong
   *    từ giờ giao lại trở đi (trước giờ đó → 409 CUSTOMER_ABSENT_OUTSIDE_WINDOW; không có mốc trên); 1–5 ảnh (0 ảnh → 400
   *    ABSENCE_PHOTO_REQUIRED), ít nhất 1 ảnh có GPS cách địa chỉ lấy cây ≤ 500 m (→ 400 ABSENCE_GPS_TOO_FAR).
   *    Đơn: +1 lần vắng, absent_reported_at = now, dừng hạn trả (return_due_at = null); lần 2 → chờ Admin
   *    xét "khách bỏ cây" (abandon_review_at = now).
   * Thứ tự khoá: ĐƠN (transition) → PHIÊN OUT đang mở (khoá, tìm trong transaction) rồi mới ghi phiên + ảnh;
   * `now` lấy sau khi đã khoá đơn.
   */
  async cancelReturn(accountId: string, orderId: string, dto: CancelReturnDto) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (order.status !== 'RETURN_IN_PROGRESS') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    const reasonCode = dto.reasonCode ?? 'OTHER';

    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.transition(
        manager,
        order.id,
        'RETURN_IN_PROGRESS',
        'IN_CARE',
      );
      const now = new Date();
      // Đơn đã khoá ở RETURN_IN_PROGRESS thì phải có đúng 1 phiên OUT đang mở — lệch là lỗi hệ thống.
      const handover = await manager.findOne(Handover, {
        where: {
          serviceOrderId: order.id,
          handoverType: 'OUT',
          status: 'IN_PROGRESS',
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (!handover) {
        throw new InternalServerErrorException('HANDOVER_NOT_FOUND');
      }
      if (reasonCode === 'CUSTOMER_ABSENT') {
        await this.recordCustomerAbsence(
          manager,
          locked,
          handover.id,
          dto,
          now,
        );
      }
      await manager.update(
        Handover,
        { id: handover.id, status: 'IN_PROGRESS' },
        {
          status: 'CANCELLED',
          note: dto.reason,
          cancelReasonCode: reasonCode,
        },
      );
      return {
        status: locked.status,
        customerAbsentCount: locked.customerAbsentCount,
        absentReportedAt: locked.absentReportedAt,
      };
    });

    if (reasonCode === 'CUSTOMER_ABSENT') {
      await this.notifyCustomerAbsent(order, result, dto.reason);
      return {
        status: result.status,
        customerAbsentCount: result.customerAbsentCount,
      };
    }

    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'RETURN_CANCELLED',
      title: 'Phiên trả cây tạm huỷ để hẹn lại',
      body: `Nhà vườn đã huỷ phiên trả cây đơn ${order.orderCode} để hẹn lại. Lý do: ${dto.reason}.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        reason: dto.reason,
      },
    });
    return {
      status: result.status,
      customerAbsentCount: result.customerAbsentCount,
    };
  }

  /**
   * Nhánh "khách vắng" của return/cancel — gọi BÊN TRONG transaction, SAU khi đã khoá đơn (`locked`).
   * Kiểm số lần + khung giờ lần 2 + ảnh/GPS, lưu ảnh vào handover_cancel_photos, rồi ghi các cột vắng của đơn.
   * Lỗi bất kỳ → cả transaction rollback (đơn vẫn RETURN_IN_PROGRESS, không lưu ảnh).
   */
  private async recordCustomerAbsence(
    manager: EntityManager,
    locked: ServiceOrder,
    handoverId: string,
    dto: CancelReturnDto,
    now: Date,
  ): Promise<void> {
    if (locked.customerAbsentCount >= MAX_CUSTOMER_ABSENCES) {
      throw new ConflictException('ABSENCE_LIMIT_REACHED');
    }
    // Lần 2 chỉ được báo từ giờ khách chọn trở đi (không mốc trên — tới trễ thì bộ quét đã/ sẽ ghi trễ riêng);
    // chưa chọn giờ mà đã vắng 1 lần thì không có lần 2.
    if (
      locked.customerAbsentCount === 1 &&
      (!locked.redeliveryAt ||
        !canReportSecondAbsence(locked.redeliveryAt, now))
    ) {
      throw new ConflictException('CUSTOMER_ABSENT_OUTSIDE_WINDOW');
    }
    const photos = dto.photos ?? [];
    if (photos.length === 0) {
      throw new BadRequestException('ABSENCE_PHOTO_REQUIRED');
    }
    // Đơn có toạ độ lấy cây → bắt buộc ít nhất 1 ảnh ≤ 500 m. Đơn không có toạ độ hợp lệ (dữ liệu cũ: null,
    // chuỗi rỗng, không phải số) thì không kiểm được khoảng cách: bỏ qua, ảnh vẫn lưu (distanceM = null) để
    // Admin tự xem lúc xét bỏ cây. Không dùng Number('') vì ra 0 (toạ độ 0,0 giả).
    const pickupLat = parseCoordinate(locked.pickupGpsLat);
    const pickupLng = parseCoordinate(locked.pickupGpsLng);
    const hasPickupGps = pickupLat !== null && pickupLng !== null;
    const distances = photos.map((photo) =>
      hasPickupGps
        ? distanceToPickupMeters(photo, {
            gpsLat: pickupLat,
            gpsLng: pickupLng,
          })
        : null,
    );
    if (hasPickupGps && !hasPhotoWithin(distances, ABSENCE_MAX_DISTANCE_M)) {
      throw new BadRequestException('ABSENCE_GPS_TOO_FAR');
    }
    await manager.save(
      photos.map((photo, i) =>
        manager.create(HandoverCancelPhoto, {
          handoverId,
          photoUrl: photo.photoUrl,
          gpsLat: photo.gpsLat?.toString() ?? null,
          gpsLng: photo.gpsLng?.toString() ?? null,
          distanceM: distances[i],
        }),
      ),
    );
    locked.customerAbsentCount += 1;
    locked.absentReportedAt = now;
    // Đồng hồ hạn trả dừng tới khi khách chọn giờ giao lại (reschedule đặt lại return_due_at).
    locked.returnDueAt = null;
    if (locked.customerAbsentCount >= MAX_CUSTOMER_ABSENCES) {
      locked.abandonReviewAt = now;
    }
    await manager.save(locked);
  }

  // Thông báo sau commit của nhánh khách vắng: khách (cả 2 lần) + Admin (lần 2 — vào danh sách xét bỏ cây).
  private async notifyCustomerAbsent(
    order: ServiceOrder,
    result: { customerAbsentCount: number; absentReportedAt: Date | null },
    reason: string,
  ): Promise<void> {
    const reportedAt = result.absentReportedAt ?? new Date();
    if (result.customerAbsentCount < MAX_CUSTOMER_ABSENCES) {
      const rescheduleDeadline = new Date(
        reportedAt.getTime() + RESCHEDULE_WINDOW_MS,
      );
      // Giờ giao phải cách lúc chọn ≥ 3 giờ và ≤ báo vắng + 48 giờ → khách phải bấm chọn trước báo vắng + 45 giờ.
      const chooseBy = rescheduleChooseBy(reportedAt);
      await this.notifications?.notifyOrderCustomerSafe(order, {
        type: 'SYSTEM_ANNOUNCEMENT',
        title: 'Nhà vườn không gặp được anh/chị khi trả cây',
        body: `Nhà vườn báo không gặp được anh/chị khi trả cây đơn ${order.orderCode}. Lý do: ${reason}. Vui lòng chọn lại giờ giao trước ${formatVnHourDay(chooseBy)}.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata: {
          event: 'CUSTOMER_ABSENT',
          orderId: order.id,
          orderCode: order.orderCode,
          absentCount: result.customerAbsentCount,
          rescheduleDeadline: rescheduleDeadline.toISOString(),
          rescheduleChooseBy: chooseBy.toISOString(),
        },
      });
      return;
    }
    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'SYSTEM_ANNOUNCEMENT',
      title: 'Nhà vườn lại không gặp được anh/chị khi trả cây',
      body: `Nhà vườn báo không gặp được anh/chị lần 2 khi trả cây đơn ${order.orderCode}. Lý do: ${reason}. Quản trị viên sẽ liên hệ để xử lý.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        event: 'CUSTOMER_ABSENT',
        orderId: order.id,
        orderCode: order.orderCode,
        absentCount: result.customerAbsentCount,
      },
    });
    await this.notifications?.notifyAdminsSafe({
      type: 'SYSTEM_ANNOUNCEMENT',
      title: `Đơn ${order.orderCode} chờ xét "khách bỏ cây"`,
      body: `Nhà vườn báo khách vắng lần 2 khi trả cây đơn ${order.orderCode}. Vui lòng xem ảnh, gọi khách rồi xử lý.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        event: 'ABANDON_REVIEW',
        orderId: order.id,
        orderCode: order.orderCode,
        absentCount: result.customerAbsentCount,
        abandonReviewAt: reportedAt.toISOString(),
      },
    });
  }

  /**
   * POST /orders/:id/return/confirm — khách xác nhận đã nhận lại cây (→ COMPLETED).
   * Không chữ ký. Cùng transaction: chia tiền (REFUND nếu có cây bị từ chối lúc nhận, PLATFORM_FEE,
   * PAYOUT → sổ về 0) và tạo lệnh chi (settle-order.ts) — lỗi bất kỳ bước nào thì đơn vẫn chờ khách xác nhận.
   */
  async confirmReturn(accountId: string, orderId: string) {
    const order = await this.getOrderAsCustomer(accountId, orderId);
    if (order.status !== 'RETURN_AWAITING_CONFIRM') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    const handover = await this.handoverRepo.findOne({
      where: {
        serviceOrderId: order.id,
        handoverType: 'OUT',
        status: 'AWAITING_CUSTOMER',
      },
    });
    if (!handover) {
      throw new InternalServerErrorException('HANDOVER_NOT_FOUND');
    }

    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.transition(
        manager,
        order.id,
        'RETURN_AWAITING_CONFIRM',
        'COMPLETED',
      );
      const completedAt = await this.finalizeReturn(
        manager,
        handover.id,
        'CONFIRMED',
      );
      const { becameFaultExit } = await settleOrder(
        manager,
        locked,
        completedAt,
        disburseHoldMs(this.config),
      );
      // Route của KHÁCH → chỉ trả phần khách được thấy (cùng hình dạng `settlement` trong chi tiết đơn);
      // phí 12%, phí nền tảng, số vườn nhận không trả ở đây.
      const settlement = await loadCustomerSettlement(manager, locked.id);
      return {
        response: { status: locked.status, completedAt, settlement },
        becameFaultExit,
      };
    });
    // Lúc chia vừa ghi lần lấy về thành "qua cửa" (dòng im lặng bộ quét chưa kịp ghi) → báo hai bên.
    if (outcome.becameFaultExit) {
      await notifyBecameFaultExit(
        this.notifications,
        order,
        outcome.becameFaultExit,
      );
    }
    const result = outcome.response;

    await this.notifications?.notifyOrderProviderSafe(order, {
      type: 'ORDER_COMPLETED',
      title: `Đơn ${order.orderCode} đã hoàn tất`,
      body: `Khách hàng đã xác nhận nhận lại cây cho đơn ${order.orderCode}. Hệ thống đã tạo lệnh giải ngân theo lịch đối soát.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: {
        orderId: order.id,
        orderCode: order.orderCode,
        completedAt: result.completedAt.toISOString(),
      },
    });
    return result;
  }

  /**
   * Chốt phiên trả cây — dùng chung cho khách bấm tay và tác vụ tự xác nhận 48h.
   * Điều kiện status = AWAITING_CUSTOMER để 2 đường không chốt chồng nhau.
   */
  async finalizeReturn(
    manager: EntityManager,
    handoverId: string,
    mode: 'CONFIRMED' | 'AUTO_CONFIRMED',
  ): Promise<Date> {
    const now = new Date();
    await manager.update(
      Handover,
      { id: handoverId, status: 'AWAITING_CUSTOMER' },
      { status: mode, confirmedAt: now },
    );
    return now;
  }

  // ---- helpers ----

  // Load đơn với tư cách provider của đơn — người ngoài → 404, chống IDOR.
  private async getOrderAsProvider(accountId: string, orderId: string) {
    const provider = await this.providerRepo.findOne({
      where: { accountId },
      relations: { account: true },
    });
    if (!provider) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    // D10: vườn bị Admin từ chối (giấy phép giả...) không được tiếp tục bàn giao; vườn tự sửa hồ sơ thì vẫn làm tiếp.
    if (!canServeAcceptedOrders(provider)) {
      throw new ForbiddenException('PROFILE_NOT_APPROVED');
    }
    const order = await this.orderRepo.findOne({
      where: { id: orderId, providerId: provider.id },
    });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    return order;
  }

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

  // Mã chuyển khoản bảo đảm chưa ai dùng (4,3 tỷ mã — trùng cực hiếm, thử lại vài lần cho chắc;
  // DB vẫn có UNIQUE làm chốt cuối).
  private async newDepositCode(manager: EntityManager): Promise<string> {
    for (let attempt = 0; attempt < DEPOSIT_CODE_MAX_RETRY; attempt++) {
      const code = generateSecurityDepositCode();
      const taken = await manager.exists(SecurityDeposit, {
        where: { depositCode: code },
      });
      if (!taken) return code;
    }
    throw new InternalServerErrorException('DEPOSIT_CODE_GENERATION_FAILED');
  }

  /**
   * Quá giờ hẹn 24 giờ: đơn thuộc về bộ quét (PROVIDER_NO_SHOW, hoàn khách 100%) — vườn không mở phiên,
   * khám cây, chốt biên bản hay báo khách vắng được nữa. Gọi SAU khi khoá đơn.
   */
  private assertBeforeNoShowCutoff(order: ServiceOrder, now: Date): void {
    if (isPastDue(noShowAutoCancelAt(order.scheduledPickupAt), now)) {
      throw new ConflictException('ORDER_DEADLINE_PASSED');
    }
  }

  // Phiên IN_PROGRESS đúng chiều phải tồn tại khi đơn đang ở chặng đó — lệch là lỗi hệ thống.
  private async getActiveHandover(
    serviceOrderId: string,
    handoverType: 'IN' | 'OUT' = 'IN',
  ) {
    const handover = await this.handoverRepo.findOne({
      where: { serviceOrderId, handoverType, status: 'IN_PROGRESS' },
    });
    if (!handover) {
      throw new InternalServerErrorException('HANDOVER_NOT_FOUND');
    }
    return handover;
  }
}

// Toạ độ numeric đọc từ DB (chuỗi) → số; null / chuỗi rỗng / không phải số → null (coi như không có toạ độ).
function parseCoordinate(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Phiếu chấm của 1 lần thẩm định nhận cây. Đơn theo luật giám sát (bản chụp gói có monitoringCommitments,
 * đặt từ 13/12/2026): bắt buộc 3 mức Lá / Thân / Rễ + luật ảnh cận + bộ phận cờ (checkAssessment);
 * checklist không gửi thì BE ghi bản tóm tắt 3 mức (cột NOT NULL, màn cũ vẫn đọc được).
 * Đơn cũ: giữ luật cũ — checklist tự do, 3 mức tuỳ chọn (gửi thì vẫn lưu), riskParts bỏ qua.
 */
function assessmentSheetOf(
  order: Pick<ServiceOrder, 'packageSnapshot'>,
  dto: AssessPlantDto,
): {
  checklist: Record<string, unknown>;
  leafCondition: PartCondition | null;
  stemCondition: PartCondition | null;
  rootCondition: PartCondition | null;
  riskParts: RiskPart[];
  rejectReason: RejectReason | null;
} {
  const leafCondition = dto.leafCondition ?? null;
  const stemCondition = dto.stemCondition ?? null;
  const rootCondition = dto.rootCondition ?? null;
  if (!hasMonitoringRules(order.packageSnapshot)) {
    // Đơn cũ: riskParts (nếu FE gửi chung form) bị bỏ qua — cờ của đơn cũ không có bộ phận.
    const hasAllConditions = !!(
      leafCondition &&
      stemCondition &&
      rootCondition
    );
    if (!dto.checklist && !hasAllConditions) {
      throw new BadRequestException('ASSESSMENT_CONDITIONS_REQUIRED');
    }
    return {
      checklist: dto.checklist ?? {
        leaf: leafCondition,
        stem: stemCondition,
        root: rootCondition,
      },
      leafCondition,
      stemCondition,
      rootCondition,
      riskParts: [],
      // Đơn cũ không có phiếu 3 mức → không xét bằng chứng, từ chối hết vẫn hoàn khách 100%.
      rejectReason: null,
    };
  }
  if (!leafCondition || !stemCondition || !rootCondition) {
    throw new BadRequestException('ASSESSMENT_CONDITIONS_REQUIRED');
  }
  const error = checkAssessment({
    decision: dto.decision,
    isHighRisk: dto.isHighRisk,
    leafCondition,
    stemCondition,
    rootCondition,
    riskParts: dto.riskParts,
    rejectReason: dto.rejectReason,
    photos: dto.photos,
  });
  if (error) {
    throw new BadRequestException(error);
  }
  return {
    checklist: dto.checklist ?? {
      leaf: leafCondition,
      stem: stemCondition,
      root: rootCondition,
    },
    leafCondition,
    stemCondition,
    rootCondition,
    riskParts: dto.riskParts ?? [],
    rejectReason: dto.rejectReason ?? null,
  };
}

/**
 * Khách giữ lại cây vườn gắn cờ rủi ro lúc đồng ý biên bản nhận cây (chốt 17/12/2026). Gọi trong transaction,
 * sau khi đã khoá đơn. Mỗi id phải là cây của đơn đang ACCEPT_HIGH_RISK (PLANT_NOT_FLAGGED) và phải còn
 * ≥ 1 cây giao cho vườn (ALL_PLANTS_WITHDRAWN — không giao cây nào thì dùng /handover/decline).
 * Cây giữ lại → REJECT + excluded_by CUSTOMER + bỏ mức đền; đóng đề xuất add-on của cây đó;
 * giá công chốt tính lại bằng agreedServiceTotal như lúc vườn từ chối cây (BR-119 lo phần hoàn cuối đơn).
 * Đơn mẫu 2 cây × 200.000, giữ lại cây B: finalTotal 400.000 → 200.000; chia tiền cuối khách được hoàn
 * 200.000 + 6% = 212.000 cho cây B. Sửa `plants` tại chỗ để nơi gọi tính tiền bảo đảm trên cây còn lại.
 */
async function withdrawFlaggedPlants(
  manager: EntityManager,
  locked: ServiceOrder,
  plants: Plant[],
  keepPlantIds: string[],
  now: Date,
): Promise<string[]> {
  if (keepPlantIds.length === 0) {
    return [];
  }
  // Không hồi tố: đơn ký trước luật giám sát (13/12) không có quyền giữ lại cây gắn cờ.
  if (!hasMonitoringRules(locked.packageSnapshot)) {
    throw new BadRequestException('KEEP_PLANTS_NOT_SUPPORTED');
  }
  const byId = new Map(plants.map((plant) => [plant.id, plant]));
  const withdrawn: Plant[] = [];
  for (const id of keepPlantIds) {
    const plant = byId.get(id);
    if (!plant) {
      throw new NotFoundException('PLANT_NOT_FOUND');
    }
    if (plant.handoverDecision !== 'ACCEPT_HIGH_RISK') {
      throw new BadRequestException('PLANT_NOT_FLAGGED');
    }
    withdrawn.push(plant);
  }
  const remaining = plants.filter(
    (plant) =>
      plant.handoverDecision !== null &&
      plant.handoverDecision !== 'REJECT' &&
      !keepPlantIds.includes(plant.id),
  );
  if (remaining.length === 0) {
    throw new BadRequestException('ALL_PLANTS_WITHDRAWN');
  }
  for (const plant of withdrawn) {
    plant.handoverDecision = 'REJECT';
    plant.excludedBy = 'CUSTOMER';
    plant.protectionCap = null;
  }
  await manager.save(withdrawn);
  await closeAddonsForRejectedPlants(manager, locked.id, keepPlantIds, now);
  locked.finalTotal = agreedServiceTotal(
    BigInt(locked.provisionalTotal),
    remaining.length,
    plants.length,
  ).toString();
  await manager.save(locked);
  return withdrawn.map((plant) => plant.id);
}
