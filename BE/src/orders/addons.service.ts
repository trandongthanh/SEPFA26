import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import type { Role } from '../common/constants/roles';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { formatVnd } from '../notifications/notification.constants';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { escrowBalance } from '../payments/escrow-balance';
import {
  createCustomerDisbursement,
  writeLedgerEntries,
} from '../payments/settle-order';
import { customerFeeFor } from '../payments/settlement';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { expireAddon, expireOverdueAddons } from './addon-expiry';
import {
  ADDON_MAX_OPEN_PER_ORDER,
  ADDON_MAX_PRICE,
  ADDON_MIN_PRICE,
  ADDON_OPEN_STATUSES,
  assertAddonTransition,
  generateAddonCode,
  isAddonProposable,
  overdueReason,
  paymentDueAt,
  respondDueAt,
} from './addon-rules';
import { CompleteAddonDto } from './dto/complete-addon.dto';
import { CreateAddonDto } from './dto/create-addon.dto';
import { RefundAddonDto } from './dto/refund-addon.dto';
import { RespondAddonDto } from './dto/respond-addon.dto';
import { AddonProposal } from './entities/addon-proposal.entity';
import { Plant } from './entities/plant.entity';
import { ServiceOrder } from './entities/service-order.entity';
import { OrderStateService } from './order-state.service';
import type { OrderStatus } from './order-status';

const PG_UNIQUE_VIOLATION = '23505';
const ADDON_CODE_ATTEMPTS = 3;

/**
 * Add-on — việc phát sinh ngoài gói. Vườn đề xuất lúc đang khám cây (HANDOVER_IN_PROGRESS) hoặc đang chăm
 * (IN_CARE) → khách đồng ý / từ chối trong 48 giờ → khách trả tiền trong 24 giờ (QR + webhook nằm ở
 * payments.service.ts) → vườn báo đã làm xong. Tiền add-on chia cùng đơn khi COMPLETED (settle-order.ts).
 * Đề xuất lúc khám cây: khách thấy cùng biên bản, TỪ CHỐI được ngay nhưng chỉ ĐỒNG Ý được khi đơn IN_CARE;
 * đồng hồ 48 giờ chỉ bắt đầu từ lúc đơn vào IN_CARE (không có đồng tiền add-on nào trước IN_CARE).
 * Đơn mẫu: add-on "Thay giá thể" 100.000 → khách chuyển 106.000 → vườn nhận thêm 88.000 khi đơn xong.
 */
@Injectable()
export class AddonsService {
  constructor(
    @InjectRepository(AddonProposal)
    private readonly addonRepo: Repository<AddonProposal>,
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(Plant)
    private readonly plantRepo: Repository<Plant>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    private readonly dataSource: DataSource,
    private readonly orderState: OrderStateService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * POST /orders/:orderId/addons — vườn đề xuất add-on cho đơn đang khám cây hoặc đang chăm.
   * Lúc khám cây: đề xuất gắn một cây thì cây đó phải đã được khám (chưa khám → 400 PLANT_NOT_ASSESSED).
   */
  async create(accountId: string, orderId: string, dto: CreateAddonDto) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    if (!isAddonProposable(order.status)) {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    const price = BigInt(dto.price);
    if (price < ADDON_MIN_PRICE || price > ADDON_MAX_PRICE) {
      throw new BadRequestException('ADDON_PRICE_OUT_OF_RANGE');
    }

    // Mã add-on sinh ngẫu nhiên, UNIQUE ở DB — trùng (cực hiếm) thì làm lại cả transaction với mã mới.
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { proposal: saved, orderStatus } =
          await this.dataSource.transaction((manager) =>
            this.insertProposal(manager, order.id, accountId, price, dto),
          );
        const view = (await this.toViews([saved], orderStatus))[0];
        // Đề xuất lúc khám cây: khách chưa đồng ý được, hạn 48 giờ chỉ tính từ lúc đơn bắt đầu chăm.
        const respondHint =
          orderStatus === 'IN_CARE'
            ? 'Vui lòng phản hồi trong 48 giờ.'
            : 'Anh/chị trả lời được khi đơn bắt đầu chăm sóc.';
        await this.notifications?.notifyOrderCustomerSafe(order, {
          type: 'ADDON_PROPOSED',
          title: 'Nhà vườn đề xuất dịch vụ phát sinh',
          body: `Đơn ${order.orderCode} có đề xuất "${saved.title}" (${formatVnd(saved.price)}đ). ${respondHint}`,
          refEntity: 'ADDON',
          refId: saved.id,
          metadata: {
            addonId: saved.id,
            addonCode: saved.addonCode,
            orderId: order.id,
            orderCode: order.orderCode,
            price: saved.price,
          },
        });
        return view;
      } catch (err) {
        const isDuplicateCode =
          (err as { code?: string }).code === PG_UNIQUE_VIOLATION;
        if (!isDuplicateCode || attempt >= ADDON_CODE_ATTEMPTS) {
          throw err;
        }
      }
    }
  }

  private async insertProposal(
    manager: EntityManager,
    orderId: string,
    accountId: string,
    price: bigint,
    dto: CreateAddonDto,
  ): Promise<{ proposal: AddonProposal; orderStatus: OrderStatus }> {
    // Khoá dòng đơn: 2 request tạo cùng lúc không vượt được giới hạn số đề xuất đang mở,
    // và không tạo lọt khi vườn vừa chốt biên bản / vừa bấm trả cây.
    const locked = await this.orderState.lock(manager, orderId);
    if (!locked || !isAddonProposable(locked.status)) {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    if (dto.plantId) {
      // Chỉ nhận cây vườn đang giữ / sẽ giữ: cây bị từ chối lúc nhận ở lại nhà khách.
      const plant = await manager.findOne(Plant, {
        where: { id: dto.plantId, serviceOrderId: orderId },
      });
      if (!plant || plant.handoverDecision === 'REJECT') {
        throw new BadRequestException('PLANT_NOT_IN_ORDER');
      }
      // Đang khám cây: phải khám cây đó trước rồi mới đề xuất việc cho nó.
      if (plant.handoverDecision === null) {
        throw new BadRequestException('PLANT_NOT_ASSESSED');
      }
    }
    const now = new Date();
    await expireOverdueAddons(manager, orderId, now, locked.status);
    const openCount = await manager.count(AddonProposal, {
      where: { serviceOrderId: orderId, status: In([...ADDON_OPEN_STATUSES]) },
    });
    if (openCount >= ADDON_MAX_OPEN_PER_ORDER) {
      throw new ConflictException('ADDON_LIMIT_REACHED');
    }
    // Cột NOT NULL: đề xuất lúc khám cây vẫn ghi lúc tạo + 48 giờ, nhưng chưa hết hạn được khi đơn chưa
    // IN_CARE (overdueReason) và được đặt lại lúc đơn vào IN_CARE (restartAddonRespondWindow).
    const proposal = await manager.save(
      manager.create(AddonProposal, {
        serviceOrderId: orderId,
        plantId: dto.plantId ?? null,
        addonCode: generateAddonCode(),
        title: dto.title,
        reason: dto.reason,
        price: price.toString(),
        photoUrls: dto.photoUrls,
        status: 'PENDING' as const,
        respondDueAt: respondDueAt(now),
        createdByAccountId: accountId,
      }),
    );
    return { proposal, orderStatus: locked.status };
  }

  /**
   * GET /orders/:orderId/addons — khách, vườn của đơn (hoặc admin) xem mọi đề xuất, mới nhất trước.
   * Mỗi đề xuất có `canRespond` = khách bấm Đồng ý được chưa (PENDING và đơn IN_CARE).
   */
  async list(accountId: string, role: Role, orderId: string) {
    const order = await this.getOrderForRole(accountId, role, orderId);
    await expireOverdueAddons(
      this.dataSource.manager,
      order.id,
      new Date(),
      order.status,
    );
    const proposals = await this.addonRepo.find({
      where: { serviceOrderId: order.id },
      order: { createdAt: 'DESC' },
    });
    return this.toViews(proposals, order.status);
  }

  /**
   * POST /orders/:orderId/addons/:addonId/respond — khách đồng ý hoặc từ chối.
   * Đồng ý: chỉ khi đơn IN_CARE (đề xuất lúc khám cây → 409 ADDON_ORDER_NOT_IN_CARE, vẫn PENDING);
   * chốt phí dịch vụ 6% và mở hạn trả tiền 24 giờ. Từ chối: lúc nào đề xuất còn PENDING cũng được.
   * Im lặng quá 48 giờ (tính từ lúc đơn IN_CARE) = hết hạn, không ai được đồng ý thay khách vì là tiền của khách.
   * Trạng thái đơn kiểm trong transaction, sau khi khoá ĐƠN rồi mới khoá ĐỀ XUẤT (withLockedAddon).
   */
  async respond(
    accountId: string,
    orderId: string,
    addonId: string,
    dto: RespondAddonDto,
  ) {
    const order = await this.getOrderAsCustomer(accountId, orderId);
    const saved = await this.withLockedAddon(
      order.id,
      addonId,
      (manager, proposal, now, lockedOrder) => {
        if (dto.decision === 'ACCEPT') {
          assertAddonTransition(proposal.status, 'ACCEPTED');
          // Chưa vào kỳ chăm thì chưa có tiền add-on nào: đồng ý phải chờ đơn IN_CARE.
          if (lockedOrder.status !== 'IN_CARE') {
            throw new ConflictException('ADDON_ORDER_NOT_IN_CARE');
          }
          proposal.status = 'ACCEPTED';
          proposal.customerFee = customerFeeFor(
            BigInt(proposal.price),
          ).toString();
          proposal.paymentDueAt = paymentDueAt(now);
        } else {
          assertAddonTransition(proposal.status, 'REJECTED');
          proposal.status = 'REJECTED';
        }
        proposal.decidedAt = now;
        proposal.customerNote = dto.note ?? null;
        return manager.save(proposal);
      },
    );
    await this.notifications?.notifyOrderProviderSafe(order, {
      type: dto.decision === 'ACCEPT' ? 'ADDON_ACCEPTED' : 'ADDON_REJECTED',
      title:
        dto.decision === 'ACCEPT'
          ? 'Khách đã đồng ý dịch vụ phát sinh'
          : 'Khách đã từ chối dịch vụ phát sinh',
      body:
        dto.decision === 'ACCEPT'
          ? `Khách hàng đã đồng ý đề xuất "${saved.title}" thuộc đơn ${order.orderCode} và đang chờ thanh toán.`
          : `Khách hàng đã từ chối đề xuất "${saved.title}" thuộc đơn ${order.orderCode}.`,
      refEntity: 'ADDON',
      refId: saved.id,
      metadata: {
        addonId: saved.id,
        addonCode: saved.addonCode,
        orderId: order.id,
        orderCode: order.orderCode,
      },
    });
    return (await this.toViews([saved], order.status))[0];
  }

  /**
   * POST /orders/:orderId/addons/:addonId/complete — vườn báo đã làm xong add-on khách đã trả tiền.
   * Nội dung báo xong chính là báo cáo add-on khách xem ở GET …/addons.
   */
  async complete(
    accountId: string,
    orderId: string,
    addonId: string,
    dto: CompleteAddonDto,
  ) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    const saved = await this.withLockedAddon(
      order.id,
      addonId,
      (manager, proposal, now) => {
        assertAddonTransition(proposal.status, 'DONE');
        // Add-on gắn một cây thì phải báo tình trạng cây đó; add-on cho cả đơn không có cây nào để báo.
        if (proposal.plantId && !dto.plantHealthAfter) {
          throw new BadRequestException('ADDON_PLANT_HEALTH_REQUIRED');
        }
        if (!proposal.plantId && dto.plantHealthAfter) {
          throw new BadRequestException('ADDON_PLANT_HEALTH_NOT_ALLOWED');
        }
        proposal.status = 'DONE';
        proposal.doneAt = now;
        proposal.donePhotoUrls = dto.photoUrls;
        proposal.doneNote = dto.note;
        proposal.donePlantHealth = dto.plantHealthAfter ?? null;
        return manager.save(proposal);
      },
    );
    await this.notifications?.notifyOrderCustomerSafe(order, {
      type: 'ADDON_COMPLETED',
      title: 'Dịch vụ phát sinh đã hoàn thành',
      body: `Nhà vườn đã hoàn thành "${saved.title}" cho đơn ${order.orderCode}.`,
      refEntity: 'ADDON',
      refId: saved.id,
      metadata: {
        addonId: saved.id,
        addonCode: saved.addonCode,
        orderId: order.id,
        orderCode: order.orderCode,
      },
    });
    return (await this.toViews([saved], order.status))[0];
  }

  /**
   * POST /orders/:orderId/addons/:addonId/refund — vườn trả lại add-on khách đã trả tiền mà không làm được.
   * Chỉ khi add-on PAID và đơn IN_CARE (PAID chỉ tồn tại lúc đang chăm: bắt đầu trả cây bị chặn ADDON_OPEN).
   * Một transaction, khoá ĐƠN trước rồi khoá ĐỀ XUẤT (cùng thứ tự webhook tiền add-on):
   * đề xuất → REFUNDED, dòng hoá đơn ADD_ON → REFUNDED, sổ đơn REFUND −(giá + 6%), lệnh chi REFUND cho khách
   * chi ngay. Nền tảng không giữ đồng phí nào; chia tiền cuối đơn chỉ đọc dòng PAID nên tự bỏ add-on này.
   * Đơn mẫu: add-on 100.000 khách đã chuyển 106.000 → hoàn 106.000, sổ đơn 590.000 → 484.000.
   */
  async refund(
    accountId: string,
    orderId: string,
    addonId: string,
    dto: RefundAddonDto,
  ) {
    const order = await this.getOrderAsProvider(accountId, orderId);
    const saved = await this.dataSource.transaction(async (manager) => {
      const locked = await this.orderState.lock(manager, order.id);
      const proposal = await manager.findOne(AddonProposal, {
        where: { id: addonId, serviceOrderId: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!proposal) {
        throw new NotFoundException('ADDON_NOT_FOUND');
      }
      if (!locked || locked.status !== 'IN_CARE') {
        throw new ConflictException('INVALID_STATE_TRANSITION');
      }
      assertAddonTransition(proposal.status, 'REFUNDED');

      const now = new Date();
      const amount = BigInt(proposal.price) + BigInt(proposal.customerFee);
      await manager.update(
        PaymentComponent,
        { addonId: proposal.id, componentType: 'ADD_ON', status: 'PAID' },
        { status: 'REFUNDED' },
      );
      const balance = await escrowBalance(manager, locked.id, 'ORDER');
      await writeLedgerEntries(manager, locked.id, 'ORDER', balance, [
        {
          type: 'REFUND',
          amount,
          note: `Vườn trả lại add-on ${proposal.addonCode} của đơn ${locked.orderCode}: giá + phí 6%`,
        },
      ]);
      await createCustomerDisbursement(manager, locked, 'REFUND', amount, now);

      proposal.status = 'REFUNDED';
      proposal.refundedAt = now;
      proposal.refundedByAccountId = accountId;
      proposal.refundReason = dto.reason;
      return manager.save(proposal);
    });
    return (await this.toViews([saved], order.status))[0];
  }

  // ---- helpers ----

  /**
   * Khoá dòng ĐƠN rồi khoá dòng ĐỀ XUẤT (cùng thứ tự với refund, webhook tiền add-on, huỷ đơn và lúc đơn
   * vào IN_CARE — tránh deadlock), rồi chạy `change` với đơn đã khoá. Đề xuất vừa quá hạn thì ghi EXPIRED
   * và COMMIT trước, sau đó mới báo 409 ADDON_EXPIRED (ném lỗi trong transaction sẽ làm mất luôn dòng EXPIRED).
   */
  private async withLockedAddon(
    orderId: string,
    addonId: string,
    change: (
      manager: EntityManager,
      proposal: AddonProposal,
      now: Date,
      lockedOrder: ServiceOrder,
    ) => Promise<AddonProposal>,
  ): Promise<AddonProposal> {
    const result = await this.dataSource.transaction(async (manager) => {
      const lockedOrder = await this.orderState.lock(manager, orderId);
      if (!lockedOrder) {
        throw new NotFoundException('ORDER_NOT_FOUND');
      }
      const proposal = await manager.findOne(AddonProposal, {
        where: { id: addonId, serviceOrderId: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!proposal) {
        throw new NotFoundException('ADDON_NOT_FOUND');
      }
      const now = new Date();
      const reason = overdueReason(proposal, now, lockedOrder.status);
      if (reason) {
        await expireAddon(manager, proposal, reason, now);
        return null;
      }
      if (proposal.status === 'EXPIRED') {
        return null;
      }
      return change(manager, proposal, now, lockedOrder);
    });
    if (!result) {
      throw new ConflictException('ADDON_EXPIRED');
    }
    return result;
  }

  private async getOrderForRole(
    accountId: string,
    role: Role,
    orderId: string,
  ) {
    if (role === 'CUSTOMER') {
      return this.getOrderAsCustomer(accountId, orderId);
    }
    if (role === 'PROVIDER') {
      return this.getOrderAsProvider(accountId, orderId, false);
    }
    const order = await this.orderRepo.findOne({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    return order;
  }

  // Cùng luật với handover.service.ts: vườn bị tước APPROVED không được thao tác tiếp trên đơn (chỉ còn xem).
  private async getOrderAsProvider(
    accountId: string,
    orderId: string,
    requireApproved = true,
  ) {
    const provider = await this.providerRepo.findOne({ where: { accountId } });
    if (!provider) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    if (requireApproved && provider.verificationStatus !== 'APPROVED') {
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

  // Trả đúng các field màn hình cần; tiền là chuỗi đồng. Không spread entity.
  // `orderStatus` = trạng thái đơn lúc đọc, để tính `canRespond` (nút Đồng ý của khách bấm được chưa).
  private async toViews(proposals: AddonProposal[], orderStatus: OrderStatus) {
    const plantIds = [
      ...new Set(
        proposals
          .map((proposal) => proposal.plantId)
          .filter((id): id is string => !!id),
      ),
    ];
    const plants = plantIds.length
      ? await this.plantRepo.find({ where: { id: In(plantIds) } })
      : [];
    const plantName = new Map(plants.map((plant) => [plant.id, plant.name]));

    return proposals.map((proposal) => {
      const price = BigInt(proposal.price);
      // Trước khi khách đồng ý, phí chưa chốt vào DB → hiện sẵn 6% để khách thấy đúng số sẽ phải chuyển.
      const customerFee =
        BigInt(proposal.customerFee) > 0n
          ? BigInt(proposal.customerFee)
          : customerFeeFor(price);
      return {
        id: proposal.id,
        orderId: proposal.serviceOrderId,
        addonCode: proposal.addonCode,
        title: proposal.title,
        reason: proposal.reason,
        photoUrls: proposal.photoUrls,
        plant: proposal.plantId
          ? {
              id: proposal.plantId,
              name: plantName.get(proposal.plantId) ?? null,
            }
          : null,
        price: price.toString(),
        customerFee: customerFee.toString(),
        amountDue: (price + customerFee).toString(),
        status: proposal.status,
        // Khách đồng ý được chưa: đề xuất còn chờ và đơn đã vào kỳ chăm. Từ chối thì chỉ cần PENDING.
        canRespond: proposal.status === 'PENDING' && orderStatus === 'IN_CARE',
        respondDueAt: proposal.respondDueAt,
        decidedAt: proposal.decidedAt,
        customerNote: proposal.customerNote,
        paymentDueAt: proposal.paymentDueAt,
        paidAt: proposal.paidAt,
        doneAt: proposal.doneAt,
        donePhotoUrls: proposal.donePhotoUrls,
        doneNote: proposal.doneNote,
        donePlantHealth: proposal.donePlantHealth,
        expiredReason: proposal.expiredReason,
        expiredAt: proposal.expiredAt,
        refundedAt: proposal.refundedAt,
        refundReason: proposal.refundReason,
        createdAt: proposal.createdAt,
      };
    });
  }
}
