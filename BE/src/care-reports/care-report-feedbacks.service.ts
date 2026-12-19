import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  In,
  Not,
  QueryFailedError,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { Plant } from '../orders/entities/plant.entity';
import { ServiceOrder } from '../orders/entities/service-order.entity';
import { formatVnHourDay } from '../orders/return-deadlines';
import { hasMonitoringRules } from '../providers/care-plan';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { toFeedbackView } from './care-report-feedback.view';
import { CreateCareReportFeedbackDto } from './dto/create-care-report-feedback.dto';
import { QueryCareReportFeedbackDto } from './dto/query-care-report-feedback.dto';
import { ReplyCareReportFeedbackDto } from './dto/reply-care-report-feedback.dto';
import { ResolveCareReportFeedbackDto } from './dto/resolve-care-report-feedback.dto';
import { CareReport } from './entities/care-report.entity';
import { CareReportFeedback } from './entities/care-report-feedback.entity';
import { CareReportFeedbackPhoto } from './entities/care-report-feedback-photo.entity';
import { CareReportFeedbackPlant } from './entities/care-report-feedback-plant.entity';
import {
  checkFeedbackCreate,
  checkFeedbackPlants,
  checkFeedbackReply,
  classifyOnReply,
  FEEDBACK_ADMIN_REMIND_BEFORE_MS,
  FEEDBACK_PART_LABELS,
  FEEDBACK_REPLY_REMIND_BEFORE_MS,
  isAwaitingReply,
  isSilent,
  replyDueAtOf,
  resolveAction,
} from './feedback.rules';
import {
  findDuplicatePhotoKeys,
  parseCloudinaryPublicId,
  photosUploadedBefore,
} from './monitoring.rules';
import { periodDayRange } from './report-windows';
import { ReportPhotoVerifierService } from './report-photo-verifier.service';

// Mỗi lượt quét lấy tối đa 50 phản ánh mỗi loại (như SWEEP_BATCH_SIZE của bộ quét đơn).
const FEEDBACK_SWEEP_BATCH = 50;
// Vườn trả lời / Admin phán được khi đơn đang chăm hoặc vườn đã mở phiên trả (đơn rời IN_CARE lúc BẮT ĐẦU trả).
const REPLY_STATUSES = ['IN_CARE', 'RETURN_IN_PROGRESS'] as const;

const READ_RELATIONS = { plants: { plant: true }, photos: true } as const;

type Notify = () => Promise<void>;

/**
 * Còn phản ánh CHỜ VƯỜN TRẢ LỜI (chưa trả lời, now ≤ hạn) → vườn chưa được chốt phiếu trả cây
 * (handover.service.ts completeReturn → 409 CARE_FEEDBACK_PENDING). Dòng chờ Admin KHÔNG tính.
 */
export async function hasFeedbackAwaitingReply(
  manager: EntityManager,
  orderId: string,
  now: Date,
): Promise<boolean> {
  const count = await manager
    .getRepository(CareReportFeedback)
    .createQueryBuilder('f')
    .where('f.serviceOrderId = :orderId', { orderId })
    .andWhere('f.repliedAt IS NULL')
    .andWhere('f.replyDueAt >= :now', { now })
    .getCount();
  return count > 0;
}

/**
 * Khách phản ánh báo cáo kỳ → vườn giải trình / kháng → Admin phán (PR1, chốt 18/12/2026). CHƯA đổi tiền.
 * Luật ở feedback.rules.ts (hàm thuần). Thứ tự khoá mọi nơi: ĐƠN → PHẢN ÁNH (khách gửi, vườn trả lời, Admin phán,
 * bộ quét) → hai thao tác chạm cùng đơn luôn nối đuôi nhau. Thông báo: SYSTEM_ANNOUNCEMENT + metadata.event,
 * gửi SAU khi transaction xong.
 */
@Injectable()
export class CareReportFeedbacksService {
  constructor(
    @InjectRepository(CareReportFeedback)
    private readonly feedbackRepo: Repository<CareReportFeedback>,
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    private readonly dataSource: DataSource,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly photoVerifier?: ReportPhotoVerifierService,
  ) {}

  /**
   * POST /care-reports/:reportId/feedback — khách phản ánh báo cáo kỳ MỚI NHẤT trong 48 giờ sau lúc nộp.
   * Khoá đơn rồi xét điều kiện theo thứ tự ở checkFeedbackCreate (409 mã riêng), rồi nội dung cây (400).
   */
  async create(
    accountId: string,
    reportId: string,
    dto: CreateCareReportFeedbackDto,
  ) {
    const customer = await this.customerRepo.findOne({ where: { accountId } });
    if (!customer) {
      throw new NotFoundException('CARE_REPORT_NOT_FOUND');
    }
    let order!: ServiceOrder;
    let feedbackId!: string;
    try {
      await this.dataSource.transaction(async (manager) => {
        const report = await manager.findOne(CareReport, {
          where: { id: reportId },
        });
        const locked = report
          ? await manager.findOne(ServiceOrder, {
              where: { id: report.serviceOrderId, customerId: customer.id },
              lock: { mode: 'pessimistic_write' },
            })
          : null;
        if (!report || !locked) {
          throw new NotFoundException('CARE_REPORT_NOT_FOUND');
        }
        order = locked;
        const now = new Date();

        const latest = await manager
          .getRepository(CareReport)
          .createQueryBuilder('r')
          .select('MAX(r.period_index)', 'max')
          .where('r.service_order_id = :orderId', { orderId: order.id })
          .getRawOne<{ max: number | string | null }>();
        const feedbacks = await manager.find(CareReportFeedback, {
          where: { serviceOrderId: order.id },
        });
        const error = checkFeedbackCreate({
          orderStatus: order.status,
          serviceEndAt: order.serviceEndAt,
          monitored: hasMonitoringRules(order.packageSnapshot),
          reportPeriodIndex: report.periodIndex,
          latestPeriodIndex: Number(latest?.max ?? 0),
          reportSubmittedAt: report.submittedAt,
          reportHasFeedback: feedbacks.some(
            (feedback) => feedback.careReportId === report.id,
          ),
          awaitingReply: feedbacks.some((feedback) =>
            isAwaitingReply(feedback, now),
          ),
          feedbackCount: feedbacks.length,
          now,
        });
        if (error) {
          throw new ConflictException(error);
        }

        const cared = await manager.find(Plant, {
          where: { serviceOrderId: order.id, handoverDecision: Not('REJECT') },
          select: { id: true },
        });
        const plantError = checkFeedbackPlants(
          dto.plants,
          cared.map((plant) => plant.id),
        );
        if (plantError) {
          throw new BadRequestException(plantError);
        }
        const range = periodDayRange(
          order.durationDaysSnapshot,
          order.reportFrequencySnapshot,
          report.periodIndex,
        );
        if (!range) {
          throw new ConflictException('CARE_FEEDBACK_NOT_SUPPORTED');
        }

        const saved = await manager.save(
          manager.create(CareReportFeedback, {
            serviceOrderId: order.id,
            careReportId: report.id,
            periodIndex: report.periodIndex,
            note: dto.note ? dto.note : null,
            createdByAccountId: accountId,
            createdAt: now,
            replyDueAt: replyDueAtOf(now),
            plants: dto.plants.map((plant) =>
              manager.create(CareReportFeedbackPlant, {
                plantId: plant.plantId,
                parts: [...plant.parts],
                outcome: 'PENDING_REPLY',
                periodFromDay: range.fromDay,
                periodToDay: range.toDay,
              }),
            ),
          }),
        );
        feedbackId = saved.id;
      });
    } catch (error) {
      // Lưới an toàn: UNIQUE care_report_id (đã khoá đơn nên hiếm khi tới đây).
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string } | undefined)?.code === '23505'
      ) {
        throw new ConflictException('CARE_FEEDBACK_ALREADY_EXISTS');
      }
      throw error;
    }

    const feedback = await this.load(feedbackId);
    await this.notifications?.notifyOrderProviderSafe(order, {
      type: 'SYSTEM_ANNOUNCEMENT',
      title: `Khách phản ánh báo cáo kỳ ${feedback.periodIndex} — đơn ${order.orderCode}`,
      body: `Khách phản ánh ${describePlants(feedback)}, trả lời trước ${formatVnHourDay(feedback.replyDueAt)}.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: this.metadata('CARE_FEEDBACK_CREATED', order, feedback),
    });
    return toFeedbackView(feedback, new Date());
  }

  /**
   * POST /care-report-feedbacks/:id/reply — vườn trả lời 1 lần trước hạn (đơn đang chăm hoặc đang trả cây).
   * Pha 1 ngoài transaction: kiểm rẻ + ảnh (có thể hỏi Cloudinary tới 10 giây — không giữ khoá đơn).
   * Pha 2 khoá đơn → phản ánh, kiểm lại hạn, phân loại từng cây (classifyOnReply), ghi ảnh.
   */
  async reply(
    accountId: string,
    feedbackId: string,
    dto: ReplyCareReportFeedbackDto,
  ) {
    const provider = await this.approvedProvider(accountId);
    const found = await this.feedbackRepo.findOne({
      where: { id: feedbackId },
      relations: { plants: true },
    });
    const order = found
      ? await this.orderRepo.findOne({
          where: { id: found.serviceOrderId, providerId: provider.id },
        })
      : null;
    if (!found || !order) {
      throw new NotFoundException('CARE_FEEDBACK_NOT_FOUND');
    }
    this.assertReplyState(order, found, new Date());
    const appealIds = new Set(dto.appealPlantIds ?? []);
    const rowPlantIds = new Set(found.plants.map((row) => row.plantId));
    if ([...appealIds].some((id) => !rowPlantIds.has(id))) {
      throw new BadRequestException('CARE_FEEDBACK_PLANT_INVALID');
    }
    const urls = dto.photos.map((photo) => photo.photoUrl);
    const keyOf = await this.precheckReplyPhotos(
      urls,
      order.id,
      found.createdAt,
    );

    await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(ServiceOrder, {
        where: { id: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      const feedback = await manager.findOne(CareReportFeedback, {
        where: { id: feedbackId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked || !feedback) {
        throw new NotFoundException('CARE_FEEDBACK_NOT_FOUND');
      }
      const now = new Date();
      this.assertReplyState(locked, feedback, now);
      await this.assertPhotosNotReused(manager, order.id, urls, keyOf);

      const rows = await manager.find(CareReportFeedbackPlant, {
        where: { feedbackId },
      });
      const plants = await manager.find(Plant, {
        where: { id: In(rows.map((row) => row.plantId)) },
        select: { id: true, riskParts: true },
      });
      const riskOf = new Map(
        plants.map((plant) => [plant.id, plant.riskParts]),
      );
      for (const row of rows) {
        const appealed = appealIds.has(row.plantId);
        const result = classifyOnReply(
          { parts: row.parts, riskParts: riskOf.get(row.plantId) ?? [] },
          appealed,
          now,
        );
        await manager.update(
          CareReportFeedbackPlant,
          { id: row.id },
          {
            outcome: result.outcome,
            inScope: result.inScope,
            appealed,
            adminDueAt: result.adminDueAt,
            // Mốc lỗi đặt một lần, không ghi đè.
            ...(row.faultAt === null && result.faultAt
              ? { faultAt: result.faultAt }
              : {}),
          },
        );
      }
      await manager.save(
        dto.photos.map((photo) =>
          manager.create(CareReportFeedbackPhoto, {
            feedbackId,
            evidenceType: photo.evidenceType,
            photoUrl: photo.photoUrl,
            caption: photo.caption ?? null,
          }),
        ),
      );
      await manager.update(
        CareReportFeedback,
        { id: feedbackId },
        { repliedAt: now, replyNote: dto.note },
      );
    });

    const feedback = await this.load(feedbackId);
    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'SYSTEM_ANNOUNCEMENT',
      title: `Vườn đã trả lời phản ánh — đơn ${order.orderCode}`,
      body: `Nhà vườn đã trả lời phản ánh của bạn về báo cáo kỳ ${feedback.periodIndex} của đơn ${order.orderCode}. Mở đơn để xem lời giải trình và ảnh.`,
      refEntity: 'ORDER',
      refId: order.id,
      metadata: this.metadata('CARE_FEEDBACK_REPLIED', order, feedback),
    });
    return toFeedbackView(feedback, new Date());
  }

  /** GET /orders/:orderId/care-report-feedbacks — khách / vườn của đơn, Admin. Cũ trước. */
  async listForOrder(accountId: string, role: string, orderId: string) {
    const order = await this.visibleOrder(accountId, role, orderId);
    const feedbacks = await this.feedbackRepo.find({
      where: { serviceOrderId: order.id },
      relations: READ_RELATIONS,
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    const now = new Date();
    return feedbacks.map((feedback) => toFeedbackView(feedback, now));
  }

  /**
   * GET /admin/care-report-feedbacks — PENDING_ADMIN: còn dòng vườn kháng chờ phán; SILENT: vườn im lặng
   * quá hạn (tính theo giờ, kể cả bộ quét chưa ghi). Cũ trước. { data, total, page, limit }.
   */
  async listForAdmin(query: QueryCareReportFeedbackDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const now = new Date();
    const qb = this.feedbackRepo.createQueryBuilder('f').where('1 = 1');
    if (query.status === 'PENDING_ADMIN') {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM care_report_feedback_plants p
                  WHERE p.feedback_id = f.id AND p.outcome = 'PENDING_ADMIN')`,
      );
    } else if (query.status === 'SILENT') {
      qb.andWhere('f.repliedAt IS NULL').andWhere('f.replyDueAt < :now', {
        now,
      });
    }
    const [rows, total] = await qb
      .select('f.id')
      .orderBy('f.createdAt', 'ASC')
      .addOrderBy('f.id', 'ASC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getManyAndCount();
    const ids = rows.map((row) => row.id);
    const feedbacks =
      ids.length > 0
        ? await this.feedbackRepo.find({
            where: { id: In(ids) },
            relations: { ...READ_RELATIONS, serviceOrder: true },
          })
        : [];
    const byId = new Map(feedbacks.map((feedback) => [feedback.id, feedback]));
    const data = ids
      .map((id) => byId.get(id))
      .filter((feedback): feedback is CareReportFeedback => !!feedback)
      .map((feedback) =>
        toFeedbackView(feedback, now, feedback.serviceOrder?.orderCode),
      );
    return { data, total, page, limit };
  }

  /**
   * POST /admin/care-report-feedbacks/:id/resolve — Admin phán từng cây (luật ở resolveAction). Kiểm hết các
   * cây trước rồi mới ghi (một cây lỗi → không ghi cây nào). Phản ánh im lặng mà bộ quét chưa ghi → ghi luôn
   * (cùng hàm với bộ quét) trước khi phán. Vườn kháng thua KHÔNG ghi hồ sơ vườn (anh chốt).
   */
  async resolve(
    accountId: string,
    feedbackId: string,
    dto: ResolveCareReportFeedbackDto,
  ) {
    const found = await this.feedbackRepo.findOne({
      where: { id: feedbackId },
    });
    if (!found) {
      throw new NotFoundException('CARE_FEEDBACK_NOT_FOUND');
    }
    const plantIds = dto.plants.map((plant) => plant.plantId);
    if (new Set(plantIds).size !== plantIds.length) {
      throw new BadRequestException('CARE_FEEDBACK_PLANT_INVALID');
    }
    let order!: ServiceOrder;
    const notices: Notify[] = [];
    await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(ServiceOrder, {
        where: { id: found.serviceOrderId },
        lock: { mode: 'pessimistic_write' },
      });
      const feedback = await manager.findOne(CareReportFeedback, {
        where: { id: feedbackId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked || !feedback) {
        throw new NotFoundException('CARE_FEEDBACK_NOT_FOUND');
      }
      order = locked;
      const now = new Date();
      const rows = await manager.find(CareReportFeedbackPlant, {
        where: { feedbackId },
      });
      const rowOf = new Map(rows.map((row) => [row.plantId, row]));
      const actions = dto.plants.map((input) => {
        const row = rowOf.get(input.plantId);
        if (!row) {
          throw new BadRequestException('CARE_FEEDBACK_PLANT_INVALID');
        }
        const action = resolveAction({
          row,
          feedback,
          order: locked,
          fault: input.fault,
          now,
        });
        if (action.error) {
          throw new ConflictException(action.error);
        }
        return { row, action };
      });

      if (isSilent(feedback, now) && feedback.silentRecordedAt === null) {
        const notify = await this.applySilence(manager, locked, feedback, now);
        notices.push(notify);
      }
      for (const { row, action } of actions) {
        await manager.update(
          CareReportFeedbackPlant,
          { id: row.id },
          {
            outcome: action.outcome,
            ...(action.setFaultAt ? { faultAt: action.setFaultAt } : {}),
            resolvedByAccountId: accountId,
            resolvedAt: now,
            adminNote: dto.note,
          },
        );
      }
    });

    const feedback = await this.load(feedbackId);
    const metadata = this.metadata('CARE_FEEDBACK_RESOLVED', order, feedback);
    const body = `Admin đã phán phản ánh báo cáo kỳ ${feedback.periodIndex} của đơn ${order.orderCode}: ${describeOutcomes(feedback, plantIds)}.`;
    notices.push(() =>
      this.notifications
        ? this.notifications.notifyOrderPartiesSafe(order, {
            customer: {
              type: 'SYSTEM_ANNOUNCEMENT',
              title: `Admin đã phán phản ánh — đơn ${order.orderCode}`,
              body,
              refEntity: 'ORDER',
              refId: order.id,
              metadata,
            },
            provider: {
              type: 'SYSTEM_ANNOUNCEMENT',
              title: `Admin đã phán phản ánh — đơn ${order.orderCode}`,
              body,
              refEntity: 'ORDER',
              refId: order.id,
              metadata,
            },
          })
        : Promise.resolve(),
    );
    for (const notify of notices) {
      await notify();
    }
    return toFeedbackView(feedback, new Date(), order.orderCode);
  }

  // ======================== BỘ QUÉT (order-deadlines.service.ts gọi) ========================
  // Câu lọc chạy ngoài transaction chỉ là danh sách ứng viên; mỗi hàm xử lý tự khoá ĐƠN → PHẢN ÁNH và kiểm lại.

  /** Ứng viên nhắc vườn: chưa trả lời, chưa nhắc, còn ≤ 12 giờ tới hạn (chưa quá hạn). */
  replyReminderCandidates(now: Date) {
    return this.candidates((qb) =>
      qb
        .where('f.repliedAt IS NULL')
        .andWhere('f.providerRemindedAt IS NULL')
        .andWhere('f.replyDueAt >= :now', { now })
        .andWhere('f.replyDueAt <= :remindFrom', {
          remindFrom: new Date(now.getTime() + FEEDBACK_REPLY_REMIND_BEFORE_MS),
        })
        .orderBy('f.replyDueAt', 'ASC'),
    );
  }

  /** Nhắc vườn 1 lần (provider_reminded_at). Bên khác đã làm / vườn vừa trả lời → false. */
  async remindReply(
    manager: EntityManager,
    feedbackId: string,
    now: Date,
  ): Promise<false | Notify> {
    const locked = await this.lockFeedback(manager, feedbackId);
    if (!locked) {
      return false;
    }
    const { order, feedback } = locked;
    const due =
      feedback.repliedAt === null &&
      feedback.providerRemindedAt === null &&
      isAwaitingReply(feedback, now) &&
      feedback.replyDueAt.getTime() - now.getTime() <=
        FEEDBACK_REPLY_REMIND_BEFORE_MS;
    if (!due) {
      return false;
    }
    await manager.update(
      CareReportFeedback,
      { id: feedback.id },
      { providerRemindedAt: now },
    );
    return () =>
      this.notifications
        ? this.notifications.notifyOrderProviderSafe(order, {
            type: 'SYSTEM_ANNOUNCEMENT',
            title: `Sắp hết hạn trả lời phản ánh — đơn ${order.orderCode}`,
            body: `Khách phản ánh báo cáo kỳ ${feedback.periodIndex} của đơn ${order.orderCode}. Vui lòng trả lời trước ${formatVnHourDay(feedback.replyDueAt)}; quá hạn không trả lời thì mọi cây bị phản ánh tính là lỗi vườn.`,
            refEntity: 'ORDER',
            refId: order.id,
            metadata: this.metadata(
              'CARE_FEEDBACK_REPLY_REMINDER',
              order,
              feedback,
            ),
          })
        : Promise.resolve();
  }

  /** Ứng viên ghi im lặng: chưa trả lời, chưa ghi, đã quá hạn (từ 1 ms sau hạn). */
  silenceCandidates(now: Date) {
    return this.candidates((qb) =>
      qb
        .where('f.repliedAt IS NULL')
        .andWhere('f.silentRecordedAt IS NULL')
        .andWhere('f.replyDueAt < :now', { now })
        .orderBy('f.replyDueAt', 'ASC'),
    );
  }

  /** Ghi lại kết quả im lặng (đã đúng theo giờ từ trước) + báo hai bên. Chạy lại không ghi trùng. */
  async recordSilence(
    manager: EntityManager,
    feedbackId: string,
    now: Date,
  ): Promise<false | Notify> {
    const locked = await this.lockFeedback(manager, feedbackId);
    if (
      !locked ||
      locked.feedback.silentRecordedAt !== null ||
      !isSilent(locked.feedback, now)
    ) {
      return false;
    }
    return this.applySilence(manager, locked.order, locked.feedback, now);
  }

  /** Ứng viên nhắc Admin: còn dòng chờ Admin có hạn trong ≤ 24 giờ tới (chưa quá hạn), chưa nhắc. */
  adminReminderCandidates(now: Date) {
    return this.candidates((qb) =>
      qb
        .where('f.adminRemindedAt IS NULL')
        .andWhere(
          `EXISTS (SELECT 1 FROM care_report_feedback_plants p
                    WHERE p.feedback_id = f.id AND p.outcome = 'PENDING_ADMIN'
                      AND p.admin_due_at >= :now AND p.admin_due_at <= :remindFrom)`,
          {
            now,
            remindFrom: new Date(
              now.getTime() + FEEDBACK_ADMIN_REMIND_BEFORE_MS,
            ),
          },
        )
        .orderBy('f.createdAt', 'ASC'),
    );
  }

  /** Nhắc mọi Admin 1 lần (admin_reminded_at). */
  async remindAdmin(
    manager: EntityManager,
    feedbackId: string,
    now: Date,
  ): Promise<false | Notify> {
    const locked = await this.lockFeedback(manager, feedbackId);
    if (!locked || locked.feedback.adminRemindedAt !== null) {
      return false;
    }
    const { order, feedback } = locked;
    const rows = await manager.find(CareReportFeedbackPlant, {
      where: { feedbackId, outcome: 'PENDING_ADMIN' },
    });
    const dueAt = rows
      .map((row) => row.adminDueAt)
      .filter((at): at is Date => at !== null)
      .filter(
        (at) =>
          at.getTime() >= now.getTime() &&
          at.getTime() - now.getTime() <= FEEDBACK_ADMIN_REMIND_BEFORE_MS,
      )
      .sort((a, b) => a.getTime() - b.getTime())[0];
    if (!dueAt) {
      return false;
    }
    await manager.update(
      CareReportFeedback,
      { id: feedback.id },
      { adminRemindedAt: now },
    );
    return () =>
      this.notifications
        ? this.notifications.notifyAdminsSafe({
            type: 'SYSTEM_ANNOUNCEMENT',
            title: `Phản ánh chờ phán sắp hết hạn — đơn ${order.orderCode}`,
            body: `Vườn kháng phản ánh báo cáo kỳ ${feedback.periodIndex} của đơn ${order.orderCode}. Hạn phán ${formatVnHourDay(dueAt)}.`,
            refEntity: 'ORDER',
            refId: order.id,
            metadata: {
              ...this.metadata('CARE_FEEDBACK_ADMIN_REMINDER', order, feedback),
              adminDueAt: dueAt.toISOString(),
            },
          })
        : Promise.resolve();
  }

  // ======================== nội bộ ========================

  private async candidates(
    build: (
      qb: SelectQueryBuilder<CareReportFeedback>,
    ) => SelectQueryBuilder<CareReportFeedback>,
  ): Promise<{ id: string; orderId: string }[]> {
    const rows = await build(
      this.feedbackRepo
        .createQueryBuilder('f')
        .select(['f.id', 'f.serviceOrderId']),
    )
      .limit(FEEDBACK_SWEEP_BATCH)
      .getMany();
    return rows.map((row) => ({ id: row.id, orderId: row.serviceOrderId }));
  }

  // Khoá ĐƠN rồi PHẢN ÁNH (cùng thứ tự với route).
  private async lockFeedback(manager: EntityManager, feedbackId: string) {
    const peek = await manager.findOne(CareReportFeedback, {
      where: { id: feedbackId },
      select: { id: true, serviceOrderId: true },
    });
    if (!peek) {
      return null;
    }
    const order = await manager.findOne(ServiceOrder, {
      where: { id: peek.serviceOrderId },
      lock: { mode: 'pessimistic_write' },
    });
    const feedback = await manager.findOne(CareReportFeedback, {
      where: { id: feedbackId },
      lock: { mode: 'pessimistic_write' },
    });
    return order && feedback ? { order, feedback } : null;
  }

  /**
   * Ghi "vườn im lặng": silent_recorded_at = now; dòng còn PENDING_REPLY → FAULT, mốc lỗi = hạn trả lời
   * (kể cả cây có bộ phận trong cờ). Trả hàm gửi thông báo cho hai bên.
   */
  private async applySilence(
    manager: EntityManager,
    order: ServiceOrder,
    feedback: CareReportFeedback,
    now: Date,
  ): Promise<Notify> {
    await manager.update(
      CareReportFeedback,
      { id: feedback.id },
      { silentRecordedAt: now },
    );
    await manager
      .createQueryBuilder()
      .update(CareReportFeedbackPlant)
      .set({
        outcome: 'FAULT',
        // Lấy thẳng cột hạn trả lời trong DB (đúng tới micro giây).
        faultAt: () =>
          '(SELECT f.reply_due_at FROM care_report_feedbacks f WHERE f.id = :id)',
      })
      .where('feedback_id = :id', { id: feedback.id })
      .andWhere(`outcome = 'PENDING_REPLY'`)
      .andWhere('fault_at IS NULL')
      .execute();
    const metadata = this.metadata('CARE_FEEDBACK_SILENT', order, feedback);
    return () =>
      this.notifications
        ? this.notifications.notifyOrderPartiesSafe(order, {
            customer: {
              type: 'SYSTEM_ANNOUNCEMENT',
              title: `Vườn không trả lời phản ánh — đơn ${order.orderCode}`,
              body: `Nhà vườn không trả lời phản ánh báo cáo kỳ ${feedback.periodIndex} của đơn ${order.orderCode} trước ${formatVnHourDay(feedback.replyDueAt)}. Các cây bị phản ánh được ghi là lỗi vườn.`,
              refEntity: 'ORDER',
              refId: order.id,
              metadata,
            },
            provider: {
              type: 'SYSTEM_ANNOUNCEMENT',
              title: `Quá hạn trả lời phản ánh — đơn ${order.orderCode}`,
              body: `Vườn không trả lời phản ánh báo cáo kỳ ${feedback.periodIndex} của đơn ${order.orderCode} trước ${formatVnHourDay(feedback.replyDueAt)}. Các cây bị phản ánh được ghi là lỗi vườn.`,
              refEntity: 'ORDER',
              refId: order.id,
              metadata,
            },
          })
        : Promise.resolve();
  }

  // Đơn phải đang chăm / đang trả cây (CARE_FEEDBACK_ORDER_NOT_IN_CARE), rồi hạn trả lời (checkFeedbackReply).
  private assertReplyState(
    order: ServiceOrder,
    feedback: CareReportFeedback,
    now: Date,
  ) {
    if (!(REPLY_STATUSES as readonly string[]).includes(order.status)) {
      throw new ConflictException('CARE_FEEDBACK_ORDER_NOT_IN_CARE');
    }
    const error = checkFeedbackReply(feedback, now);
    if (error) {
      throw new ConflictException(error);
    }
  }

  // Khoá so trùng của từng link: public_id nếu là ảnh Cloudinary của sàn (như báo cáo kỳ).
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
   * Ảnh giải trình kiểm đúng như ảnh báo cáo kỳ (cùng mã lỗi REPORT_PHOTO_*): không trùng trong lần trả lời;
   * bật kiểm Cloudinary thì link phải là ảnh của sàn, có thật, và tải lên từ lúc khách gửi phản ánh trở đi
   * (REPORT_PHOTO_UPLOADED_BEFORE_WINDOW, windowOpenAt = lúc khách gửi).
   */
  private async precheckReplyPhotos(
    urls: string[],
    orderId: string,
    feedbackCreatedAt: Date,
  ): Promise<Map<string, string>> {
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
      return keyOf;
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
    const uploadedAt = await verifier.uploadedAt(
      [...new Set(urls.map((url) => keyOf.get(url)!))],
      orderId,
    );
    const missing = urls.filter((url) => !uploadedAt.has(keyOf.get(url)!));
    if (missing.length > 0) {
      throw new BadRequestException({
        message: 'REPORT_PHOTO_NOT_FOUND',
        photoUrls: missing,
      });
    }
    const early = new Set(photosUploadedBefore(uploadedAt, feedbackCreatedAt));
    const details = urls
      .filter((url) => early.has(keyOf.get(url)!))
      .map((url) => ({
        photoUrl: url,
        uploadedAt: uploadedAt.get(keyOf.get(url)!)!.toISOString(),
        windowOpenAt: feedbackCreatedAt.toISOString(),
      }));
    if (details.length > 0) {
      throw new BadRequestException({
        message: 'REPORT_PHOTO_UPLOADED_BEFORE_WINDOW',
        details,
      });
    }
    return keyOf;
  }

  // Như báo cáo kỳ: ảnh đã nộp ở báo cáo kỳ của đơn → REPORT_PHOTO_REUSED.
  private async assertPhotosNotReused(
    manager: EntityManager,
    orderId: string,
    urls: string[],
    keyOf: Map<string, string>,
  ) {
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
  }

  private async approvedProvider(accountId: string) {
    const provider = await this.providerRepo.findOne({ where: { accountId } });
    if (!provider || provider.verificationStatus !== 'APPROVED') {
      throw new ForbiddenException('PROVIDER_NOT_ALLOWED');
    }
    return provider;
  }

  // Khách / vườn của đơn, Admin mọi đơn; không thấy → 404 ORDER_NOT_FOUND.
  private async visibleOrder(
    accountId: string,
    role: string,
    orderId: string,
  ): Promise<ServiceOrder> {
    let where: { id: string; customerId?: string; providerId?: string } | null =
      null;
    if (role === 'ADMIN') {
      where = { id: orderId };
    } else if (role === 'CUSTOMER') {
      const customer = await this.customerRepo.findOne({
        where: { accountId },
      });
      where = customer ? { id: orderId, customerId: customer.id } : null;
    } else if (role === 'PROVIDER') {
      const provider = await this.approvedProvider(accountId);
      where = { id: orderId, providerId: provider.id };
    }
    const order = where ? await this.orderRepo.findOne({ where }) : null;
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    return order;
  }

  private async load(feedbackId: string): Promise<CareReportFeedback> {
    return this.feedbackRepo.findOneOrFail({
      where: { id: feedbackId },
      relations: READ_RELATIONS,
    });
  }

  private metadata(
    event: string,
    order: Pick<ServiceOrder, 'id' | 'orderCode'>,
    feedback: CareReportFeedback,
  ) {
    return {
      event,
      orderId: order.id,
      orderCode: order.orderCode,
      feedbackId: feedback.id,
      careReportId: feedback.careReportId,
      periodIndex: feedback.periodIndex,
      replyDueAt: feedback.replyDueAt.toISOString(),
    };
  }
}

/** "cây Lan A · bộ phận Lá, Rễ; cây Lan B · bộ phận Thân" (theo tên cây). */
function describePlants(feedback: CareReportFeedback): string {
  return [...feedback.plants]
    .sort((a, b) => (a.plant?.name ?? '').localeCompare(b.plant?.name ?? ''))
    .map(
      (row) =>
        `cây ${row.plant?.name ?? row.plantId} · bộ phận ${row.parts
          .map((part) => FEEDBACK_PART_LABELS[part] ?? part)
          .join(', ')}`,
    )
    .join('; ');
}

/** "cây Lan A: vườn lỗi; cây Lan B: vườn không lỗi" — chỉ các cây vừa phán. */
function describeOutcomes(
  feedback: CareReportFeedback,
  plantIds: string[],
): string {
  const picked = new Set(plantIds);
  return feedback.plants
    .filter((row) => picked.has(row.plantId))
    .sort((a, b) => (a.plant?.name ?? '').localeCompare(b.plant?.name ?? ''))
    .map(
      (row) =>
        `cây ${row.plant?.name ?? row.plantId}: ${row.outcome === 'NOT_FAULT' ? 'vườn không lỗi' : 'vườn lỗi'}`,
    )
    .join('; ');
}
