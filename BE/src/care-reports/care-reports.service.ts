import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  DataSource,
  EntityManager,
  In,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { likePattern, unaccentSql } from '../common/search';
import {
  hasMonitoringRules,
  MONITORING_COMMITMENT_LABELS,
  type MonitoringCommitment,
  type PackageCarePlan,
} from '../providers/care-plan';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { canServeAcceptedOrders } from '../providers/provider-access';
import { ServiceOrder } from '../orders/entities/service-order.entity';
import { Plant } from '../orders/entities/plant.entity';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { CareReport } from './entities/care-report.entity';
import { CareReportPlant } from './entities/care-report-plant.entity';
import { CareReportFeedback } from './entities/care-report-feedback.entity';
import { toFeedbackSummary } from './care-report-feedback.view';
import { CreateCareReportDto } from './dto/create-care-report.dto';
import { QueryCareReportDto } from './dto/query-care-report.dto';
import { computeCarePeriod, countTotalPeriods } from './care-period';
import {
  careDayOf,
  checkEnvironment,
  reportWindows,
  vnDayStart,
  windowOfDay,
} from './report-windows';
import {
  checkCareActivity,
  checkCommittedMetrics,
  checkPlantPhotos,
  checkReportPlants,
} from './care-report.rules';
import {
  findCommitmentGaps,
  RISK_PART_COMMITMENT,
  findDuplicatePhotoKeys,
  monitoringSecret,
  parseCloudinaryPublicId,
  periodCode,
  photosUploadedBefore,
} from './monitoring.rules';
import { ReportPhotoVerifierService } from './report-photo-verifier.service';

// Kết quả kiểm trước (ngoài transaction) của đơn trong luật giám sát — pha 2 dùng lại khoá ảnh + giờ tải.
interface MonitoringPrecheck {
  // Kỳ của cửa sổ lúc kiểm pha 1 — pha 2 tính ra kỳ khác (qua 00:00 giữa 2 kỳ liền nhau) thì chặn,
  // không ghi báo cáo (ảnh mang mã kỳ cũ) sang kỳ mới.
  periodIndex: number;
  // photoUrl → khoá so trùng (public_id nếu là ảnh Cloudinary của sàn, không thì chính link).
  keyOf: Map<string, string>;
  // public_id → giờ tải; null = không hỏi Cloudinary (dev không có CLOUDINARY_URL / e2e).
  uploadedAt: Map<string, Date> | null;
}

const READ_RELATIONS = { plants: { plant: true, photos: true } } as const;

@Injectable()
export class CareReportsService {
  constructor(
    @InjectRepository(CareReport)
    private readonly careReportRepo: Repository<CareReport>,
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    private readonly dataSource: DataSource,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly photoVerifier?: ReportPhotoVerifierService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /**
   * Vườn nộp báo cáo kỳ kế tiếp. Server tự gán kỳ = số báo cáo đã có + 1
   * (khóa dòng đơn để 2 yêu cầu đồng thời không cùng lấy một kỳ).
   */
  async createCareReport(
    accountId: string,
    role: string,
    dto: CreateCareReportDto,
  ) {
    const provider = await this.approvedProvider(accountId, role);

    const activityError = checkCareActivity(dto);
    if (activityError) {
      throw new BadRequestException(activityError);
    }
    for (const plant of dto.plants) {
      const photoError = checkPlantPhotos(plant);
      if (photoError) {
        throw new BadRequestException(photoError);
      }
    }
    // Pha 1 (ngoài transaction, không khoá đơn): luật giám sát + hỏi Cloudinary — gọi mạng tới 10 giây
    // không được giữ khoá dòng đơn. Pha 2 trong transaction tự kiểm lại mọi thứ phụ thuộc giờ / kỳ.
    const monitoring = await this.precheckMonitoring(provider.id, dto);

    try {
      let orderInfo: { customerId: string; orderCode: string } | null = null;
      const result = await this.dataSource.transaction(async (manager) => {
        const order = await manager.getRepository(ServiceOrder).findOne({
          where: { id: dto.serviceOrderId, providerId: provider.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!order) {
          throw new NotFoundException('SERVICE_ORDER_NOT_FOUND');
        }
        orderInfo = {
          customerId: order.customerId,
          orderCode: order.orderCode,
        };
        if (
          order.status !== 'IN_CARE' ||
          !order.careStartedAt ||
          !order.careDueAt
        ) {
          throw new BadRequestException('ORDER_NOT_IN_CARE');
        }

        // Khách đã lấy cây về sớm: chỉ còn các kỳ kết thúc trước/đúng lúc bấm → kỳ sau mốc cắt
        // không tồn tại, nộp nữa ra ALL_PERIODS_SUBMITTED như đơn đã nộp đủ.
        const window = {
          careStartedAt: order.careStartedAt,
          careDueAt: order.careDueAt,
          reportFrequencyDays: order.reportFrequencySnapshot,
          serviceEndAt: order.serviceEndAt,
        };
        const now = new Date();
        let periodIndex: number;
        let period: { start: Date; end: Date };
        if (order.packageSnapshot) {
          // Đơn có bản chụp gói (mốc 3): kỳ = cửa sổ ±1 ngày (giờ VN) chứa hôm nay, không theo số đã nộp.
          const careStartedAt = order.careStartedAt;
          const current = currentReportWindow(order, careStartedAt, now);
          if (!current) {
            throw new ConflictException('REPORT_WINDOW_NOT_OPEN');
          }
          const already = await manager.getRepository(CareReport).exists({
            where: {
              serviceOrderId: order.id,
              periodIndex: current.periodIndex,
            },
          });
          if (already) {
            throw new ConflictException('PERIOD_ALREADY_SUBMITTED');
          }
          const metricError = checkCommittedMetrics(
            dto.plants,
            order.packageSnapshot.committedMetrics,
          );
          if (metricError) {
            throw new BadRequestException(metricError);
          }
          if (monitoring && monitoring.periodIndex !== current.periodIndex) {
            throw new ConflictException('REPORT_WINDOW_NOT_OPEN');
          }
          periodIndex = current.periodIndex;
          period = {
            start: vnDayStart(careStartedAt, current.openDay),
            end: vnDayStart(careStartedAt, current.closeDay + 1),
          };
        } else {
          const submitted = await manager
            .getRepository(CareReport)
            .count({ where: { serviceOrderId: order.id } });
          periodIndex = submitted + 1;
          if (periodIndex > countTotalPeriods(window)) {
            throw new ConflictException('ALL_PERIODS_SUBMITTED');
          }
          period = computeCarePeriod(window, periodIndex)!;
          if (now.getTime() < period.start.getTime()) {
            throw new ConflictException('REPORT_PERIOD_NOT_STARTED');
          }
        }

        const inCarePlants = await manager.getRepository(Plant).find({
          where: { serviceOrderId: order.id, handoverDecision: Not('REJECT') },
          select: { id: true },
        });
        const plantError = checkReportPlants(
          dto.plants.map((plant) => plant.plantId),
          inCarePlants.map((plant) => plant.id),
        );
        if (plantError) {
          throw new BadRequestException(plantError);
        }

        // Luật giám sát pha 2 (sau khoá đơn): ảnh đã dùng ở kỳ trước + giờ tải so với lúc mở cửa sổ kỳ.
        const inMonitoring = hasMonitoringRules(order.packageSnapshot);
        if (inMonitoring) {
          await this.checkPhotosAgainstHistory(
            manager,
            order.id,
            dto,
            monitoring,
            period.start,
          );
        }

        const report = manager.getRepository(CareReport).create({
          serviceOrderId: order.id,
          periodIndex,
          periodStart: period.start,
          periodEnd: period.end,
          submittedAt: now,
          isLate: now.getTime() > period.end.getTime(),
          periodCode: inMonitoring
            ? periodCode(this.monitoringSecret(), order.id, periodIndex)
            : null,
          airTemperature: dto.airTemperature,
          airHumidity: dto.airHumidity,
          lightIntensity: dto.lightIntensity,
          watered: dto.watered,
          waterAmountMl: dto.waterAmountMl ?? null,
          fertilized: dto.fertilized,
          fertilizerType: dto.fertilizerType ?? null,
          otherCareNote: dto.otherCareNote ?? null,
          waterPh: dto.waterPh ?? null,
          waterEc: dto.waterEc ?? null,
          plants: dto.plants.map((plant) =>
            manager.getRepository(CareReportPlant).create({
              plantId: plant.plantId,
              substrateMoisture: plant.substrateMoisture,
              leafCondition: plant.leafCondition,
              rootCondition: plant.rootCondition,
              stemCondition: plant.stemCondition,
              hasPestDisease: plant.hasPestDisease,
              overallHealth: plant.overallHealth,
              note: plant.note ?? null,
              leafLengthCm: plant.leafLengthCm ?? null,
              leafCount: plant.leafCount ?? null,
              newRootLengthCm: plant.newRootLengthCm ?? null,
              newShootCount: plant.newShootCount ?? null,
              flowerSpikeCount: plant.flowerSpikeCount ?? null,
              budCount: plant.budCount ?? null,
              flowerCount: plant.flowerCount ?? null,
              photos: plant.photos.map((photo) => ({
                evidenceType: photo.evidenceType,
                photoUrl: photo.photoUrl,
                caption: photo.caption ?? null,
              })),
            }),
          ),
        });
        const saved = await manager.getRepository(CareReport).save(report);

        return {
          id: saved.id,
          serviceOrderId: saved.serviceOrderId,
          periodIndex: saved.periodIndex,
          periodStart: saved.periodStart,
          periodEnd: saved.periodEnd,
          isLate: saved.isLate,
          submittedAt: saved.submittedAt,
          periodCode: saved.periodCode,
        };
      });

      if (orderInfo) {
        const targetOrder = orderInfo as {
          customerId: string;
          orderCode: string;
        };
        await this.notifications?.notifyOrderCustomerSafe(targetOrder, {
          type: 'CARE_REPORT_SUBMITTED',
          title: `Có báo cáo chăm sóc kỳ ${result.periodIndex}`,
          body: `Nhà vườn vừa nộp báo cáo chăm sóc kỳ ${result.periodIndex} cho đơn ${targetOrder.orderCode}.`,
          refEntity: 'CARE_REPORT',
          refId: result.id,
          metadata: {
            careReportId: result.id,
            serviceOrderId: result.serviceOrderId,
            orderCode: targetOrder.orderCode,
            periodIndex: result.periodIndex,
          },
        });
      }
      return result;
    } catch (error) {
      // Lưới an toàn: unique (đơn, kỳ) — đã khóa đơn nên hiếm khi tới đây.
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string } | undefined)?.code === '23505'
      ) {
        throw new ConflictException('CARE_REPORT_DUPLICATE');
      }
      throw error;
    }
  }

  async getCareReport(accountId: string, role: string, id: string) {
    const report = await this.careReportRepo.findOne({
      where: { id },
      relations: READ_RELATIONS,
    });
    if (!report) {
      throw new NotFoundException('CARE_REPORT_NOT_FOUND');
    }

    if (role !== 'ADMIN') {
      const allowedOrderIds = await this.visibleOrderIds(accountId, role);
      if (!allowedOrderIds.includes(report.serviceOrderId)) {
        throw new NotFoundException('CARE_REPORT_NOT_FOUND');
      }
    }
    const snapshots = await this.snapshotsOf([report.serviceOrderId]);
    // Phản ánh của khách về báo cáo này (tóm tắt, kết quả có hiệu lực theo giờ); chưa có → null.
    // Chỉ chi tiết mới có trường này — danh sách giữ nguyên shape.
    const feedback = await this.dataSource
      .getRepository(CareReportFeedback)
      .findOne({
        where: { careReportId: report.id },
        // serviceOrder: lấy hạn chăm cho `exitRightUntil` của từng cây.
        relations: { plants: { plant: true }, serviceOrder: true },
      });
    return {
      ...toCareReportView(report, snapshots.get(report.serviceOrderId)),
      feedback: feedback ? toFeedbackSummary(feedback, new Date()) : null,
    };
  }

  // Bản chụp gói của các đơn — gắn cờ số đo ngoài khoảng môi trường + bảng đối chiếu cam kết lúc đọc.
  private async snapshotsOf(
    orderIds: string[],
  ): Promise<Map<string, PackageCarePlan>> {
    if (orderIds.length === 0) {
      return new Map();
    }
    const orders = await this.orderRepo.find({
      where: { id: In([...new Set(orderIds)]) },
      select: { id: true, packageSnapshot: true },
    });
    return new Map(
      orders
        .filter((order) => order.packageSnapshot)
        .map((order) => [order.id, order.packageSnapshot!]),
    );
  }

  /**
   * GET /care-reports — luôn phân trang: { data, total, page, limit }.
   * Phân quyền ngay trong SQL (nối service_orders): vườn → đơn của vườn (vườn phải đã duyệt), khách → đơn
   * của khách, admin → mọi đơn. Lọc: serviceOrderId, late=true (nộp trễ), q (không dấu: mã đơn, tên khách,
   * ghi chú báo cáo, tên cây, ghi chú từng cây). Xem theo 1 đơn → theo kỳ 1→n; không thì mới nộp trước.
   * Hai bước: lấy id của trang (chỉ join nhiều-một nên đếm đúng theo báo cáo) rồi mới nạp cây + ảnh cho
   * đúng các id đó — nếu join cây trước thì LIMIT đếm theo dòng cây. Vườn 40 đơn × 5 kỳ, trang 9 →
   * total 200, chỉ nạp 9 báo cáo.
   */
  async listCareReports(
    accountId: string,
    role: string,
    query: QueryCareReportDto,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? (query.serviceOrderId ? 50 : 10);
    const qb = this.careReportRepo
      .createQueryBuilder('r')
      .innerJoin('r.serviceOrder', 'o');

    if (role === 'PROVIDER') {
      const provider = await this.approvedProvider(accountId, role);
      qb.where('o.providerId = :scopeId', { scopeId: provider.id });
    } else if (role === 'CUSTOMER') {
      const customer = await this.customerRepo.findOne({
        where: { accountId },
      });
      if (!customer) {
        throw new ForbiddenException('CUSTOMER_NOT_ALLOWED');
      }
      qb.where('o.customerId = :scopeId', { scopeId: customer.id });
    } else {
      qb.where('1 = 1');
    }

    if (query.serviceOrderId) {
      qb.andWhere('r.serviceOrderId = :orderId', {
        orderId: query.serviceOrderId,
      });
    }
    if (query.late) {
      qb.andWhere('r.isLate = true');
    }
    const pattern = likePattern(query.q);
    if (pattern) {
      qb.leftJoin('o.customer', 'customer')
        .leftJoin('customer.account', 'account')
        .andWhere(
          new Brackets((match) => {
            match
              .where(`${unaccentSql('o.orderCode')} LIKE :pattern`)
              .orWhere(`${unaccentSql('account.fullName')} LIKE :pattern`)
              .orWhere(`${unaccentSql('r.otherCareNote')} LIKE :pattern`)
              .orWhere(
                `EXISTS (SELECT 1 FROM care_report_plants crp JOIN plants p ON p.id = crp.plant_id
                  WHERE crp.care_report_id = r.id
                    AND (${unaccentSql('p.name')} LIKE :pattern OR ${unaccentSql('crp.note')} LIKE :pattern))`,
              );
          }),
        )
        .setParameter('pattern', pattern);
    }

    if (query.serviceOrderId) {
      qb.orderBy('r.periodIndex', 'ASC').addOrderBy('r.id', 'ASC');
    } else {
      qb.orderBy('r.submittedAt', 'DESC').addOrderBy('r.id', 'DESC');
    }

    // Bước 1: id của trang + tổng.
    const [rows, total] = await qb
      .select('r.id')
      .offset((page - 1) * limit)
      .limit(limit)
      .getManyAndCount();
    const ids = rows.map((row) => row.id);

    // Bước 2: nạp cây + ảnh cho đúng các id, giữ thứ tự của bước 1.
    const reports =
      ids.length > 0
        ? await this.careReportRepo.find({
            where: { id: In(ids) },
            relations: READ_RELATIONS,
          })
        : [];
    const byId = new Map(reports.map((report) => [report.id, report]));
    const snapshots = await this.snapshotsOf(
      reports.map((report) => report.serviceOrderId),
    );
    const data = ids
      .map((id) => byId.get(id))
      .filter((report): report is CareReport => report !== undefined)
      .map((report) =>
        toCareReportView(report, snapshots.get(report.serviceOrderId)),
      );

    return { data, total, page, limit };
  }

  private monitoringSecret(): string {
    return monitoringSecret(this.config?.get<string>('MONITORING_CODE_SECRET'));
  }

  /**
   * Pha 1 luật giám sát (đơn đặt từ 13/12). Kiểm rẻ trước để không tốn lượt hỏi Cloudinary:
   * đơn / trạng thái → cửa sổ mở → kỳ chưa nộp → khớp cây → số đo cam kết → mục cam kết →
   * trùng ảnh trong báo cáo → link đúng Cloudinary của sàn → cuối cùng mới hỏi giờ tải.
   * Đơn ngoài luật (bản chụp cũ / không bản chụp) → null, đi luồng cũ.
   */
  private async precheckMonitoring(
    providerId: string,
    dto: CreateCareReportDto,
  ): Promise<MonitoringPrecheck | null> {
    const order = await this.orderRepo.findOne({
      where: { id: dto.serviceOrderId, providerId },
    });
    if (!order) {
      throw new NotFoundException('SERVICE_ORDER_NOT_FOUND');
    }
    if (
      order.status !== 'IN_CARE' ||
      !order.careStartedAt ||
      !order.careDueAt
    ) {
      throw new BadRequestException('ORDER_NOT_IN_CARE');
    }
    const snapshot = order.packageSnapshot;
    if (!snapshot || !hasMonitoringRules(snapshot)) {
      return null;
    }

    const current = currentReportWindow(order, order.careStartedAt, new Date());
    if (!current) {
      throw new ConflictException('REPORT_WINDOW_NOT_OPEN');
    }
    const already = await this.careReportRepo.exists({
      where: { serviceOrderId: order.id, periodIndex: current.periodIndex },
    });
    if (already) {
      throw new ConflictException('PERIOD_ALREADY_SUBMITTED');
    }
    const inCarePlants = await this.dataSource.getRepository(Plant).find({
      where: { serviceOrderId: order.id, handoverDecision: Not('REJECT') },
      // riskParts: cây gắn cờ rủi ro lúc nhận → mỗi kỳ phải có ảnh cận bộ phận đã ghi (17/12/2026).
      select: { id: true, name: true, riskParts: true },
      // Thứ tự cố định cho details của REPORT_COMMITMENT_MISSING (giống bảng đối chiếu: tên, rồi id).
      order: { name: 'ASC', id: 'ASC' },
    });
    const plantError = checkReportPlants(
      dto.plants.map((plant) => plant.plantId),
      inCarePlants.map((plant) => plant.id),
    );
    if (plantError) {
      throw new BadRequestException(plantError);
    }
    const metricError = checkCommittedMetrics(
      dto.plants,
      snapshot.committedMetrics,
    );
    if (metricError) {
      throw new BadRequestException(metricError);
    }
    const gaps = findCommitmentGaps(
      snapshot.monitoringCommitments ?? [],
      inCarePlants,
      dto,
    );
    if (gaps.length > 0) {
      throw new BadRequestException({
        message: 'REPORT_COMMITMENT_MISSING',
        details: gaps,
      });
    }

    const urls = dto.plants.flatMap((plant) =>
      plant.photos.map((photo) => photo.photoUrl),
    );
    const keyOf = this.photoKeys(urls);
    const duplicateKeys = new Set(
      findDuplicatePhotoKeys(urls.map((url) => keyOf.get(url)!)),
    );
    if (duplicateKeys.size > 0) {
      throw new BadRequestException({
        message: 'REPORT_PHOTO_DUPLICATE',
        photoUrls: [
          ...new Set(urls.filter((url) => duplicateKeys.has(keyOf.get(url)!))),
        ],
      });
    }

    const verifier = this.photoVerifier;
    if (!verifier?.isEnabled()) {
      return { periodIndex: current.periodIndex, keyOf, uploadedAt: null };
    }
    const cloudName = verifier.cloudName()!;
    const offHost = urls.filter(
      (url) => parseCloudinaryPublicId(url, cloudName) === null,
    );
    if (offHost.length > 0) {
      throw new BadRequestException({
        message: 'REPORT_PHOTO_HOST_NOT_ALLOWED',
        photoUrls: offHost,
      });
    }
    const publicIds = [...new Set(urls.map((url) => keyOf.get(url)!))];
    const uploadedAt = await verifier.uploadedAt(publicIds, order.id);
    const missing = urls.filter((url) => !uploadedAt.has(keyOf.get(url)!));
    if (missing.length > 0) {
      throw new BadRequestException({
        message: 'REPORT_PHOTO_NOT_FOUND',
        photoUrls: missing,
      });
    }
    return { periodIndex: current.periodIndex, keyOf, uploadedAt };
  }

  // Khoá so trùng của từng link: public_id nếu là ảnh Cloudinary của sàn (đổi version / đuôi vẫn cùng khoá).
  private photoKeys(urls: string[]): Map<string, string> {
    const cloudName = this.photoVerifier?.cloudName() ?? null;
    return new Map(
      urls.map((url) => [
        url,
        (cloudName && parseCloudinaryPublicId(url, cloudName)) || url,
      ]),
    );
  }

  /**
   * Pha 2 luật giám sát (trong transaction, đơn đã khoá): ảnh đã nộp ở kỳ trước của đơn → REPORT_PHOTO_REUSED;
   * ảnh tải lên trước 00:00 (giờ VN) ngày mở cửa sổ kỳ → REPORT_PHOTO_UPLOADED_BEFORE_WINDOW.
   */
  private async checkPhotosAgainstHistory(
    manager: EntityManager,
    orderId: string,
    dto: CreateCareReportDto,
    monitoring: MonitoringPrecheck | null,
    windowOpenAt: Date,
  ): Promise<void> {
    const urls = dto.plants.flatMap((plant) =>
      plant.photos.map((photo) => photo.photoUrl),
    );
    const keyOf = monitoring?.keyOf ?? this.photoKeys(urls);
    const previous: { photoUrl: string }[] = await manager.query(
      `SELECT e.photo_url AS "photoUrl"
       FROM care_report_evidence e
       JOIN care_report_plants p ON p.id = e.care_report_plant_id
       JOIN care_reports r ON r.id = p.care_report_id
       WHERE r.service_order_id = $1`,
      [orderId],
    );
    const previousKeys = new Set([
      ...this.photoKeys(previous.map((row) => row.photoUrl)).values(),
    ]);
    const reused = urls.filter((url) => previousKeys.has(keyOf.get(url)!));
    if (reused.length > 0) {
      throw new BadRequestException({
        message: 'REPORT_PHOTO_REUSED',
        photoUrls: reused,
      });
    }

    const uploadedAt = monitoring?.uploadedAt;
    if (!uploadedAt) {
      return;
    }
    const early = new Set(photosUploadedBefore(uploadedAt, windowOpenAt));
    const details = urls
      .filter((url) => early.has(keyOf.get(url)!))
      .map((url) => ({
        photoUrl: url,
        uploadedAt: uploadedAt.get(keyOf.get(url)!)!.toISOString(),
        windowOpenAt: windowOpenAt.toISOString(),
      }));
    if (details.length > 0) {
      throw new BadRequestException({
        message: 'REPORT_PHOTO_UPLOADED_BEFORE_WINDOW',
        details,
      });
    }
  }

  private async approvedProvider(accountId: string, role: string) {
    if (role !== 'PROVIDER') {
      throw new ForbiddenException('PROVIDER_NOT_ALLOWED');
    }
    const provider = await this.providerRepo.findOne({
      where: { accountId },
      relations: { account: true },
    });
    if (!provider || !canServeAcceptedOrders(provider)) {
      throw new ForbiddenException('PROVIDER_NOT_ALLOWED');
    }
    return provider;
  }

  /** Đơn mà vườn / khách này được xem báo cáo. */
  private async visibleOrderIds(
    accountId: string,
    role: string,
  ): Promise<string[]> {
    if (role === 'PROVIDER') {
      const provider = await this.approvedProvider(accountId, role);
      const orders = await this.orderRepo.find({
        where: { providerId: provider.id },
        select: { id: true },
      });
      return orders.map((order) => order.id);
    }
    if (role === 'CUSTOMER') {
      const customer = await this.customerRepo.findOne({
        where: { accountId },
      });
      if (!customer) {
        throw new ForbiddenException('CUSTOMER_NOT_ALLOWED');
      }
      const orders = await this.orderRepo.find({
        where: { customerId: customer.id },
        select: { id: true },
      });
      return orders.map((order) => order.id);
    }
    throw new ForbiddenException('ROLE_NOT_ALLOWED');
  }
}

/** Cây xếp theo tên (trùng tên → theo id) — dùng chung cho danh sách cây và bảng đối chiếu cam kết. */
function sortedPlants(report: CareReport) {
  return [...(report.plants ?? [])].sort(
    (a, b) =>
      (a.plant?.name ?? '').localeCompare(b.plant?.name ?? '') ||
      a.plantId.localeCompare(b.plantId),
  );
}

/**
 * Bảng đối chiếu cam kết của 1 báo cáo (khách xem "kỳ 2: ảnh rễ ✓ · giá thể ✓ · pH ✓").
 * Dòng PACKAGE: mục gói cam kết, thứ tự hằng rồi theo cây. Sau đó dòng RISK_FLAG: ảnh cận bộ phận ghi trên cờ
 * rủi ro của từng cây (mục gói chưa cam kết). Đơn ngoài luật giám sát → null; gói không tick, không cây gắn cờ → [].
 */
function commitmentCheckOf(report: CareReport, snapshot?: PackageCarePlan) {
  if (!snapshot || !hasMonitoringRules(snapshot)) {
    return null;
  }
  const plants = sortedPlants(report);
  const gaps = findCommitmentGaps(
    snapshot.monitoringCommitments ?? [],
    plants.map((entry) => ({
      id: entry.plantId,
      name: entry.plant?.name ?? '',
      riskParts: entry.plant?.riskParts ?? [],
    })),
    {
      waterPh: report.waterPh,
      waterEc: report.waterEc,
      plants: plants.map((entry) => ({
        plantId: entry.plantId,
        photos: entry.photos ?? [],
      })),
    },
  );
  const missing = new Set(gaps.map((gap) => `${gap.item}|${gap.plantId}`));
  const picked = new Set<string>(snapshot.monitoringCommitments ?? []);
  const packageRows = (
    Object.keys(MONITORING_COMMITMENT_LABELS) as MonitoringCommitment[]
  )
    .filter((code) => picked.has(code))
    .flatMap((code) => {
      const rows =
        code === 'WATER_QUALITY'
          ? [
              {
                plantId: null as string | null,
                plantName: null as string | null,
              },
            ]
          : plants.map((entry) => ({
              plantId: entry.plantId,
              plantName: entry.plant?.name ?? null,
            }));
      return rows.map((row) => ({
        code,
        label: MONITORING_COMMITMENT_LABELS[code],
        plantId: row.plantId,
        plantName: row.plantName,
        met: !missing.has(`${code}|${row.plantId}`),
        source: 'PACKAGE' as const,
      }));
    });
  // Cây gắn cờ rủi ro lúc nhận: thêm dòng ảnh cận bộ phận đã ghi (gói chưa cam kết mục đó), theo thứ tự cây.
  const riskRows = plants.flatMap((entry) =>
    riskPhotoItems(entry.plant?.riskParts)
      .filter((code) => !picked.has(code))
      .map((code) => ({
        code,
        label: `${MONITORING_COMMITMENT_LABELS[code]} (cây gắn cờ rủi ro)`,
        plantId: entry.plantId,
        plantName: entry.plant?.name ?? null,
        met: !missing.has(`${code}|${entry.plantId}`),
        source: 'RISK_FLAG' as const,
      })),
  );
  return [...packageRows, ...riskRows];
}

/** Bộ phận cờ rủi ro → mục ảnh cận, thứ tự LEAF → STEM → ROOT (bảng chung RISK_PART_COMMITMENT). */
function riskPhotoItems(
  riskParts: readonly string[] | null | undefined,
): MonitoringCommitment[] {
  const parts = new Set(riskParts ?? []);
  return Object.entries(RISK_PART_COMMITMENT)
    .filter(([part]) => parts.has(part))
    .map(([, code]) => code);
}

/** Dạng trả về: không spread entity Plant (chỉ id, tên, loài, thẻ chậu); cây xếp theo tên. */
export function toCareReportView(
  report: CareReport,
  snapshot?: PackageCarePlan,
) {
  const environment = snapshot?.careEnvironment;
  return {
    id: report.id,
    serviceOrderId: report.serviceOrderId,
    periodIndex: report.periodIndex,
    periodStart: report.periodStart,
    periodEnd: report.periodEnd,
    submittedAt: report.submittedAt,
    isLate: report.isLate,
    // Mã kỳ vườn viết cạnh thẻ chậu trong ảnh (ghi lúc nộp); đơn ngoài luật giám sát → null.
    periodCode: report.periodCode ?? null,
    commitmentCheck: commitmentCheckOf(report, snapshot),
    airTemperature: report.airTemperature,
    airHumidity: report.airHumidity,
    lightIntensity: report.lightIntensity,
    // (Mốc 3) So số đo với khoảng gói cam kết; đơn không có bản chụp gói → null.
    environmentCheck: environment
      ? checkEnvironment(report, environment)
      : null,
    watered: report.watered,
    waterAmountMl: report.waterAmountMl,
    fertilized: report.fertilized,
    fertilizerType: report.fertilizerType,
    otherCareNote: report.otherCareNote,
    waterPh: report.waterPh,
    waterEc: report.waterEc,
    plants: sortedPlants(report).map((entry) => ({
      id: entry.id,
      plant: entry.plant
        ? {
            id: entry.plant.id,
            name: entry.plant.name,
            speciesName: entry.plant.speciesName,
            tagCode: entry.plant.tagCode ?? null,
          }
        : { id: entry.plantId, name: null, speciesName: null, tagCode: null },
      substrateMoisture: entry.substrateMoisture,
      leafCondition: entry.leafCondition,
      rootCondition: entry.rootCondition,
      stemCondition: entry.stemCondition,
      hasPestDisease: entry.hasPestDisease,
      overallHealth: entry.overallHealth,
      note: entry.note,
      leafLengthCm: entry.leafLengthCm,
      leafCount: entry.leafCount,
      newRootLengthCm: entry.newRootLengthCm,
      newShootCount: entry.newShootCount,
      flowerSpikeCount: entry.flowerSpikeCount,
      budCount: entry.budCount,
      flowerCount: entry.flowerCount,
      photos: (entry.photos ?? []).map((photo) => ({
        id: photo.id,
        evidenceType: photo.evidenceType,
        photoUrl: photo.photoUrl,
        caption: photo.caption,
      })),
    })),
  };
}

/** Cửa sổ báo cáo (±1 ngày, giờ VN) chứa thời điểm `now` của đơn có bản chụp gói; ngoài mọi cửa sổ → null. */
function currentReportWindow(
  order: Pick<
    ServiceOrder,
    'durationDaysSnapshot' | 'reportFrequencySnapshot' | 'serviceEndAt'
  >,
  careStartedAt: Date,
  now: Date,
) {
  const serviceEndDay = order.serviceEndAt
    ? careDayOf(careStartedAt, order.serviceEndAt)
    : null;
  return windowOfDay(
    reportWindows(
      order.durationDaysSnapshot,
      order.reportFrequencySnapshot,
      serviceEndDay,
    ),
    careDayOf(careStartedAt, now),
  );
}
