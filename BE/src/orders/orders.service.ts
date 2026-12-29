import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { Brackets, DataSource, In, Not, Repository } from 'typeorm';
import { CareReport } from '../care-reports/entities/care-report.entity';
import { reportPeriodStates } from '../care-reports/report-windows';
import { snapshotCarePlan } from '../providers/care-plan';
import { hasBankInfo } from '../common/bank-info';
import { parseIsoWithTz } from '../common/iso-datetime';
import { likePattern, unaccentSql } from '../common/search';
import { CryptoService } from '../crypto/crypto.service';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { EkycRecord } from '../ekyc/entities/ekyc-record.entity';
import { formatVnd } from '../notifications/notification.constants';
import { NotificationsService } from '../notifications/notifications.service';
import {
  loadCustomerDisbursements,
  loadProviderDisbursements,
} from '../payments/customer-disbursements';
import {
  loadCustomerSettlement,
  loadProviderSettlement,
} from '../payments/customer-settlement';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { SecurityDeposit } from '../payments/entities/security-deposit.entity';
import { customerFeeFor } from '../payments/settlement';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { ServicePackage } from '../providers/entities/service-package.entity';
import { ADDON_OPEN_STATUSES, overdueReason } from './addon-rules';
import { sumCompensationCaps } from './compensation-cap';
import {
  declaredDepositFor,
  type DeclaredDepositRule,
} from './declared-deposit';
import { DistanceService } from './distance.service';
import { PlantRecognitionService } from './plant-recognition.service';
import { ContractTemplateService } from './contract-template.service';
import { AddInitialPhotoDto } from './dto/add-initial-photo.dto';
import { CreateOrderDto, CreateOrderPlantDto } from './dto/create-order.dto';
import { QueryOrderDto } from './dto/query-order.dto';
import { QueryPickupFeeQuoteDto } from './dto/query-pickup-fee-quote.dto';
import { RespondNegotiationDto } from './dto/respond-negotiation.dto';
import { ShippingRateInputDto } from './dto/replace-shipping-rates.dto';
import {
  computeCareReportSchedule,
  computeWindowReportSchedule,
} from './care-report-schedule';
import { AddonProposal } from './entities/addon-proposal.entity';
import { AgreementSignature } from './entities/agreement-signature.entity';
import { AssessmentPhoto } from './entities/assessment-photo.entity';
import { Dispute } from './entities/dispute.entity';
import { Handover } from './entities/handover.entity';
import { InitialPhoto } from './entities/initial-photo.entity';
import { Negotiation } from './entities/negotiation.entity';
import { Plant } from './entities/plant.entity';
import { generateTagCodes } from './plant-tag-code';
import { monitoringSecret, periodCode } from '../care-reports/monitoring.rules';
import { PlantAssessment } from './entities/plant-assessment.entity';
import { ServiceAgreement } from './entities/service-agreement.entity';
import { ServiceOrder } from './entities/service-order.entity';
import { ShippingRate } from './entities/shipping-rate.entity';
import { generateAgreementNo, generateOrderCode } from './order-code';
import {
  assertProviderIdentityComplete,
  buildPartySnapshot,
  readPartySnapshot,
  safeDecrypt,
  type PartySnapshotV3,
} from './party-snapshot';
import {
  freeCancelUntil,
  isOrderOverdue,
  isPastDue,
  isPickupTooSoon,
  noShowFrom,
  waitDueAt,
} from './cancel-rules';
import { OrderCancelService } from './order-cancel.service';
import { OrderStateService } from './order-state.service';
import {
  buildOrderCareCalendar,
  type OrderCareCalendar,
} from './order-care-calendar';
import { assertTransition, type OrderStatus } from './order-status';
import { loadPickupFeeComplaintView } from './pickup-fee-complaint.service';
import {
  handoverOpenBeforeMs,
  handoverOpenFrom,
  photoDistanceM,
  type PickupPoint,
} from './pickup-presence';
import {
  buildEarlyReturnView,
  buildExitPreviews,
  buildLaborView,
} from './early-return-view';
import { buildAbandonment, buildReturnSchedule } from './return-schedule-view';
import { buildNextAction } from './order-next-action';
import {
  computeShippingFee,
  maxPickupKm,
  pickTier,
  validateShippingTiers,
} from './shipping-fee';

// Postgres unique_violation — bắt để retry orderCode trùng.
const PG_UNIQUE_VIOLATION = '23505';
const ORDER_CODE_MAX_RETRY = 3;

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(Plant)
    private readonly plantRepo: Repository<Plant>,
    @InjectRepository(InitialPhoto)
    private readonly photoRepo: Repository<InitialPhoto>,
    @InjectRepository(AgreementSignature)
    private readonly agreementSignatureRepo: Repository<AgreementSignature>,
    @InjectRepository(ShippingRate)
    private readonly shippingRateRepo: Repository<ShippingRate>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    @InjectRepository(ServicePackage)
    private readonly packageRepo: Repository<ServicePackage>,
    private readonly distanceService: DistanceService,
    private readonly plantRecognition: PlantRecognitionService,
    private readonly contractTemplate: ContractTemplateService,
    private readonly dataSource: DataSource,
    private readonly crypto: CryptoService,
    private readonly orderState: OrderStateService,
    private readonly config: ConfigService,
    private readonly orderCancel: OrderCancelService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  // Luật tiền bảo đảm khai giá đọc từ env (mặc định 10%, ngưỡng 2 × giá gói; 0% = tắt).
  private declaredDepositRule(): DeclaredDepositRule {
    return {
      percent: BigInt(
        this.config.get<number>('DECLARED_DEPOSIT_PERCENT') ?? 10,
      ),
      minMultiplier: BigInt(
        this.config.get<number>('DECLARED_DEPOSIT_MIN_MULTIPLIER') ?? 2,
      ),
    };
  }

  // Tổng tiền bảo đảm khai giá của đơn = Σ số đã chốt trên từng cây (đơn mẫu: 300.000 + 0).
  private sumDeclaredDeposit(plants: Plant[]): string {
    return plants
      .reduce((sum, plant) => sum + BigInt(plant.declaredDeposit ?? '0'), 0n)
      .toString();
  }

  // Giải mã cột nhạy cảm (phone/CCCD). Dữ liệu seed cũ có thể còn là bản rõ →
  // decrypt ném lỗi authTag; khi đó trả nguyên giá trị thay vì làm hỏng cả hợp đồng.
  private safeDecrypt(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
      return this.crypto.decrypt(value);
    } catch {
      return value;
    }
  }

  async listShippingRatesForAdmin(): Promise<ShippingRate[]> {
    return this.shippingRateRepo.find({ order: { minKm: 'ASC' } });
  }

  async replaceShippingRates(
    rates: ShippingRateInputDto[],
  ): Promise<ShippingRate[]> {
    // Luật kiểm (400) nằm ở hàm thuần validateShippingTiers — tính trên các bậc đang bật;
    // bậc bật cuối được có maxKm = trần khoảng cách nhận đơn.
    validateShippingTiers(rates);
    const sorted = [...rates].sort((a, b) => a.minKm - b.minKm);
    return this.dataSource.transaction(async (manager) => {
      // Đây là thao tác thay toàn bộ cấu hình do Admin gửi lên. TypeORM 0.3+
      // không cho phép delete({}); QueryBuilder biểu đạt rõ chủ đích xoá tất cả.
      await manager.createQueryBuilder().delete().from(ShippingRate).execute();
      const saved = await manager.save(
        ShippingRate,
        sorted.map((rate) =>
          manager.create(ShippingRate, {
            minKm: String(rate.minKm),
            maxKm:
              rate.maxKm === null || rate.maxKm === undefined
                ? null
                : String(rate.maxKm),
            baseFee: String(rate.baseFee),
            perKmFee: String(rate.perKmFee),
            billingUnitKm:
              rate.billingUnitKm === null || rate.billingUnitKm === undefined
                ? null
                : String(rate.billingUnitKm),
            isActive: rate.isActive ?? true,
          }),
        ),
      );
      return saved.sort((a, b) => Number(a.minKm) - Number(b.minKm));
    });
  }

  /**
   * GET /orders/pickup-fee-quote — xem trước phí lấy cây trước khi đặt đơn.
   * Cùng gói/điều kiện/cách đo/bảng phí với `createOrder` nên số xem trước = số sẽ chụp vào đơn
   * (trừ khi admin đổi bảng phí hoặc Goong đổi tuyến giữa 2 lần gọi). Chỉ để xem, không giữ chỗ;
   * không đòi khách đã eKYC.
   */
  async quotePickupFee(
    dto: QueryPickupFeeQuoteDto,
  ): Promise<{ distanceKm: number; pickupFee: string }> {
    const pkg = await this.findOrderablePackage(dto.servicePackageId);
    const { km: distanceKm, pickupFee } = await this.computePickupFeeForKm(() =>
      this.distanceService.getKm(
        { lat: dto.pickupGpsLat, lng: dto.pickupGpsLng },
        {
          lat: Number(pkg.provider.gpsLat),
          lng: Number(pkg.provider.gpsLng),
        },
      ),
    );
    return { distanceKm, pickupFee: String(pickupFee) };
  }

  /**
   * Gói đặt được: tồn tại, đang bán, vườn đã APPROVED — với khách, gói chưa đạt các điều kiện
   * này coi như không tồn tại (404, không lộ lý do). Vườn chưa ghim GPS → 503 (lỗi dữ liệu phía
   * hệ thống, không phải lỗi khách).
   */
  private async findOrderablePackage(packageId: string) {
    const pkg = await this.packageRepo.findOne({
      where: { id: packageId, isActive: true },
      relations: { provider: true },
    });
    if (!pkg || pkg.provider.verificationStatus !== 'APPROVED') {
      throw new NotFoundException('SERVICE_PACKAGE_NOT_FOUND');
    }
    if (pkg.provider.gpsLat === null || pkg.provider.gpsLng === null) {
      throw new ServiceUnavailableException('PROVIDER_GPS_MISSING');
    }
    return pkg;
  }

  /**
   * Đo km + phí lấy cây (đồng) theo bảng bậc đang bật — một lần cho cả đơn, không nhân số cây.
   * Thứ tự (lỗi rẻ trước, Goong tốn lượt gọi/chậm sau):
   * 1. Đọc bậc đang bật; rỗng → 503 SHIPPING_RATE_NOT_CONFIGURED NGAY, không gọi `measureKm`.
   * 2. `measureKm()` (Goong DistanceMatrix; lỗi → 503 DISTANCE_SERVICE_UNAVAILABLE / 422 PICKUP_ROUTE_NOT_FOUND).
   * 3. Trần = maxPickupKm(bậc) → km ≥ trần → 422 PICKUP_TOO_FAR.
   * 4. Không bậc nào chứa km (DB lệch luật) → 503 SHIPPING_RATE_NOT_CONFIGURED.
   * Query sắp (minKm, id) để pickTier xác định kể cả khi DB có bậc trùng minKm.
   */
  private async computePickupFeeForKm(
    measureKm: () => Promise<number>,
  ): Promise<{ km: number; pickupFee: number }> {
    const tiers = await this.shippingRateRepo.find({
      where: { isActive: true },
      order: { minKm: 'ASC', id: 'ASC' },
    });
    if (tiers.length === 0) {
      throw new ServiceUnavailableException('SHIPPING_RATE_NOT_CONFIGURED');
    }
    const km = await measureKm();
    const limitKm = maxPickupKm(tiers);
    if (limitKm !== null && km >= limitKm) {
      throw new UnprocessableEntityException('PICKUP_TOO_FAR');
    }
    const tier = pickTier(tiers, km);
    if (!tier) {
      // Bảng đã qua validateShippingTiers thì không rơi vào đây (dữ liệu DB lệch luật).
      throw new ServiceUnavailableException('SHIPPING_RATE_NOT_CONFIGURED');
    }
    return { km, pickupFee: computeShippingFee(tier, km) };
  }

  /**
   * POST /orders — tạo đơn DRAFT.
   * 9 bước theo docs/sequence-diagrams/orders-create.md: lỗi rẻ check trước,
   * gọi Goong (tốn lượt gọi/chậm) gần cuối, ghi DB trong 1 transaction sau cùng.
   * Client không gửi số tiền nào — server tính hết rồi snapshot vào đơn.
   */
  async createOrder(accountId: string, dto: CreateOrderDto) {
    // 1. Hồ sơ khách (đã duyệt + có SĐT + có tài khoản nhận hoàn).
    // Toạ độ lấy cây đến từ body đơn (pickupGpsLat/Lng), không lấy từ hồ sơ.
    const customer = await this.customerRepo.findOne({
      where: { accountId },
      relations: { account: true },
    });
    if (!customer) {
      throw new NotFoundException('CUSTOMER_PROFILE_NOT_FOUND');
    }
    if (
      customer.verificationStatus !== 'APPROVED' ||
      !customer.account?.phone
    ) {
      throw new ForbiddenException('PROFILE_NOT_APPROVED');
    }
    // Mọi khoản hoàn cho khách đều bắt nguồn từ một đơn → bắt khai tài khoản nhận tiền ngay lúc đặt,
    // để lệnh chi tạo ra sau này luôn có sẵn tài khoản (chốt 21/11; cùng mã với lúc mở tranh chấp).
    if (!hasBankInfo(customer)) {
      throw new ConflictException('REFUND_BANK_ACCOUNT_REQUIRED');
    }

    // 2. Giờ hẹn lấy cây (mốc duy nhất của luật hủy): là ngày giờ có thật, ở tương lai, và còn HƠN 3 giờ —
    // cùng luật với lúc gửi đơn, để khách không tạo được đơn nháp mà sau đó không gửi đi được.
    const now = new Date();
    const scheduledPickupAt = parseIsoWithTz(dto.scheduledPickupAt);
    if (!scheduledPickupAt) {
      // ValidationPipe đã chặn ở DTO; đây là lớp chặn khi service được gọi không qua pipe.
      throw new BadRequestException('PICKUP_TIME_INVALID');
    }
    if (scheduledPickupAt.getTime() <= now.getTime()) {
      throw new BadRequestException('PICKUP_TIME_IN_PAST');
    }
    if (isPickupTooSoon(scheduledPickupAt, now)) {
      throw new BadRequestException('PICKUP_TOO_SOON');
    }

    // 3+4+5. Gói đặt được + vườn đã ghim GPS (dùng chung với API xem trước phí).
    const pkg = await this.findOrderablePackage(dto.servicePackageId);

    // 6. Số cây trong giới hạn gói.
    if (dto.plants.length > pkg.maxPlants) {
      throw new BadRequestException('PLANT_COUNT_EXCEEDS_PACKAGE');
    }

    // 7. Giá khai từng cây phải > 0 — không có trần (BR-113).
    for (const plant of dto.plants) {
      this.assertDeclaredValuePositive(plant);
    }

    // 8. Kiểm bảng giá có bậc bật (rỗng → 503, chưa gọi Goong), rồi đo km (Goong, lỗi → 503)
    // và tính phí theo bậc giá trong DB — 1 lần cho cả đơn.
    const { km, pickupFee } = await this.computePickupFeeForKm(() =>
      this.distanceService.getKm(
        { lat: dto.pickupGpsLat, lng: dto.pickupGpsLng },
        { lat: Number(pkg.provider.gpsLat), lng: Number(pkg.provider.gpsLng) },
      ),
    );

    // 9. Tính tiền (BigInt — tiền bigint không đi qua number) + ghi trong 1 transaction.
    // provisionalTotal KHÔNG gồm ship — ship nằm riêng ở pickupFeeSnapshot (component PICKUP_FEE sau này).
    const provisionalTotal = BigInt(pkg.basePrice) * BigInt(dto.plants.length);
    // Tiền bảo đảm khai giá chốt vào từng cây ngay lúc tạo đơn (không có route sửa đơn nháp):
    // khách thấy số trước khi gửi đơn, đổi env về sau không ảnh hưởng đơn đã tạo.
    const depositRule = this.declaredDepositRule();
    // Thẻ chậu từng cây (không trùng trong đơn) — khách ghi lên que cắm chậu trước khi giao cây.
    const tagCodes = generateTagCodes(dto.plants.length);

    // D12: vòng retry NẰM NGOÀI transaction — mỗi lần thử là 1 transaction riêng.
    // (Trong 1 transaction, INSERT trùng làm transaction hỏng → lần thử sau cũng lỗi.)
    for (let attempt = 1; attempt <= ORDER_CODE_MAX_RETRY; attempt++) {
      try {
        return await this.dataSource.transaction(async (manager) => {
          const order = manager.create(ServiceOrder, {
            orderCode: generateOrderCode(),
            customerId: customer.id,
            providerId: pkg.providerId,
            servicePackageId: pkg.id,
            status: 'DRAFT',
            plantCount: dto.plants.length,
            basePriceSnapshot: pkg.basePrice,
            pickupFeeSnapshot: String(pickupFee),
            durationDaysSnapshot: pkg.durationDays,
            reportFrequencySnapshot: pkg.reportFrequencyDays,
            // Gói chi tiết (lộ trình, gồm / không gồm, điều kiện…) chụp tại đây: vườn sửa gói sau không đổi đơn.
            packageSnapshot: snapshotCarePlan(pkg),
            provisionalTotal: provisionalTotal.toString(),
            scheduledPickupAt,
            pickupAddress: dto.pickupAddress?.trim() || null,
            pickupGpsLat: String(dto.pickupGpsLat),
            pickupGpsLng: String(dto.pickupGpsLng),
            // Đúng số km vừa dùng để tính pickupFeeSnapshot (đã làm tròn 2 số lẻ ở DistanceService).
            pickupDistanceKm: km.toFixed(2),
            customerNote: dto.customerNote ?? null,
            plants: dto.plants.map((plant, index) => {
              // Khai giá mà quên set cờ → server tự hiểu là có khai.
              const isValueDeclared =
                plant.declaredValue !== undefined ||
                (plant.isValueDeclared ?? false);
              const declaredValue = plant.declaredValue ?? null;
              return manager.create(Plant, {
                name: plant.name,
                tagCode: tagCodes[index],
                speciesName: plant.speciesName ?? null,
                isValueDeclared,
                declaredValue,
                declaredDeposit: declaredDepositFor(
                  { isValueDeclared, declaredValue },
                  BigInt(pkg.basePrice),
                  depositRule,
                ).toString(),
              });
            }),
          });
          const saved = await manager.save(order); // cascade insert plants cùng transaction
          return {
            ...saved,
            declaredDepositTotal: this.sumDeclaredDeposit(saved.plants),
          };
        });
      } catch (err) {
        if (
          attempt < ORDER_CODE_MAX_RETRY &&
          (err as { code?: string }).code === PG_UNIQUE_VIOLATION
        ) {
          continue; // orderCode trùng (~1/4,3 tỷ) → sinh mã khác, transaction mới
        }
        throw err;
      }
    }
    throw new InternalServerErrorException('ORDER_CODE_GENERATION_FAILED');
  }

  /**
   * POST /orders/:id/plants/:plantId/initial-photos — thêm ảnh hiện trạng.
   * Chỉ chủ đơn (sai chủ → 404 chống IDOR), chỉ khi đơn còn DRAFT.
   * Ảnh append-only — bằng chứng gốc khi tranh chấp, không có API sửa/xóa.
   */
  async addInitialPhoto(
    accountId: string,
    orderId: string,
    plantId: string,
    dto: AddInitialPhotoDto,
  ) {
    const order = await this.getOwnedOrderAsCustomer(accountId, orderId);
    if (order.status !== 'DRAFT') {
      throw new ConflictException('ORDER_NOT_EDITABLE');
    }
    const plant = await this.plantRepo.findOne({
      where: { id: plantId, serviceOrderId: order.id },
    });
    if (!plant) {
      throw new NotFoundException('PLANT_NOT_FOUND');
    }
    const analysis = await this.plantRecognition.enrich(
      dto.photoUrl,
      dto.analysis ?? null,
    );
    return this.photoRepo.save(
      this.photoRepo.create({
        plantId: plant.id,
        photoUrl: dto.photoUrl,
        caption: dto.caption ?? null,
        analysis,
      }),
    );
  }

  /**
   * POST /orders/:id/submit — gửi đơn cho nhà vườn.
   * Điều kiện: DRAFT + MỌI cây có ≥ 1 ảnh (1 query GROUP BY, không N+1).
   * 1 transaction: DRAFT → PENDING_PROVIDER + tạo negotiation chờ provider trả lời.
   */
  async submitOrder(accountId: string, orderId: string) {
    const order = await this.getOwnedOrderAsCustomer(accountId, orderId);
    assertTransition(order.status, 'PENDING_PROVIDER');
    // Giờ hẹn phải còn HƠN 3 giờ: ba hạn chờ (vườn trả lời, ký, thanh toán) đều đóng ở mốc giờ hẹn − 3 giờ,
    // hẹn gần hơn thì đơn hết hạn ngay lúc gửi.
    if (isPickupTooSoon(order.scheduledPickupAt, new Date())) {
      throw new BadRequestException('PICKUP_TOO_SOON');
    }

    const plants = await this.plantRepo.find({
      where: { serviceOrderId: order.id },
    });
    const counts = await this.photoRepo
      .createQueryBuilder('photo')
      .select('photo.plant_id', 'plantId')
      .addSelect('COUNT(*)', 'count')
      .where('photo.plant_id IN (:...plantIds)', {
        plantIds: plants.map((plant) => plant.id),
      })
      .groupBy('photo.plant_id')
      .getRawMany<{ plantId: string; count: string }>();
    const photographed = new Set(counts.map((row) => row.plantId));
    const missing = plants.filter((plant) => !photographed.has(plant.id));
    if (missing.length > 0) {
      throw new BadRequestException({
        message: 'MISSING_INITIAL_PHOTO',
        plants: missing.map((plant) => ({ id: plant.id, name: plant.name })),
      });
    }

    // D5: khoá dòng đơn + kiểm lại trạng thái trong transaction — bấm "gửi đơn"
    // 2 lần cùng lúc chỉ 1 request đi tiếp (không lật trạng thái, không 500 vì unique).
    const saved = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked || locked.status !== 'DRAFT') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      // Kiểm lại sau khoá với cùng `now` dùng để tính hạn: request chờ khoá lâu không thể sinh ra
      // hạn vườn trả lời đã nằm trong quá khứ.
      const now = new Date();
      if (isPickupTooSoon(locked.scheduledPickupAt, now)) {
        throw new BadRequestException('PICKUP_TOO_SOON');
      }
      // Hạn vườn trả lời = sớm hơn trong (lúc gửi + 24 giờ) và (giờ hẹn − 3 giờ); quá hạn → EXPIRED.
      locked.providerRespondDueAt = waitDueAt(now, locked.scheduledPickupAt);
      const next = await this.orderState.apply(
        manager,
        locked,
        'PENDING_PROVIDER',
      );
      await manager.save(
        manager.create(Negotiation, {
          serviceOrderId: order.id,
          providerResponse: null,
        }),
      );
      return next;
    });

    await this.notifications?.notifyOrderProviderSafe(saved, {
      type: 'ORDER_SUBMITTED',
      title: 'Có đơn đặt chăm sóc mới',
      body: `Khách hàng vừa gửi đơn ${saved.orderCode}. Vui lòng phản hồi trước hạn.`,
      refEntity: 'ORDER',
      refId: saved.id,
      metadata: {
        orderId: saved.id,
        orderCode: saved.orderCode,
        status: saved.status,
      },
    });
    return saved;
  }

  /**
   * GET /orders — danh sách đơn PHÍA MÌNH (khách: đơn mình đặt; vườn: đơn gửi tới mình).
   * Không nhận id từ client — phía lọc suy từ JWT (role + accountId), chống IDOR tận gốc.
   */
  async listOrders(accountId: string, role: string, query: QueryOrderDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    // Phạm vi theo JWT: khách → đơn mình đặt; vườn → đơn gửi tới mình (không thấy DRAFT).
    let scope: { column: 'customer_id' | 'provider_id'; id: string };
    if (role === 'CUSTOMER') {
      const customer = await this.customerRepo.findOne({
        where: { accountId },
      });
      if (!customer) {
        throw new NotFoundException('CUSTOMER_PROFILE_NOT_FOUND');
      }
      scope = { column: 'customer_id', id: customer.id };
    } else {
      const provider = await this.providerRepo.findOne({
        where: { accountId },
      });
      if (!provider) {
        throw new NotFoundException('PROVIDER_PROFILE_NOT_FOUND');
      }
      scope = { column: 'provider_id', id: provider.id };
    }

    // Câu gốc dùng chung cho danh sách và bộ đếm: đúng phạm vi + từ khoá `q` (không dấu) trên
    // mã đơn, tên khách, tên gói, tên cây. withSelect = nạp kèm gói/khách/vườn cho danh sách.
    const pattern = likePattern(query.q);
    const scoped = (withSelect: boolean) => {
      const qb = this.orderRepo.createQueryBuilder('o');
      for (const [relation, alias] of [
        ['o.servicePackage', 'servicePackage'],
        ['o.customer', 'customer'],
        ['customer.account', 'account'],
        ['o.provider', 'provider'],
      ] as const) {
        if (withSelect) {
          qb.leftJoinAndSelect(relation, alias);
        } else {
          qb.leftJoin(relation, alias);
        }
      }
      qb.where(`o.${scope.column} = :scopeId`, { scopeId: scope.id });
      if (role === 'PROVIDER') {
        qb.andWhere('o.status <> :draft', { draft: 'DRAFT' });
      }
      if (pattern) {
        qb.andWhere(
          new Brackets((match) => {
            match
              .where(`${unaccentSql('o.orderCode')} LIKE :pattern`)
              .orWhere(`${unaccentSql('account.fullName')} LIKE :pattern`)
              .orWhere(`${unaccentSql('servicePackage.name')} LIKE :pattern`)
              .orWhere(
                `EXISTS (SELECT 1 FROM plants p WHERE p.service_order_id = o.id AND ${unaccentSql('p.name')} LIKE :pattern)`,
              );
          }),
        );
        qb.setParameter('pattern', pattern);
      }
      return qb;
    };

    // Số đơn mỗi trạng thái cho các tab — theo đúng kết quả tìm, KHÔNG lọc status.
    const counted = await scoped(false)
      .select('o.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('o.status')
      .getRawMany<{ status: OrderStatus; count: string }>();
    const statusCounts: Partial<Record<OrderStatus, number>> =
      Object.fromEntries(counted.map((row) => [row.status, Number(row.count)]));

    // Vườn không thấy đơn nháp — DRAFT là không gian riêng của khách.
    if (role === 'PROVIDER' && query.status === 'DRAFT') {
      return { data: [], total: 0, page, limit, statusCounts };
    }

    const listQuery = scoped(true);
    if (query.status) {
      listQuery.andWhere('o.status = :status', { status: query.status });
    }
    // Thêm id để thứ tự ổn định giữa các trang khi trùng giờ.
    if (query.sort === 'oldest') {
      listQuery.orderBy('o.createdAt', 'ASC').addOrderBy('o.id', 'ASC');
    } else if (query.sort === 'pickupSoon') {
      listQuery.orderBy('o.scheduledPickupAt', 'ASC').addOrderBy('o.id', 'ASC');
    } else {
      listQuery.orderBy('o.createdAt', 'DESC').addOrderBy('o.id', 'DESC');
    }
    // Chỉ join quan hệ nhiều-một nên offset/limit đếm đúng theo đơn.
    const [data, total] = await listQuery
      .offset((page - 1) * limit)
      .limit(limit)
      .getManyAndCount();

    // Tên cây + phiên NHẬN cây mới nhất: nạp gộp một lần cho cả trang, không truy vấn từng đơn.
    const ids = data.map((order) => order.id);
    // Gói đã bị vườn xoá (xoá mềm) không theo được câu nối ở trên → nạp riêng tên, đơn cũ vẫn hiện đúng gói.
    const deletedPackageIds = data
      .filter((order) => !order.servicePackage)
      .map((order) => order.servicePackageId);
    const deletedPackages =
      deletedPackageIds.length > 0
        ? await this.packageRepo.find({
            where: { id: In(deletedPackageIds) },
            select: { id: true, name: true },
            withDeleted: true,
          })
        : [];
    const deletedPackageOf = new Map(
      deletedPackages.map((pkg) => [pkg.id, { id: pkg.id, name: pkg.name }]),
    );
    const [plants, handovers] =
      ids.length > 0
        ? await Promise.all([
            this.plantRepo.find({
              where: { serviceOrderId: In(ids) },
              select: { serviceOrderId: true, name: true },
              order: { createdAt: 'ASC' },
            }),
            this.dataSource
              .getRepository(Handover)
              .createQueryBuilder('h')
              .select('h.service_order_id', 'serviceOrderId')
              .addSelect('h.status', 'status')
              .addSelect('h.customer_confirm_due_at', 'customerConfirmDueAt')
              .distinctOn(['h.service_order_id'])
              .where('h.service_order_id IN (:...ids)', { ids })
              .andWhere('h.handover_type = :type', { type: 'IN' })
              .orderBy('h.service_order_id')
              .addOrderBy('h.created_at', 'DESC')
              .getRawMany<{
                serviceOrderId: string;
                status: Handover['status'];
                customerConfirmDueAt: Date | null;
              }>(),
          ])
        : [[], []];
    const handoverOf = new Map(
      handovers.map((row) => [row.serviceOrderId, row]),
    );
    const overdueFacts = await this.loadListOverdueFacts(data);
    const now = new Date();

    return {
      // KHÔNG spread `customer`/`provider` nguyên entity sang bên kia của đơn:
      // customer kèm Account (passwordHash, SĐT mã hoá...), provider kèm STK ngân hàng,
      // ảnh CCCD, GPKD, ghi chú admin. Chỉ giữ field hiển thị:
      // - FE provider đọc `customer.account.fullName`;
      // - Mobile customer đọc `provider.gardenName` (= displayName của vườn).
      // abandonedByAccountId: id tài khoản Admin chốt "khách bỏ cây" — không đưa ra cho khách / vườn.
      data: data.map(({ customer, provider, ...listed }) => {
        const { abandonedByAccountId: _abandonedBy, ...order } = listed;
        // App và web đọc servicePackage.name ở thẻ đơn.
        const servicePackage =
          order.servicePackage ??
          deletedPackageOf.get(order.servicePackageId) ??
          null;
        return {
          ...order,
          servicePackage,
          customer: customer
            ? {
                id: customer.id,
                account: { fullName: customer.account?.fullName ?? null },
              }
            : null,
          provider: provider
            ? {
                id: provider.id,
                displayName: provider.displayName,
                gardenName: provider.displayName,
                address: provider.address,
              }
            : null,
          servicePackageName: servicePackage?.name ?? null,
          customerName: customer?.account?.fullName ?? null,
          gardenName: provider?.displayName ?? null,
          // Tên các cây của đơn (thẻ đơn hiện được, ô tìm cũng tìm theo tên cây).
          plantNames: plants
            .filter((plant) => plant.serviceOrderId === order.id)
            .map((plant) => plant.name),
          // Trạng thái phiên NHẬN cây mới nhất (giống chi tiết đơn); chưa có → null.
          handoverStatus: handoverOf.get(order.id)?.status ?? null,
          deadlines: buildDeadlines(order, handoverOpenBeforeMs(this.config)),
          // Đơn đã qua hạn mà bộ quét (1 phút/lần) chưa kịp xử → app hiện "Đã hết hạn – đang xử lý", khoá nút.
          isOverdue: isOrderOverdue(
            {
              ...order,
              inHandover: handoverOf.get(order.id) ?? null,
              outHandover: overdueFacts.outHandovers.get(order.id) ?? null,
              securityDeposit: overdueFacts.deposits.get(order.id) ?? null,
              dispute: overdueFacts.disputes.get(order.id) ?? null,
            },
            now,
          ),
        };
      }),
      total,
      page,
      limit,
      statusCounts,
    };
  }

  /**
   * Dữ kiện phụ để tính isOverdue cho một trang danh sách — mỗi loại một câu gộp, chỉ chạy khi trang
   * có đơn ở trạng thái cần nó: phiên TRẢ cây đang mở (RETURN_AWAITING_CONFIRM), tiền bảo đảm còn
   * PENDING (HANDOVER_AWAITING_CONFIRM), tranh chấp (DISPUTED). Phiên NHẬN cây đã nạp sẵn ở listOrders.
   */
  private async loadListOverdueFacts(orders: ServiceOrder[]) {
    const idsIn = (status: OrderStatus) =>
      orders
        .filter((order) => order.status === status)
        .map((order) => order.id);
    const returnIds = idsIn('RETURN_AWAITING_CONFIRM');
    const depositIds = idsIn('HANDOVER_AWAITING_CONFIRM');
    const disputeIds = idsIn('DISPUTED');
    const [outHandovers, deposits, disputes] = await Promise.all([
      returnIds.length > 0
        ? this.dataSource.getRepository(Handover).find({
            where: {
              serviceOrderId: In(returnIds),
              handoverType: 'OUT',
              status: 'AWAITING_CUSTOMER',
            },
          })
        : Promise.resolve([]),
      depositIds.length > 0
        ? this.dataSource.getRepository(SecurityDeposit).find({
            where: { serviceOrderId: In(depositIds), status: 'PENDING' },
          })
        : Promise.resolve([]),
      disputeIds.length > 0
        ? this.dataSource
            .getRepository(Dispute)
            .find({ where: { serviceOrderId: In(disputeIds) } })
        : Promise.resolve([]),
    ]);
    return {
      outHandovers: new Map(outHandovers.map((h) => [h.serviceOrderId, h])),
      deposits: new Map(deposits.map((d) => [d.serviceOrderId, d])),
      disputes: new Map(disputes.map((d) => [d.serviceOrderId, d])),
    };
  }

  /**
   * GET /orders/:id — chi tiết đơn kèm cây + ảnh + negotiation.
   * Chỉ 2 bên trong đơn xem được; người ngoài → 404 (không lộ đơn tồn tại).
   */
  async getOrderDetail(accountId: string, role: string, orderId: string) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId },
      relations: { plants: true },
    });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }

    if (role === 'CUSTOMER') {
      const customer = await this.customerRepo.findOne({
        where: { accountId },
      });
      if (!customer || order.customerId !== customer.id) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
    } else {
      const provider = await this.providerRepo.findOne({
        where: { accountId },
      });
      if (
        !provider ||
        order.providerId !== provider.id ||
        order.status === 'DRAFT' // đơn nháp là không gian riêng của khách
      ) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
    }

    const plantIds = order.plants.map((plant) => plant.id);
    const [
      photos,
      negotiation,
      agreement,
      handover,
      customer,
      provider,
      servicePackage,
    ] = await Promise.all([
      plantIds.length > 0
        ? this.photoRepo
            .createQueryBuilder('photo')
            .where('photo.plant_id IN (:...plantIds)', { plantIds })
            .orderBy('photo.created_at', 'ASC')
            .getMany()
        : Promise.resolve([]),
      this.dataSource
        .getRepository(Negotiation)
        .findOne({ where: { serviceOrderId: order.id } }),
      this.dataSource
        .getRepository(ServiceAgreement)
        .findOne({ where: { serviceOrderId: order.id } }),
      // Luôn là phiên NHẬN cây (IN) — trước đây không lọc chiều, có phiên trả thì trả nhầm.
      this.dataSource.getRepository(Handover).findOne({
        where: { serviceOrderId: order.id, handoverType: 'IN' },
        order: { createdAt: 'DESC' },
      }),
      this.customerRepo.findOne({
        where: { id: order.customerId },
        relations: { account: true },
      }),
      this.providerRepo.findOne({
        where: { id: order.providerId },
        relations: { account: true },
      }),
      this.packageRepo.findOne({
        where: { id: order.servicePackageId },
        select: { id: true, name: true },
        // Vườn xoá gói (xoá mềm) thì đơn đang chạy vẫn phải hiện đúng tên gói.
        withDeleted: true,
      }),
    ]);
    const signatures = agreement
      ? await this.agreementSignatureRepo.find({
          where: { agreementId: agreement.id, signPhase: 'ONLINE' },
          order: { signedAt: 'ASC' },
        })
      : [];

    // Chặng trả cây + tiến độ báo cáo — chỉ THÊM field, không đổi field cũ.
    const [returnHandover, submittedReports] = await Promise.all([
      this.dataSource.getRepository(Handover).findOne({
        where: {
          serviceOrderId: order.id,
          handoverType: 'OUT',
          status: Not('CANCELLED'),
        },
        order: { createdAt: 'DESC' },
      }),
      order.careStartedAt
        ? this.dataSource.getRepository(CareReport).find({
            where: { serviceOrderId: order.id },
            select: { periodIndex: true },
          })
        : Promise.resolve([]),
    ]);
    const assessmentsByHandover = await this.loadAssessments(
      [handover?.id, returnHandover?.id].filter((id): id is string => !!id),
      // Vị trí ảnh chỉ trả cho vườn (để biết còn thiếu ảnh chụp gần nhà khách không); khách không cần.
      role === 'PROVIDER' ? order : null,
    );
    // MỘT `now` cho cả màn chi tiết (tiền, lịch ô, xem trước, đồng hồ).
    const now = new Date();
    const settlement = await this.loadSettlement(order, role, now);
    const pickupFeeComplaint = await loadPickupFeeComplaintView(
      this.dataSource.manager,
      order,
      now,
      role === 'PROVIDER' ? 'PROVIDER' : 'CUSTOMER',
    );
    // Lệnh chi của KHÁCH (tiền hoàn đã chuyển chưa, biên lai) — chỉ khách; vườn không tốn câu query này.
    const customerDisbursements =
      role === 'CUSTOMER'
        ? await loadCustomerDisbursements(this.dataSource.manager, order)
        : [];
    // Lệnh chi của VƯỜN (tiền công, trả lại tiền bảo đảm, tiền khai giá được nhận, tiền chuyển dư) — chỉ vườn.
    const providerDisbursements =
      role === 'PROVIDER'
        ? await loadProviderDisbursements(this.dataSource.manager, order)
        : [];
    // Khoản tiền bảo đảm là việc giữa vườn và nền tảng → khách KHÔNG thấy field này.
    // Lấy khoản mới nhất của đơn (PENDING / PAID / CANCELLED); khách chưa đồng ý biên bản thì null.
    // Với khách chỉ nạp khi đơn chờ tiền bảo đảm — để tính isOverdue, không trả ra.
    const securityDeposit =
      role === 'CUSTOMER' && order.status !== 'HANDOVER_AWAITING_CONFIRM'
        ? null
        : await this.dataSource.getRepository(SecurityDeposit).findOne({
            where: { serviceOrderId: order.id },
            order: { createdAt: 'DESC' },
          });
    // Số đề xuất add-on còn đang mở (chờ khách trả lời / chờ trả tiền / chờ vườn làm) để app hiện chấm báo.
    // Chỉ đọc: đề xuất đã quá hạn không tính, việc ghi EXPIRED để route add-on lo.
    const openAddons = await this.dataSource.getRepository(AddonProposal).find({
      where: {
        serviceOrderId: order.id,
        status: In([...ADDON_OPEN_STATUSES]),
      },
    });
    const openAddonCount = openAddons.filter(
      // Truyền trạng thái đơn: hạn 48 giờ trả lời chỉ chạy khi đơn IN_CARE (đề xuất lúc khám cây).
      (proposal) => overdueReason(proposal, now, order.status) === null,
    ).length;
    // Tranh chấp của đơn (mỗi đơn tối đa một) — chỉ vài field để app biết có tranh chấp và các hạn;
    // nội dung đầy đủ ở GET /orders/:orderId/dispute.
    const dispute = await this.dataSource
      .getRepository(Dispute)
      .findOne({ where: { serviceOrderId: order.id } });

    // Khách xem trước "huỷ bây giờ nhận lại bao nhiêu" — chỉ khi đơn đã thanh toán và vườn chưa mở phiên.
    const cancelPreview =
      role === 'CUSTOMER'
        ? await this.orderCancel.previewCancel(order, now)
        : null;
    // Khách xem trước "không giao cây thì nhận lại bao nhiêu" — chỉ khi đang chờ khách trả lời biên bản nhận cây.
    const declinePreview =
      role === 'CUSTOMER'
        ? await this.orderCancel.previewDecline(order, handover, now)
        : null;
    // Hai thẻ xem trước lấy cây về (thường / "vườn có lỗi") từ MỘT lần tính — chỉ khách; vườn khỏi đọc gì.
    const exitPreviews =
      role === 'CUSTOMER'
        ? await buildExitPreviews(this.dataSource.manager, order, now)
        : { earlyReturnPreview: null, providerFaultPreview: null };

    // abandonedByAccountId: id tài khoản Admin chốt "khách bỏ cây" — không đưa ra cho khách / vườn.
    const { abandonedByAccountId: _abandonedBy, ...orderView } = order;
    return {
      ...orderView,
      // Tên gói để app / web hiện đúng gói đã đặt; số ngày, giá, tần suất đọc ở các cột *Snapshot của đơn.
      servicePackage: servicePackage
        ? { id: servicePackage.id, name: servicePackage.name }
        : null,
      // Các mốc giờ để app hiện đồng hồ đếm. Ba hạn chờ rỗng với đơn tạo trước khi có luật hạn.
      // freeCancelUntil: khách huỷ đơn đã thanh toán miễn phí tới mốc này (giờ hẹn − 3 giờ);
      // noShowFrom: từ mốc này (giờ hẹn + 30 phút) mới báo được "vườn không tới" / "khách vắng nhà".
      deadlines: buildDeadlines(order, handoverOpenBeforeMs(this.config)),
      // Đơn đã qua hạn mà bộ quét (1 phút/lần) chưa kịp xử → app hiện "Đã hết hạn – đang xử lý", khoá nút.
      isOverdue: isOrderOverdue(
        {
          ...order,
          inHandover: handover,
          outHandover: returnHandover,
          securityDeposit,
          dispute,
        },
        now,
      ),
      ...(role === 'CUSTOMER' ? { cancelPreview, declinePreview } : {}),
      // Khiếu nại phí lấy cây của đơn đã huỷ; đơn không thuộc diện khiếu nại → null.
      pickupFeeComplaint,
      settlement,
      ...(role === 'CUSTOMER' ? { customerDisbursements } : {}),
      ...(role === 'PROVIDER' ? { providerDisbursements } : {}),
      // Tiền bảo đảm khai giá khách nộp cùng tiền đơn (từng cây ở plants[].declaredDeposit).
      declaredDepositTotal: this.sumDeclaredDeposit(order.plants),
      // Bản chụp gói chi tiết lúc tạo đơn (lộ trình, gồm / không gồm, điều kiện nhận…); đơn cũ = null.
      packageSnapshot: order.packageSnapshot,
      openAddonCount,
      dispute: dispute
        ? {
            id: dispute.id,
            status: dispute.status,
            outcome: dispute.outcome,
            negotiationDueAt: dispute.negotiationDueAt,
            adminDueAt: dispute.adminDueAt,
          }
        : null,
      // Trạng thái phiên NHẬN cây mới nhất (vd AWAITING_DEPOSIT = chờ vườn nộp tiền bảo đảm); chưa có → null.
      handoverStatus: handover?.status ?? null,
      ...(role === 'CUSTOMER'
        ? {}
        : {
            securityDeposit: securityDeposit
              ? {
                  amount: securityDeposit.amount,
                  status: securityDeposit.status,
                  dueAt: securityDeposit.dueAt,
                }
              : null,
          }),
      plants: order.plants.map((plant) => {
        const plantPhotos = photos.filter(
          (photo) => photo.plantId === plant.id,
        );
        return {
          ...plant,
          // Mức đền của cây (có sau khi vườn chốt biên bản nhận cây; cây bị từ chối = null).
          compensationCap: plant.protectionCap,
          initialPhotos: plantPhotos,
          photos: plantPhotos,
        };
      }),
      customer: customer
        ? {
            id: customer.id,
            accountId: customer.accountId,
            account: customer.account
              ? {
                  id: customer.account.id,
                  fullName: customer.account.fullName,
                  phone: safeDecrypt(this.crypto, customer.account.phone),
                  email: customer.account.email,
                }
              : null,
          }
        : null,
      provider: provider
        ? {
            id: provider.id,
            displayName: provider.displayName,
            gardenName: provider.displayName,
            phone: safeDecrypt(this.crypto, provider.account?.phone),
            address: provider.address,
          }
        : null,
      negotiation,
      agreement: agreement
        ? {
            id: agreement.id,
            agreementNo: agreement.agreementNo,
            status: agreement.status,
            termsSnapshot: {
              ...agreement.termsSnapshot,
              // v3/v2 (SĐT mã hoá) → giải mã & bỏ CCCD/ảnh; snapshot cũ → trả nguyên;
              // hợp đồng rất cũ chưa có parties → dựng từ hồ sơ hiện tại.
              parties:
                readPartySnapshot(
                  agreement.termsSnapshot.parties,
                  this.crypto,
                ) ??
                agreement.termsSnapshot.parties ??
                readPartySnapshot(
                  buildPartySnapshot({ customer, provider }, this.crypto),
                  this.crypto,
                ),
              clauses:
                agreement.termsSnapshot.clauses ?? this.contractClauses(),
            },
            signatures: signatures.map((signature) => ({
              id: signature.id,
              signerRole: signature.signerRole,
              signedAt: signature.signedAt,
            })),
          }
        : null,
      handover: handover
        ? {
            status: handover.status,
            customerConfirmDueAt: handover.customerConfirmDueAt,
            assessments: assessmentsByHandover.get(handover.id) ?? [],
          }
        : null,
      returnHandover: returnHandover
        ? {
            status: returnHandover.status,
            customerConfirmDueAt: returnHandover.customerConfirmDueAt,
            confirmedAt: returnHandover.confirmedAt,
            assessments: assessmentsByHandover.get(returnHandover.id) ?? [],
          }
        : null,
      // Cờ đỏ "hết hạn chăm mà chưa trả" của đơn thường. Đơn đã báo vắng / đã bấm lấy sớm không bật cờ này:
      // đồng hồ của chúng là returnSchedule (returnDueAt, isLate).
      isReturnOverdue:
        order.status === 'IN_CARE' &&
        order.customerAbsentCount === 0 &&
        order.serviceEndAt === null &&
        !!order.careDueAt &&
        now.getTime() > order.careDueAt.getTime(),
      // Đơn có bản chụp gói → cửa sổ nộp ±1 ngày (mốc 3, có missedCount); đơn cũ → luật nộp bù cũ.
      careReportSchedule: order.packageSnapshot
        ? computeWindowReportSchedule({
            status: order.status,
            careStartedAt: order.careStartedAt,
            careDueAt: order.careDueAt,
            serviceEndAt: order.serviceEndAt,
            durationDays: order.durationDaysSnapshot,
            reportFrequencyDays: order.reportFrequencySnapshot,
            submittedPeriods: submittedReports.map((r) => r.periodIndex),
          })
        : computeCareReportSchedule({
            status: order.status,
            careStartedAt: order.careStartedAt,
            careDueAt: order.careDueAt,
            serviceEndAt: order.serviceEndAt,
            reportFrequencyDays: order.reportFrequencySnapshot,
            submittedCount: submittedReports.length,
          }),
      // Chặng trả cây (khách lấy sớm / khách vắng / khách bỏ cây) — contract FE: api-lay-cay-som-fe.html mục 2.
      // Bốn khối luôn có trong response, không áp dụng thì null.
      // Xem trước "lấy cây về sớm bây giờ thì nhận lại bao nhiêu" — chỉ khách, chỉ khi bấm được (khác → null).
      earlyReturnPreview: exitPreviews.earlyReturnPreview,
      // Xem trước "lấy cây về vì vườn có lỗi" — chỉ khách, chỉ khi cửa đang mở (bỏ báo cáo liên tiếp ≥ 6 ngày, hoặc
      // phản ánh thành lỗi vườn còn trong 48 giờ). Cửa mở thì `earlyReturnPreview` cùng số.
      providerFaultPreview: exitPreviews.providerFaultPreview,
      earlyReturn: await buildEarlyReturnView(
        this.dataSource.manager,
        order,
        now,
      ),
      // Lịch ô (cây, ngày) của đơn từ lúc đang chăm — cả hai bên (chưa bấm: tính như chăm đủ gói).
      labor: await buildLaborView(this.dataSource.manager, order, now),
      returnSchedule: buildReturnSchedule(order, role, now),
      abandonment: buildAbandonment(order),
      // "Việc của bạn" (chốt 21/12): 1 dòng ai đang phải làm gì, trước mấy giờ — chỉ đọc lại các hạn ở trên.
      // Khách thấy HẠN nộp tiền bảo đảm của vườn, không thấy số tiền.
      nextAction: buildNextAction(
        {
          order,
          signedRoles: signatures.map((signature) => signature.signerRole),
          inHandover: handover
            ? {
                status: handover.status,
                customerConfirmDueAt: handover.customerConfirmDueAt,
                keepsPickupFee:
                  handover.status !== 'AWAITING_CUSTOMER' ||
                  (await this.orderCancel.declineRefund(
                    this.dataSource.manager,
                    order,
                    handover.id,
                  )) === 'KEEP_PICKUP_FEE',
              }
            : null,
          securityDepositDueAt:
            securityDeposit?.status === 'PENDING'
              ? securityDeposit.dueAt
              : null,
          handoverOpenFrom: handoverOpenFrom(
            order.scheduledPickupAt,
            handoverOpenBeforeMs(this.config),
          ),
          outHandover: returnHandover
            ? {
                status: returnHandover.status,
                customerConfirmDueAt: returnHandover.customerConfirmDueAt,
              }
            : null,
          dispute,
          addons: openAddons,
          reportPeriods:
            order.packageSnapshot &&
            order.careStartedAt &&
            order.reportFrequencySnapshot > 0
              ? reportPeriodStates({
                  durationDays: order.durationDaysSnapshot,
                  reportFrequencyDays: order.reportFrequencySnapshot,
                  careStartedAt: order.careStartedAt,
                  serviceEndAt: order.serviceEndAt,
                  orderStatus: order.status,
                  submittedPeriods: submittedReports.map((r) => r.periodIndex),
                  now,
                })
              : null,
        },
        role === 'CUSTOMER' ? 'CUSTOMER' : 'PROVIDER',
        now,
      ),
    };
  }

  /**
   * Khối tiền của đơn cho màn chi tiết — ĐỌC số đã lưu (hoá đơn, sổ ký quỹ, lệnh chi), không tính lại.
   * Phần khách thấy: `loadCustomerSettlement` (chưa có hoá đơn → null).
   * Phần của vườn chỉ vườn thấy, và chỉ khi đơn COMPLETED.
   * Đơn mẫu 2 cây × 200.000, phí lấy cây 60.000: khách 484.000; vườn bị trừ 48.000, nhận 412.000.
   * Thêm add-on 100.000 đã làm: khách 590.000; vườn bị trừ 60.000, nhận 500.000.
   */
  private async loadSettlement(order: ServiceOrder, role: string, now: Date) {
    const customerPart = await loadCustomerSettlement(
      this.dataSource.manager,
      order.id,
    );
    if (!customerPart || role !== 'PROVIDER' || order.status !== 'COMPLETED') {
      return customerPart;
    }

    // Cùng hàm với response vườn bấm đồng ý đề nghị tranh chấp → hai chỗ luôn cùng hình dạng.
    return loadProviderSettlement(
      this.dataSource.manager,
      order,
      customerPart,
      now,
    );
  }

  /**
   * Kết quả kiểm từng cây theo phiên bàn giao: mỗi cây lấy bản ghi MỚI NHẤT
   * (kiểm lại thì thêm dòng mới), kèm ảnh — để khách so lúc nhận và lúc trả.
   */
  private async loadAssessments(
    handoverIds: string[],
    pickup: PickupPoint | null,
  ) {
    const result = new Map<
      string,
      Array<{
        plantId: string;
        checklist: Record<string, unknown>;
        note: string | null;
        // Phiếu chấm Lá / Thân / Rễ + bộ phận ghi trên cờ (17/12/2026); bản ghi cũ = null.
        leafCondition: string | null;
        stemCondition: string | null;
        rootCondition: string | null;
        riskParts: string[] | null;
        // Lý do vườn từ chối cây (28/12/2026); không từ chối / bản ghi cũ = null.
        rejectReason: string | null;
        assessedAt: Date;
        photos: Array<{
          photoUrl: string;
          caption: string | null;
          evidenceType: string | null;
          gpsLat?: string | null;
          gpsLng?: string | null;
          distanceM?: number | null;
        }>;
      }>
    >();
    if (handoverIds.length === 0) return result;
    const rows = await this.dataSource
      .getRepository(PlantAssessment)
      .createQueryBuilder('pa')
      .where('pa.handover_id IN (:...handoverIds)', { handoverIds })
      .orderBy('pa.created_at', 'DESC')
      .getMany();
    const latest = new Map<string, PlantAssessment>();
    for (const row of rows) {
      const key = `${row.handoverId}|${row.plantId}`;
      if (!latest.has(key)) latest.set(key, row);
    }
    const ids = [...latest.values()].map((row) => row.id);
    const photos = ids.length
      ? await this.dataSource
          .getRepository(AssessmentPhoto)
          .createQueryBuilder('ap')
          .where('ap.assessment_id IN (:...ids)', { ids })
          .orderBy('ap.created_at', 'ASC')
          .getMany()
      : [];
    for (const row of latest.values()) {
      const list = result.get(row.handoverId!) ?? [];
      list.push({
        plantId: row.plantId,
        checklist: row.checklist,
        note: row.note,
        leafCondition: row.leafCondition,
        stemCondition: row.stemCondition,
        rootCondition: row.rootCondition,
        riskParts: row.riskParts,
        rejectReason: row.rejectReason,
        assessedAt: row.createdAt,
        photos: photos
          .filter((photo) => photo.assessmentId === row.id)
          .map((photo) => ({
            photoUrl: photo.photoUrl,
            caption: photo.caption,
            evidenceType: photo.evidenceType,
            ...(pickup
              ? {
                  gpsLat: photo.gpsLat,
                  gpsLng: photo.gpsLng,
                  distanceM: photoDistanceM(photo, pickup),
                }
              : {}),
          })),
      });
      result.set(row.handoverId!, list);
    }
    return result;
  }

  /**
   * GET /orders/:id/agreement/contract — hợp đồng điện tử đầy đủ.
   * Trả về JSON gồm: thông tin hai bên, danh sách cây, mức bồi thường 100%,
   * 9 điều khoản, chính sách bồi thường, chữ ký điện tử, và HTML hợp đồng.
   */
  async getContractDetail(accountId: string, role: string, orderId: string) {
    // 1. Kiểm tra quyền truy cập (chỉ 2 bên trong đơn)
    const order = await this.getOrderAsParty(accountId, role, orderId);

    // 2. Load agreement
    const agreement = await this.dataSource
      .getRepository(ServiceAgreement)
      .findOne({ where: { serviceOrderId: order.id } });
    if (!agreement) {
      throw new NotFoundException('AGREEMENT_NOT_FOUND');
    }

    // 3. Load plants, initial photos, customer, provider, signatures song song
    const plants = await this.plantRepo.find({
      where: { serviceOrderId: order.id },
      order: { createdAt: 'ASC' },
    });

    const plantIds = plants.map((p) => p.id);
    const photos =
      plantIds.length > 0
        ? await this.photoRepo.find({ where: { plantId: In(plantIds) } })
        : [];

    const photosByPlantId = new Map<string, string[]>();
    for (const ph of photos) {
      const list = photosByPlantId.get(ph.plantId) ?? [];
      list.push(ph.photoUrl);
      photosByPlantId.set(ph.plantId, list);
    }

    const ekycRepo = this.dataSource.getRepository(EkycRecord);
    const [customer, provider, allSignatures, servicePackage] =
      await Promise.all([
        this.customerRepo.findOne({
          where: { id: order.customerId },
          relations: { account: true },
        }),
        this.providerRepo.findOne({
          where: { id: order.providerId },
          relations: { account: true },
        }),
        this.agreementSignatureRepo.find({
          where: { agreementId: agreement.id },
          order: { signedAt: 'ASC' },
        }),
        this.packageRepo.findOne({
          where: { id: order.servicePackageId },
          withDeleted: true, // gói đã bị vườn xoá vẫn phải có tên trong hợp đồng
        }),
      ]);

    if (!customer || !provider) {
      throw new InternalServerErrorException('PARTY_PROFILE_NOT_FOUND');
    }

    // Hợp đồng mới (snapshot v3): thông tin 2 bên lấy từ bản ĐÓNG BĂNG lúc ACCEPT — hồ sơ đổi sau
    // này không làm hợp đồng đã ký đổi theo. Hợp đồng cũ chưa có v2/v3: đọc hồ sơ hiện tại.
    const frozenParties = readPartySnapshot(
      agreement.termsSnapshot.parties,
      this.crypto,
    );

    const [customerEkyc] = frozenParties
      ? [null]
      : await Promise.all([
          ekycRepo.findOne({ where: { accountId: customer.accountId } }),
        ]);

    // Ưu tiên chữ ký giai đoạn bàn giao thực tế (HANDOVER) nếu có
    const handoverSigs = allSignatures.filter(
      (s) => s.signPhase === 'HANDOVER',
    );
    const effectiveSignatures =
      handoverSigs.length > 0
        ? handoverSigs
        : allSignatures.filter((s) => s.signPhase === 'ONLINE');

    // 4. Delegate cho ContractTemplateService build toàn bộ
    return this.contractTemplate.buildContractData({
      agreement: {
        agreementNo: agreement.agreementNo,
        status: agreement.status,
        termsSnapshot: agreement.termsSnapshot,
        createdAt: agreement.createdAt,
      },
      order: {
        orderCode: order.orderCode,
        basePriceSnapshot: order.basePriceSnapshot,
        pickupFeeSnapshot: order.pickupFeeSnapshot,
        plantCount: order.plantCount,
        provisionalTotal: order.provisionalTotal,
        durationDaysSnapshot: order.durationDaysSnapshot,
        reportFrequencySnapshot: order.reportFrequencySnapshot,
        scheduledPickupAt: order.scheduledPickupAt,
        pickupAddress: order.pickupAddress,
      },
      plants: plants.map((p) => ({
        name: p.name,
        // Thẻ chậu — để phần hợp đồng (NhatHuy) in cột mã thẻ ở danh sách cây.
        tagCode: p.tagCode,
        speciesName: p.speciesName,
        declaredValue: p.declaredValue,
        isValueDeclared: p.isValueDeclared,
        initialPhotos: photosByPlantId.get(p.id) ?? [],
      })),
      servicePackageName: servicePackage?.name ?? 'N/A',
      customerParty: frozenParties?.customer ?? {
        fullName:
          customer.account?.fullName ??
          customerEkyc?.fullNameExtracted ??
          'Chưa cung cấp',
        dateOfBirth:
          customer.dateOfBirth ?? customerEkyc?.dateOfBirth ?? 'Chưa cung cấp',
        placeOfOrigin:
          customer.placeOfOrigin ??
          customerEkyc?.placeOfOrigin ??
          'Chưa cung cấp',
        address:
          customer.address ??
          customer.defaultPickupAddress ??
          customerEkyc?.placeOfResidence ??
          'Chưa cung cấp',
        phone: this.safeDecrypt(customer.account?.phone) ?? 'Chưa cung cấp',
      },
      providerParty: frozenParties?.provider ?? {
        fullName:
          provider.account?.fullName ?? provider.displayName ?? 'Chưa cung cấp',
        dateOfBirth: provider.dateOfBirth ?? 'Chưa cung cấp',
        placeOfOrigin: provider.placeOfOrigin ?? 'Chưa cung cấp',
        address: provider.address ?? 'Chưa cung cấp',
        phone: this.safeDecrypt(provider.account?.phone) ?? 'Chưa cung cấp',
      },
      signatures: effectiveSignatures.map((s) => ({
        signerRole: s.signerRole,
        signedAt: s.signedAt,
        signatureHash: s.signatureHash,
        ipAddress: s.ipAddress,
      })),
    });
  }

  /**
   * POST /orders/:id/negotiation/respond — vườn quyết ACCEPT/REJECT.
   * ACCEPT (1 transaction): negotiation + tạo hợp đồng PENDING (termsSnapshot
   * chụp điều khoản tại thời điểm này) + đơn → AGREEMENT_PENDING.
   * REJECT (1 transaction): negotiation + đơn → REJECTED (terminal — muốn tiếp
   * tục thì khách tạo đơn mới).
   * Giá gói đã khoá: Nhận đơn không đổi provisional_total (chốt 01/12/2026).
   */
  async respondNegotiation(
    accountId: string,
    orderId: string,
    dto: RespondNegotiationDto,
  ) {
    const provider = await this.providerRepo.findOne({
      where: { accountId },
      relations: { account: true },
    });
    if (!provider) {
      throw new NotFoundException('PROFILE_NOT_FOUND');
    }
    if (provider.verificationStatus !== 'APPROVED') {
      throw new ForbiddenException('PROFILE_NOT_APPROVED');
    }
    // ACCEPT tạo hợp đồng ngay → Bên B phải có SĐT + số CCCD (REJECT thì không cần).
    if (dto.response === 'ACCEPT') {
      assertProviderIdentityComplete(provider);
      // Nhận đơn → sẽ có tiền công / tiền bảo đảm phải chi về vườn. Vườn duyệt từ trước luật 21/11
      // có thể chưa khai ngân hàng → chặn ở đây (REJECT thì không cần).
      if (!hasBankInfo(provider)) {
        throw new ConflictException('PROVIDER_BANK_INFO_REQUIRED');
      }
    }
    const order = await this.orderRepo.findOne({
      where: { id: orderId, providerId: provider.id },
      relations: { plants: true },
    });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    const customer = await this.customerRepo.findOne({
      where: { id: order.customerId },
      relations: { account: true },
    });
    if (!customer)
      throw new InternalServerErrorException('CUSTOMER_PROFILE_NOT_FOUND');
    // Khách cũ có thể chưa khai số CCCD trong hồ sơ → snapshot fallback bản đọc từ eKYC.
    const customerEkyc =
      dto.response === 'ACCEPT'
        ? await this.dataSource
            .getRepository(EkycRecord)
            .findOne({ where: { accountId: customer.accountId } })
        : null;

    // D5: khoá dòng + kiểm lại trạng thái trong transaction — vườn bấm 2 lần
    // (hoặc ACCEPT+REJECT chồng nhau) chỉ 1 request thắng, không lật trạng thái terminal.
    const target = dto.response === 'REJECT' ? 'REJECTED' : 'AGREEMENT_PENDING';
    assertTransition(order.status, target);

    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked || locked.status !== 'PENDING_PROVIDER') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      // Quá hạn trả lời (bộ quét chưa kịp chuyển EXPIRED) → không nhận, không từ chối được nữa.
      const now = new Date();
      if (isPastDue(locked.providerRespondDueAt, now)) {
        throw new ConflictException('ORDER_DEADLINE_PASSED');
      }

      if (dto.response === 'REJECT') {
        await manager.update(
          Negotiation,
          { serviceOrderId: order.id },
          { providerResponse: 'REJECT' },
        );
        await this.orderState.apply(manager, locked, 'REJECTED');
        return { status: locked.status };
      }

      // Giá gói đã khoá: provisionalTotal giữ nguyên = giá gói × số cây (gán lúc tạo đơn).

      // Lock only the order row. Loading a one-to-many relation together with
      // FOR UPDATE makes TypeORM emit a LEFT JOIN that PostgreSQL rejects.
      const plants = await manager.find(Plant, {
        where: { serviceOrderId: locked.id },
        order: { createdAt: 'ASC' },
      });
      if (plants.length !== locked.plantCount) {
        throw new InternalServerErrorException('ORDER_PLANTS_INCONSISTENT');
      }
      locked.plants = plants;

      await manager.update(
        Negotiation,
        { serviceOrderId: order.id },
        {
          providerResponse: 'ACCEPT',
          // Cột lịch sử: từ 01/12/2026 vườn không đề xuất giá nữa → luôn null.
          proposedTotal: null,
          pickupLocation: dto.pickupLocation ?? null,
          providerNote: dto.providerNote ?? null,
        },
      );
      // Hợp đồng phải tồn tại TRƯỚC chữ ký đầu tiên (FK của agreement_signatures).
      const agreement = await manager.save(
        manager.create(ServiceAgreement, {
          serviceOrderId: order.id,
          agreementNo: generateAgreementNo(),
          termsSnapshot: this.buildTermsSnapshot(
            locked,
            dto,
            buildPartySnapshot(
              {
                customer,
                provider,
                customerEkyc,
              },
              this.crypto,
            ),
          ),
          status: 'PENDING',
        }),
      );
      // Hạn hai bên ký = sớm hơn trong (lúc vườn nhận + 24 giờ) và (giờ hẹn − 3 giờ); quá hạn → CANCELLED.
      locked.agreementDueAt = waitDueAt(now, locked.scheduledPickupAt);
      // apply lưu hạn ký cùng lần đổi trạng thái (giá không đổi khi Nhận đơn).
      await this.orderState.apply(manager, locked, 'AGREEMENT_PENDING');
      return {
        status: locked.status,
        agreementId: agreement.id,
        // Tiền bảo đảm DỰ KIẾN vườn phải nộp lúc nhận cây nếu nhận hết mọi cây, để vườn chuẩn bị tiền:
        // Σ mức đền (giá khai nếu có khai, không thì 2 × giá gói). Đơn mẫu 3.000.000 + 400.000 = 3.400.000.
        // Số thật chốt lúc vườn chốt biên bản (cây bị từ chối không tính).
        estimatedSecurityDeposit: sumCompensationCaps(
          plants,
          BigInt(locked.basePriceSnapshot),
        ).toString(),
      };
    });

    if (dto.response === 'REJECT') {
      await this.notifications?.sendSafe({
        accountId: customer.accountId,
        type: 'ORDER_REJECTED',
        title: 'Đơn đặt chăm sóc bị từ chối',
        body: `Nhà vườn đã từ chối đơn ${order.orderCode}.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata: { orderId: order.id, orderCode: order.orderCode },
      });
    } else {
      await this.notifications?.sendSafe({
        accountId: customer.accountId,
        type: 'ORDER_ACCEPTED',
        title: 'Nhà vườn đã chấp nhận đơn',
        body: `Đơn ${order.orderCode} đã được nhà vườn chấp nhận và tạo hợp đồng. Vui lòng xem xét và ký hợp đồng.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata: {
          orderId: order.id,
          orderCode: order.orderCode,
          agreementId: 'agreementId' in result ? result.agreementId : undefined,
        },
      });
    }

    return result;
  }

  /**
   * POST /orders/:id/agreement/sign — 1 endpoint cho cả 2 vai, signerRole lấy
   * từ JWT (không ký hộ được). Idempotent nhờ UNIQUE(agreement, role, phase).
   * Chữ ký thứ 2 (1 transaction): hợp đồng SIGNED + sinh payment components
   * (PACKAGE_PRICE + PICKUP_FEE nếu > 0 + DECLARED_DEPOSIT nếu > 0) + khóa giá tạm + đơn → AWAITING_PAYMENT.
   */
  async signAgreement(
    accountId: string,
    role: string,
    orderId: string,
    ip: string | undefined,
  ) {
    const order = await this.getOrderAsParty(accountId, role, orderId);
    if (order.status !== 'AGREEMENT_PENDING') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    // Quá hạn ký (bộ quét chưa kịp huỷ đơn) → không ký được nữa. Kiểm nhanh; quyết định ở trong khoá.
    if (isPastDue(order.agreementDueAt, new Date())) {
      throw new ConflictException('ORDER_DEADLINE_PASSED');
    }
    const signerRole = role as 'CUSTOMER' | 'PROVIDER';

    // Toàn bộ trong 1 transaction. Thứ tự khoá: ĐƠN trước, HỢP ĐỒNG sau — cùng thứ tự với huỷ đơn
    // (closeOrder khoá đơn rồi mới update hợp đồng). Ngược lại thì vườn ký đúng lúc khách huỷ sẽ
    // deadlock, Postgres giết một bên → 500. Khoá đơn cũng tuần tự hoá 2 bên bấm ký cùng lúc.
    const result = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, order.id);
      if (!locked || locked.status !== 'AGREEMENT_PENDING') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      // Kiểm lại hạn SAU khoá: request chờ khoá lâu có thể đã trôi qua hạn ký.
      const now = new Date();
      if (isPastDue(locked.agreementDueAt, now)) {
        throw new ConflictException('ORDER_DEADLINE_PASSED');
      }
      const agreement = await manager.findOne(ServiceAgreement, {
        where: { serviceOrderId: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!agreement) {
        throw new InternalServerErrorException('AGREEMENT_NOT_FOUND');
      }

      const existing = await manager.find(AgreementSignature, {
        where: { agreementId: agreement.id, signPhase: 'ONLINE' },
      });
      const signedRoles = existing.map((sig) => sig.signerRole);
      if (signedRoles.includes(signerRole)) {
        return {
          alreadySigned: true,
          signed: signedRoles,
          waitingFor: this.waitingFor(signedRoles),
        };
      }

      const signedAt = now;
      await manager.save(
        manager.create(AgreementSignature, {
          agreementId: agreement.id,
          signerId: accountId,
          signerRole,
          signPhase: 'ONLINE' as const,
          signedAt,
          signatureHash: createHash('sha256')
            .update(
              `${agreement.id}|${accountId}|ONLINE|${signedAt.toISOString()}`,
            )
            .digest('hex'),
          ipAddress: ip ?? null,
        }),
      );

      const allSigned = [...signedRoles, signerRole];
      if (allSigned.length < 2) {
        return { signed: allSigned, waitingFor: this.waitingFor(allSigned) };
      }

      // Đủ 2 chữ ký — chốt: hợp đồng SIGNED, sinh khoản phải trả, khóa giá tạm. Đơn đã khoá + kiểm
      // trạng thái ở đầu transaction nên không ai đổi được nó giữa chừng.
      const awaiting = await this.orderState.apply(
        manager,
        locked,
        'AWAITING_PAYMENT',
      );
      agreement.status = 'SIGNED';
      await manager.save(agreement);

      // Phí dịch vụ 6% khách trả thêm, chỉ tính trên giá gói (không trên phí lấy cây).
      // Chốt vào component lúc ký → QR/webhook đọc lại đúng số này, đổi tỷ lệ sau không ảnh hưởng đơn đã ký.
      const customerFee = customerFeeFor(BigInt(locked.provisionalTotal));
      const components = [
        manager.create(PaymentComponent, {
          serviceOrderId: locked.id,
          componentType: 'PACKAGE_PRICE' as const,
          amount: locked.provisionalTotal,
          customerFee: customerFee.toString(),
          status: 'PENDING' as const,
        }),
      ];
      // Phí ship = 0 thì không tạo dòng component thừa.
      if (BigInt(locked.pickupFeeSnapshot) > 0n) {
        components.push(
          manager.create(PaymentComponent, {
            serviceOrderId: locked.id,
            componentType: 'PICKUP_FEE' as const,
            amount: locked.pickupFeeSnapshot,
            status: 'PENDING' as const,
          }),
        );
      }
      // Tiền bảo đảm khai giá (đã chốt trên từng cây lúc tạo đơn): tổng > 0 mới có dòng, không phí 6%.
      // Đơn mẫu: cây A khai 3.000.000 → 300.000, QR 484.000 + 300.000 = 784.000.
      const declaredDeposit = BigInt(
        this.sumDeclaredDeposit(
          await manager.find(Plant, { where: { serviceOrderId: locked.id } }),
        ),
      );
      if (declaredDeposit > 0n) {
        components.push(
          manager.create(PaymentComponent, {
            serviceOrderId: locked.id,
            componentType: 'DECLARED_DEPOSIT' as const,
            amount: declaredDeposit.toString(),
            status: 'PENDING' as const,
          }),
        );
      }
      await manager.save(components);

      locked.provisionalLockedAt = now;
      // Hạn khách thanh toán = sớm hơn trong (lúc đủ 2 chữ ký + 24 giờ) và (giờ hẹn − 3 giờ); quá hạn → CANCELLED.
      // Hạn ký đã kiểm > now sau khoá và hạn ký ≤ giờ hẹn − 3 giờ, nên hạn thanh toán luôn ở tương lai.
      locked.paymentDueAt = waitDueAt(now, locked.scheduledPickupAt);
      await manager.save(locked);

      const amountDue = (
        BigInt(locked.provisionalTotal) +
        customerFee +
        BigInt(locked.pickupFeeSnapshot) +
        declaredDeposit
      ).toString();
      return {
        status: awaiting.status,
        amountDue,
        customerFee: customerFee.toString(),
        declaredDeposit: declaredDeposit.toString(),
      };
    });

    if (!('alreadySigned' in result)) {
      if ('waitingFor' in result) {
        const partnerBuild =
          signerRole === 'CUSTOMER'
            ? {
                provider: {
                  type: 'AGREEMENT_SIGNED_BY_PARTNER' as const,
                  title: 'Khách hàng đã ký hợp đồng',
                  body: `Khách hàng đã ký hợp đồng cho đơn ${order.orderCode}. Vui lòng ký xác nhận để hoàn tất.`,
                  refEntity: 'ORDER' as const,
                  refId: order.id,
                  metadata: {
                    orderId: order.id,
                    orderCode: order.orderCode,
                    signedBy: signerRole,
                  },
                },
              }
            : {
                customer: {
                  type: 'AGREEMENT_SIGNED_BY_PARTNER' as const,
                  title: 'Nhà vườn đã ký hợp đồng',
                  body: `Nhà vườn đã ký hợp đồng cho đơn ${order.orderCode}. Vui lòng ký xác nhận để tiếp tục.`,
                  refEntity: 'ORDER' as const,
                  refId: order.id,
                  metadata: {
                    orderId: order.id,
                    orderCode: order.orderCode,
                    signedBy: signerRole,
                  },
                },
              };
        await this.notifications?.notifyOrderPartiesSafe(order, partnerBuild);
      } else if ('status' in result && result.status === 'AWAITING_PAYMENT') {
        await this.notifications?.notifyOrderPartiesSafe(order, {
          customer: {
            type: 'AGREEMENT_COMPLETED',
            title: 'Hợp đồng đã hoàn tất chữ ký',
            body: `Hợp đồng đơn ${order.orderCode} đã đủ hai chữ ký. Vui lòng thanh toán ${formatVnd(result.amountDue)}đ đúng hạn.`,
            refEntity: 'ORDER',
            refId: order.id,
            metadata: {
              orderId: order.id,
              orderCode: order.orderCode,
              amountDue: result.amountDue,
            },
          },
          provider: {
            type: 'AGREEMENT_COMPLETED',
            title: 'Hợp đồng đã hoàn tất chữ ký',
            body: `Hợp đồng đơn ${order.orderCode} đã đủ hai chữ ký và đang chờ khách hàng thanh toán.`,
            refEntity: 'ORDER',
            refId: order.id,
            metadata: { orderId: order.id, orderCode: order.orderCode },
          },
        });
      }
    }

    return result;
  }

  // ---- helpers ----

  // Điều khoản đóng băng tại thời điểm provider ACCEPT — nội dung 2 bên sẽ ký.
  private buildTermsSnapshot(
    order: ServiceOrder,
    negotiation?: RespondNegotiationDto,
    parties?: PartySnapshotV3,
  ) {
    return {
      orderCode: order.orderCode,
      basePriceSnapshot: order.basePriceSnapshot,
      plantCount: order.plantCount,
      provisionalTotal: order.provisionalTotal,
      // Phí 6% khách trả thêm — cùng công thức với lúc thu tiền, để hợp đồng in đúng tổng.
      customerFee: customerFeeFor(BigInt(order.provisionalTotal)).toString(),
      pickupFeeSnapshot: order.pickupFeeSnapshot,
      durationDaysSnapshot: order.durationDaysSnapshot,
      reportFrequencySnapshot: order.reportFrequencySnapshot,
      scheduledPickupAt: order.scheduledPickupAt.toISOString(),
      plants: order.plants.map((plant) => ({
        name: plant.name,
        tagCode: plant.tagCode,
        speciesName: plant.speciesName,
        isValueDeclared: plant.isValueDeclared,
        declaredValue: plant.declaredValue,
      })),
      negotiated: negotiation
        ? {
            // Giữ khoá cho hình dạng snapshot không đổi; giá gói đã khoá (01/12/2026) → luôn null.
            proposedTotal: null,
            pickupLocation: negotiation.pickupLocation ?? null,
            providerNote: negotiation.providerNote ?? null,
          }
        : null,
      parties,
      // Đơn có bản chụp gói chi tiết → hợp đồng có Phụ lục lộ trình + Điều 1 trỏ sang phụ lục.
      carePlan: order.packageSnapshot ?? null,
      clauses: this.contractTemplate.generateClauses({
        withCarePlan: order.packageSnapshot !== null,
      }),
    };
  }

  private contractClauses() {
    return this.contractTemplate.generateClauses();
  }

  private waitingFor(signedRoles: string[]) {
    return (['CUSTOMER', 'PROVIDER'] as const).filter(
      (partyRole) => !signedRoles.includes(partyRole),
    );
  }

  // Load đơn với tư cách 1 TRONG 2 BÊN của đơn (theo role JWT) — người ngoài → 404.
  // Lịch chăm của đơn theo ngày thật (ngày 1 = ngày nhận cây, giờ VN) — chỉ khách / vườn của đơn.
  async getCareCalendar(
    accountId: string,
    role: string,
    orderId: string,
  ): Promise<OrderCareCalendar> {
    const order = await this.getOrderAsParty(accountId, role, orderId);
    const reports = await this.dataSource.getRepository(CareReport).find({
      where: { serviceOrderId: order.id },
      select: {
        id: true,
        periodIndex: true,
        submittedAt: true,
        isLate: true,
        periodCode: true,
      },
    });
    return buildOrderCareCalendar({
      carePlan: order.packageSnapshot,
      durationDays: order.durationDaysSnapshot,
      reportFrequencyDays: order.reportFrequencySnapshot,
      careStartedAt: order.careStartedAt,
      serviceEndAt: order.serviceEndAt,
      orderStatus: order.status,
      reports,
      now: new Date(),
      periodCodeOf: (periodIndex) =>
        periodCode(
          monitoringSecret(this.config.get<string>('MONITORING_CODE_SECRET')),
          order.id,
          periodIndex,
        ),
    });
  }

  private async getOrderAsParty(
    accountId: string,
    role: string,
    orderId: string,
  ) {
    const order = await this.orderRepo.findOne({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    if (role === 'CUSTOMER') {
      const customer = await this.customerRepo.findOne({
        where: { accountId },
      });
      if (!customer || order.customerId !== customer.id) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
    } else {
      const provider = await this.providerRepo.findOne({
        where: { accountId },
      });
      if (!provider || order.providerId !== provider.id) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
    }
    return order;
  }

  // declaredValue phải > 0 (so bằng BigInt). Gói không còn khoảng min/max (BR-113:
  // không đặt trần giá khai; khai cao đã có tiền bảo đảm khai giá — BR-138).
  private assertDeclaredValuePositive(plant: CreateOrderPlantDto) {
    // D3: khai giá (isValueDeclared=true) thì BẮT BUỘC có declaredValue —
    // không thì lúc nhận cây mức đền của cây khai giá không có số để lấy.
    if (plant.isValueDeclared === true && plant.declaredValue === undefined) {
      throw new BadRequestException('DECLARED_VALUE_REQUIRED');
    }
    if (plant.declaredValue === undefined) {
      return;
    }
    // Giữ mã DECLARED_VALUE_OUT_OF_RANGE (mobile đã map) cho khai "0".
    if (BigInt(plant.declaredValue) <= 0n) {
      throw new BadRequestException('DECLARED_VALUE_OUT_OF_RANGE');
    }
  }

  // Load đơn với tư cách CHỦ đơn (customer) — sai chủ/không có → 404, chống IDOR.
  private async getOwnedOrderAsCustomer(accountId: string, orderId: string) {
    const customer = await this.customerRepo.findOne({ where: { accountId } });
    if (!customer) {
      throw new NotFoundException('CUSTOMER_PROFILE_NOT_FOUND');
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

/**
 * Các mốc giờ để app hiện đồng hồ đếm — dùng chung cho chi tiết đơn và từng đơn trong danh sách.
 * Ba hạn chờ rỗng với đơn tạo trước khi có luật hạn. freeCancelUntil = giờ hẹn − 3 giờ (khách huỷ
 * đơn đã thanh toán miễn phí tới mốc này); noShowFrom = giờ hẹn + 30 phút (từ đây mới báo được
 * "vườn không tới" / "khách vắng nhà"); handoverOpenFrom = giờ hẹn − 3 giờ (vườn bấm được "Bắt đầu bàn giao cây").
 */
function buildDeadlines(
  order: Pick<
    ServiceOrder,
    | 'providerRespondDueAt'
    | 'agreementDueAt'
    | 'paymentDueAt'
    | 'scheduledPickupAt'
  >,
  openBeforeMs: number,
) {
  return {
    providerRespondDueAt: order.providerRespondDueAt,
    agreementDueAt: order.agreementDueAt,
    paymentDueAt: order.paymentDueAt,
    freeCancelUntil: freeCancelUntil(order.scheduledPickupAt),
    noShowFrom: noShowFrom(order.scheduledPickupAt),
    handoverOpenFrom: handoverOpenFrom(order.scheduledPickupAt, openBeforeMs),
  };
}
