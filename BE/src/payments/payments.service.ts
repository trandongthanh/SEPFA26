import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID, timingSafeEqual } from 'crypto';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { buildVietQrUrl } from '../common/bank-info';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { formatVnd } from '../notifications/notification.constants';
import { NotificationsService } from '../notifications/notifications.service';
import { expireAddon, restartAddonRespondWindow } from '../orders/addon-expiry';
import { extractAddonCode, overdueReason } from '../orders/addon-rules';
import { isPastDue } from '../orders/cancel-rules';
import { AddonProposal } from '../orders/entities/addon-proposal.entity';
import { Handover } from '../orders/entities/handover.entity';
import { ServiceOrder } from '../orders/entities/service-order.entity';
import {
  extractOrderCode,
  extractSecurityDepositCode,
} from '../orders/order-code';
import { OrderStateService } from '../orders/order-state.service';
import { assertTransition } from '../orders/order-status';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { canServeAcceptedOrders } from '../providers/provider-access';
import { applyBankPayout } from './bank-payout';
import { DisbursementsService } from './disbursements.service';
import { SepayWebhookDto } from './dto/sepay-webhook.dto';
import { EscrowLedger } from './entities/escrow-ledger.entity';
import { PaymentComponent } from './entities/payment-component.entity';
import { PaymentTransaction } from './entities/payment-transaction.entity';
import { PaymentWebhookLog } from './entities/payment-webhook-log.entity';
import { SecurityDeposit } from './entities/security-deposit.entity';
import { escrowBalance } from './escrow-balance';
import { returnOverpay } from './overpay';
import {
  addonUnmatchedReason,
  depositUnmatchedReason,
  UnmatchedReason,
} from './unmatched-reasons';

// Webhook tới cho một khoản admin đã hoàn — dừng mọi ghi sổ, trả 200 ALREADY_REFUNDED.
class TransactionAlreadyRefundedError extends Error {
  constructor(readonly sepayTxnId: string) {
    super('TRANSACTION_ALREADY_REFUNDED');
  }
}

const PG_UNIQUE_VIOLATION = '23505';

interface ShortPayment {
  // Ai chuyển: khách (tiền đơn, dịch vụ thêm) hay vườn (tiền bảo đảm).
  payer: 'CUSTOMER' | 'PROVIDER';
  purpose: string;
  received: bigint;
  due: bigint;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @InjectRepository(PaymentComponent)
    private readonly componentRepo: Repository<PaymentComponent>,
    @InjectRepository(PaymentTransaction)
    private readonly transactionRepo: Repository<PaymentTransaction>,
    @InjectRepository(PaymentWebhookLog)
    private readonly webhookLogRepo: Repository<PaymentWebhookLog>,
    @InjectRepository(ServiceOrder)
    private readonly orderRepo: Repository<ServiceOrder>,
    @InjectRepository(CustomerProfile)
    private readonly customerRepo: Repository<CustomerProfile>,
    @InjectRepository(AddonProposal)
    private readonly addonRepo: Repository<AddonProposal>,
    @InjectRepository(ProviderProfile)
    private readonly providerRepo: Repository<ProviderProfile>,
    @InjectRepository(SecurityDeposit)
    private readonly depositRepo: Repository<SecurityDeposit>,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    private readonly orderState: OrderStateService,
    private readonly disbursements: DisbursementsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * POST /orders/:id/payment/qr — trả thông tin chuyển khoản + URL ảnh VietQR.
   * Đọc-tính-trả, không ghi DB → gọi lại bao nhiêu lần cũng được.
   * Số tiền + nội dung CK do BE quyết (QR nhúng sẵn) — khách chỉ quét và bấm.
   */
  async getPaymentQr(accountId: string, orderId: string) {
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
    if (order.status !== 'AWAITING_PAYMENT') {
      throw new ConflictException('INVALID_STATE_TRANSITION');
    }
    // Quá hạn thanh toán (bộ quét 5 phút chưa kịp huỷ đơn) → không phát QR nữa, tránh khách chuyển tiền vào đơn sắp huỷ.
    if (isPastDue(order.paymentDueAt, new Date())) {
      throw new ConflictException('ORDER_DEADLINE_PASSED');
    }

    const amount = await this.sumPendingComponents(order.id);
    return this.buildQr(amount, order.orderCode);
  }

  /**
   * POST /orders/:orderId/addons/:addonId/payment/qr — QR trả tiền MỘT add-on khách đã đồng ý.
   * Cùng 6 field với QR của đơn; số tiền = giá add-on + 6% (chốt lúc đồng ý), nội dung CK = mã add-on.
   * Ví dụ add-on 100.000 → amount "106000", transferContent "ADDON1A2B3C4D".
   * Không có tiền add-on trước IN_CARE: đơn không còn / chưa ở IN_CARE → 409 ADDON_ORDER_NOT_IN_CARE.
   */
  async getAddonPaymentQr(accountId: string, orderId: string, addonId: string) {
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
    let proposal = await this.addonRepo.findOne({
      where: { id: addonId, serviceOrderId: order.id },
    });
    if (!proposal) {
      throw new NotFoundException('ADDON_NOT_FOUND');
    }
    // Kiểm hạn lúc chạm: quá 24 giờ chưa trả thì đóng đề xuất, không phát QR nữa.
    // Truyền trạng thái đơn: đề xuất lúc khám cây (đơn chưa IN_CARE) không hết hạn 48 giờ.
    const now = new Date();
    const reason = overdueReason(proposal, now, order.status);
    if (reason) {
      // Tiền vừa về đúng lúc này thì nhận lại đề xuất đã PAID, không bị ghi đè thành hết hạn.
      proposal = await expireAddon(
        this.dataSource.manager,
        proposal,
        reason,
        now,
      );
    }
    if (proposal.status === 'EXPIRED') {
      throw new ConflictException('ADDON_EXPIRED');
    }
    if (proposal.status !== 'ACCEPTED') {
      throw new ConflictException('ADDON_INVALID_STATE');
    }
    // Chốt chặn: webhook add-on cũng chỉ nhận tiền khi đơn IN_CARE → không phát QR cho đơn khác trạng thái.
    if (order.status !== 'IN_CARE') {
      throw new ConflictException('ADDON_ORDER_NOT_IN_CARE');
    }
    const amount = BigInt(proposal.price) + BigInt(proposal.customerFee);
    return this.buildQr(amount.toString(), proposal.addonCode);
  }

  /**
   * POST /orders/:orderId/security-deposit/qr — vườn của đơn lấy QR nộp tiền bảo đảm tại chỗ.
   * Đọc-tính-trả, không ghi DB → gọi lại bao nhiêu lần cũng được trong lúc khoản còn PENDING.
   * Đơn mẫu: amount "3400000", transferContent "BAODAM5E6F7A8B", dueAt = lúc khách đồng ý + 2 giờ.
   * Khoản đã nộp / đã huỷ / khách chưa đồng ý biên bản → 409 SECURITY_DEPOSIT_NOT_PENDING.
   * Khoản còn PENDING nhưng đã quá hạn 2 giờ → 409 SECURITY_DEPOSIT_EXPIRED.
   */
  async getSecurityDepositQr(accountId: string, orderId: string) {
    // Người ngoài đơn → 404, chống IDOR (cùng luật với các route bàn giao của vườn).
    const provider = await this.providerRepo.findOne({
      where: { accountId },
      relations: { account: true },
    });
    if (!provider) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    // Vườn bị Admin từ chối không được tiếp tục bàn giao — nộp bảo đảm là bước đưa đơn vào IN_CARE.
    if (!canServeAcceptedOrders(provider)) {
      throw new ForbiddenException('PROFILE_NOT_APPROVED');
    }
    const order = await this.orderRepo.findOne({
      where: { id: orderId, providerId: provider.id },
    });
    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }
    const deposit = await this.depositRepo.findOne({
      where: {
        serviceOrderId: order.id,
        providerId: provider.id,
        status: 'PENDING',
      },
    });
    if (!deposit) {
      throw new ConflictException('SECURITY_DEPOSIT_NOT_PENDING');
    }
    // Quá 2 giờ mà bộ quét chưa kịp huỷ đơn: không phát QR nữa, vì tiền chuyển lúc này webhook cũng
    // không ghi nhận (khách đồng ý 09:00 → hạn 11:00; 11:01 vườn xin QR → 409).
    if (deposit.dueAt.getTime() <= Date.now()) {
      throw new ConflictException('SECURITY_DEPOSIT_EXPIRED');
    }
    // Cùng hình dạng với QR tiền đơn / QR add-on (qrImageUrl + thông tin ngân hàng), thêm hạn nộp.
    return {
      ...this.buildQr(deposit.amount, deposit.depositCode),
      dueAt: deposit.dueAt,
    };
  }

  // Thông tin chuyển khoản + URL ảnh VietQR — dùng chung cho tiền đơn, tiền add-on và tiền bảo đảm.
  private buildQr(amount: string, transferContent: string) {
    const bin = this.config.get<string>('BANK_BIN')!;
    const accountNumber = this.config.get<string>('BANK_ACCOUNT_NUMBER')!;
    const accountName = this.config.get<string>('BANK_ACCOUNT_NAME')!;
    const qrImageUrl = buildVietQrUrl({
      bin,
      account: accountNumber,
      amount,
      addInfo: transferContent,
      accountName,
    });

    return {
      qrImageUrl,
      bankBin: bin,
      bankAccountNumber: accountNumber,
      bankAccountName: accountName,
      amount,
      transferContent,
    };
  }

  /**
   * POST /webhooks/sepay — tiền vào → PAID.
   * Trình tự sống còn (mỗi bước có lý do, đổi thứ tự là sinh lỗi cũ):
   * (1) GHI LOG TRƯỚC MỌI THỨ — kể cả khi auth sai vẫn còn dấu vết trong DB;
   *     UNIQUE sepay_txn_id = chốt idempotency, nhưng trùng KHÔNG đồng nghĩa
   *     đã xử lý: phải đọc lại processed — false là lần trước chết dở, xử lý tiếp.
   * (2) Soi Apikey constant-time.
   * (3) Tự validate body thô bằng DTO với luật mềm (field lạ bỏ qua, không 400).
   * (4) Đối chiếu: ĐÚNG số tài khoản của mình; tiền RA rẽ sang handleOutgoingTransfer (ngân hàng tự xác
   *     nhận lệnh chi), còn lại phải là tiền vào.
   * (5) Mọi ca tiền thật vào mà không xử lý được → vẫn ghi transactions
   *     (PENDING, có thể chưa gắn đơn) — sổ tài chính không được trắng.
   * (6) Đủ tiền → 1 transaction DB: TRANSACTION + DEPOSIT ledger
   *     + components PAID + đơn PAID + log processed. THU ĐỦ (escrow),
   *     không thanh toán một phần. Mọi ca "không xử lý" đều trả 200
   *     (trả 4xx là SePay dội lại vô hạn).
   */
  async handleSepayWebhook(
    authorization: string | undefined,
    rawBody: Record<string, unknown>,
  ) {
    try {
      return await this.processSepayWebhook(authorization, rawBody);
    } catch (err) {
      if (!(err instanceof TransactionAlreadyRefundedError)) {
        throw err;
      }
      this.logger.warn(
        `Webhook ${err.sepayTxnId}: khoản này admin đã hoàn, không ghi nhận vào đơn`,
      );
      await this.webhookLogRepo.update(
        { sepayTxnId: err.sepayTxnId },
        { processed: true },
      );
      return { success: true, ignored: 'ALREADY_REFUNDED' };
    }
  }

  private async processSepayWebhook(
    authorization: string | undefined,
    rawBody: Record<string, unknown>,
  ) {
    // (1) Log trước — id thiếu/hỏng vẫn phải ghi được: sinh khóa thay thế.
    const rawId = rawBody['id'];
    const sepayTxnId =
      typeof rawId === 'number' ||
      (typeof rawId === 'string' && rawId.trim() !== '')
        ? String(rawId).trim()
        : `INVALID:${randomUUID()}`;

    let log: PaymentWebhookLog;
    try {
      log = await this.webhookLogRepo.save(
        this.webhookLogRepo.create({
          sepayTxnId,
          rawPayload: rawBody,
          processed: false,
        }),
      );
    } catch (err) {
      if ((err as { code?: string }).code !== PG_UNIQUE_VIOLATION) {
        throw err;
      }
      const existing = await this.webhookLogRepo.findOne({
        where: { sepayTxnId },
      });
      if (!existing) {
        throw err;
      }
      if (existing.processed) {
        // Trùng thật (SePay retry sau khi mình đã xử lý xong) — không lặp lại.
        return { success: true, duplicated: true };
      }
      // Lần trước chết giữa chừng → dùng lại dòng log cũ, xử lý tiếp.
      log = existing;
    }

    // (2) Auth SAU log: key lệch thì 401 nhưng DB vẫn còn bằng chứng cú gọi.
    this.assertWebhookKey(authorization);

    // (3) Validate luật mềm: áp khuôn DTO lên body thô, field lạ chỉ bị bỏ.
    const dto = plainToInstance(SepayWebhookDto, rawBody);
    const errors = await validate(dto, { whitelist: true });
    if (errors.length > 0) {
      const fields = errors.map((e) => e.property).join(', ');
      this.logger.warn(
        `Webhook ${sepayTxnId}: payload không hợp lệ (${fields})`,
      );
      return { success: true, ignored: 'INVALID_PAYLOAD' };
    }

    // (4) Biến động phải ở ĐÚNG tài khoản mình theo dõi (cả tiền vào lẫn tiền ra) — lệch là không phải
    // tiền của hệ thống, chỉ ghi log, không ghi sổ tài chính.
    const expectedAccount = this.config.get<string>('BANK_ACCOUNT_NUMBER')!;
    if (dto.accountNumber !== expectedAccount) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: tài khoản ${dto.accountNumber} không khớp cấu hình`,
      );
      return { success: true, ignored: 'ACCOUNT_MISMATCH' };
    }

    const transferAmount = BigInt(dto.transferAmount);
    if (transferAmount <= 0n) {
      this.logger.warn(`Webhook ${sepayTxnId}: số tiền 0, bỏ qua`);
      return { success: true, ignored: 'ZERO_AMOUNT' };
    }

    // Tiền RA khỏi tài khoản nền tảng: admin vừa chuyển cho một lệnh chi → ngân hàng tự xác nhận lệnh đó.
    if (dto.transferType === 'out') {
      return this.handleOutgoingTransfer(
        log,
        sepayTxnId,
        dto,
        rawBody,
        transferAmount,
      );
    }
    if (dto.transferType !== 'in') {
      return { success: true, ignored: 'NOT_INCOMING' };
    }

    // Từ đây trở xuống: tiền THẬT đã vào tài khoản mình — mọi nhánh thoát
    // đều phải để lại dấu vết trong transactions (5).

    // Tiền bảo đảm của vườn có mã riêng (BAODAM + 8 hex, không lẫn với mã đơn / mã add-on)
    // → rẽ nhánh trước khi tìm mã đơn.
    const depositCode = extractSecurityDepositCode(dto.content ?? '');
    if (depositCode) {
      return this.handleSecurityDepositPayment(
        log,
        sepayTxnId,
        dto,
        rawBody,
        depositCode,
        transferAmount,
      );
    }

    // Tiền add-on có mã riêng (ADDON + 8 hex, không lẫn với mã đơn) → rẽ nhánh trước khi tìm mã đơn.
    const addonCode = extractAddonCode(dto.content ?? '');
    if (addonCode) {
      return this.handleAddonPayment(
        log,
        sepayTxnId,
        dto,
        rawBody,
        addonCode,
        transferAmount,
      );
    }

    const orderCode = extractOrderCode(dto.content ?? '');
    if (!orderCode) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: không tìm thấy mã đơn trong nội dung CK`,
      );
      await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        null,
        'NO_CODE',
      );
      return { success: true, ignored: 'ORDER_CODE_NOT_FOUND' };
    }

    const order = await this.orderRepo.findOne({ where: { orderCode } });
    if (!order) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: mã ${orderCode} không khớp đơn nào`,
      );
      await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        null,
        'CODE_NOT_FOUND',
      );
      return { success: true, ignored: 'ORDER_NOT_MATCHED' };
    }
    await this.webhookLogRepo.update(log.id, { matchedOrderId: order.id });

    if (order.status !== 'AWAITING_PAYMENT') {
      this.logger.warn(
        `Webhook ${sepayTxnId}: đơn ${orderCode} đang ${order.status}, bỏ qua`,
      );
      await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        order.id,
        'ORDER_NOT_AWAITING_PAYMENT',
      );
      return { success: true, ignored: 'ORDER_NOT_AWAITING_PAYMENT' };
    }
    // Tiền về SAU hạn thanh toán (bộ quét chưa kịp huỷ đơn) → không ghi nhận, lưu lại chờ admin hoàn tay.
    // Nếu vẫn nhận thì khách vừa trả xong đã rơi vào 3 giờ cuối trước giờ hẹn, huỷ là mất phí lấy cây.
    if (isPastDue(order.paymentDueAt, new Date())) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: đơn ${orderCode} đã quá hạn thanh toán, bỏ qua`,
      );
      await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        order.id,
        'PAYMENT_DEADLINE_PASSED',
      );
      return { success: true, ignored: 'PAYMENT_DEADLINE_PASSED' };
    }

    const amountDue = BigInt(await this.sumPendingComponents(order.id));
    if (transferAmount < amountDue) {
      // KHÔNG thanh toán một phần — đơn đứng yên, tiền vẫn vào sổ chờ admin.
      this.logger.warn(
        `Webhook ${sepayTxnId}: đơn ${orderCode} thiếu tiền (nhận ${transferAmount}, cần ${amountDue})`,
      );
      const recorded = await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        order.id,
        'INSUFFICIENT_AMOUNT',
      );
      if (recorded) {
        await this.notifyShortPayment(order, {
          payer: 'CUSTOMER',
          purpose: `đơn ${orderCode}`,
          received: transferAmount,
          due: amountDue,
        });
      }
      return { success: true, ignored: 'INSUFFICIENT_AMOUNT' };
    }

    // (6) Đủ tiền → nguyên tử hoá 5 thao tác trong 1 transaction DB.
    assertTransition(order.status, 'PAID');
    const outcome = await this.dataSource.transaction(async (manager) => {
      // Khóa dòng đơn + re-check: 2 webhook khác txnId cùng trả 1 đơn chỉ 1 cái ăn.
      const lockedOrder = await manager.findOne(ServiceOrder, {
        where: { id: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedOrder || lockedOrder.status !== 'AWAITING_PAYMENT') {
        return 'ORDER_NOT_AWAITING_PAYMENT' as const;
      }
      // Kiểm lại hạn SAU khoá: tiền qua kiểm nhanh lúc 14:59:59.9 nhưng chờ khoá tới 15:00:00.05
      // thì đã quá hạn — không ghi nhận. Một `now` dùng chung cho kiểm hạn, thối dư và paidAt.
      const now = new Date();
      if (isPastDue(lockedOrder.paymentDueAt, now)) {
        return 'PAYMENT_DEADLINE_PASSED' as const;
      }

      const txn = await this.saveSuccessTransaction(
        manager,
        order.id,
        sepayTxnId,
        transferAmount,
        dto,
        rawBody,
      );

      // Tiền bảo đảm khai giá (dòng DECLARED_DEPOSIT, nếu có) vào sổ RIÊNG của nó đúng bằng số phải nộp;
      // phần còn lại vào sổ đơn (phần chuyển dư thối ngay ở dưới). Đơn mẫu nhận 784.000: sổ khai giá 300.000,
      // sổ đơn 484.000. transferAmount ≥ amountDue đã kiểm ở trên nên phần sổ đơn không âm.
      const declaredComponent = await manager.findOne(PaymentComponent, {
        where: {
          serviceOrderId: order.id,
          componentType: 'DECLARED_DEPOSIT',
          status: 'PENDING',
        },
      });
      const declaredAmount = BigInt(declaredComponent?.amount ?? '0');
      const orderAmount = transferAmount - declaredAmount;
      const lastBalance = await escrowBalance(manager, order.id);
      await manager.save(
        manager.create(EscrowLedger, {
          serviceOrderId: order.id,
          transactionId: txn.id,
          entryType: 'DEPOSIT' as const,
          amount: orderAmount.toString(),
          balanceAfter: (lastBalance + orderAmount).toString(),
          note: `Thu đủ đơn ${order.orderCode} qua SePay #${sepayTxnId}`,
        }),
      );
      // Chuyển dư → thối ngay cho khách (sổ đơn chỉ giữ đúng số trên hoá đơn).
      // Đơn mẫu cần 484.000 nhận 500.000 → OVERPAY_RETURN −16.000, lệnh chi 16.000 chi ngay.
      await returnOverpay(
        manager,
        lockedOrder,
        'ORDER',
        transferAmount - amountDue,
        'CUSTOMER',
        now,
        txn.id,
      );
      if (declaredAmount > 0n) {
        const declaredBalance = await escrowBalance(
          manager,
          order.id,
          'DECLARED',
        );
        await manager.save(
          manager.create(EscrowLedger, {
            serviceOrderId: order.id,
            transactionId: txn.id,
            book: 'DECLARED' as const,
            entryType: 'DECLARED_IN' as const,
            amount: declaredAmount.toString(),
            balanceAfter: (declaredBalance + declaredAmount).toString(),
            note: `Khách nộp tiền bảo đảm khai giá đơn ${order.orderCode} qua SePay #${sepayTxnId}`,
          }),
        );
      }

      await manager.update(
        PaymentComponent,
        { serviceOrderId: order.id, status: 'PENDING' },
        { status: 'PAID' },
      );

      lockedOrder.status = 'PAID';
      lockedOrder.paidAt = now;
      await manager.save(lockedOrder);
      await manager.update(PaymentWebhookLog, log.id, { processed: true });
      return 'PAID' as const;
    });

    if (outcome !== 'PAID') {
      // Thua re-check (đơn vừa được webhook khác trả xong / bị huỷ) hoặc hạn trôi qua trong lúc chờ khoá
      // — tiền vẫn phải vào sổ, chờ admin xử.
      this.logger.warn(
        `Webhook ${sepayTxnId}: đơn ${orderCode} bỏ qua sau khi khoá (${outcome})`,
      );
      await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        order.id,
        outcome,
      );
      return { success: true, ignored: outcome };
    }
    await this.notifications?.notifyOrderPartiesSafe(order, {
      customer: {
        type: 'ORDER_PAID',
        title: `Thanh toán đơn ${orderCode} thành công`,
        body: `Hệ thống đã nhận đủ ${formatVnd(transferAmount)}đ cho đơn ${orderCode}.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata: {
          orderId: order.id,
          orderCode,
          amount: transferAmount.toString(),
        },
      },
      provider: {
        type: 'ORDER_PAID',
        title: `Đơn ${orderCode} đã được thanh toán`,
        body: `Khách hàng đã thanh toán thành công đơn ${orderCode}. Bạn có thể chuẩn bị nhận cây theo lịch hẹn.`,
        refEntity: 'ORDER',
        refId: order.id,
        metadata: {
          orderId: order.id,
          orderCode,
          amount: transferAmount.toString(),
        },
      },
    });
    return { success: true, orderCode, status: 'PAID' };
  }

  /**
   * Tiền add-on vào (đơn đang IN_CARE, trạng thái đơn KHÔNG đổi).
   * Đạt khi: đề xuất ACCEPTED, còn hạn trả 24 giờ, đủ tiền (giá + 6%) → 1 transaction DB:
   * giao dịch SUCCESS + bút toán DEPOSIT + dòng hoá đơn ADD_ON (sinh ra đã PAID) + đề xuất PAID.
   * Không đạt (quá hạn, thiếu tiền, đề xuất đã trả / đã đóng) → tiền thật vẫn ghi `transactions` PENDING
   * gắn đơn để admin hoàn tay, trả 200 như mọi nhánh "không xử lý" khác.
   */
  private async handleAddonPayment(
    log: PaymentWebhookLog,
    sepayTxnId: string,
    dto: SepayWebhookDto,
    rawBody: Record<string, unknown>,
    addonCode: string,
    transferAmount: bigint,
  ) {
    const found = await this.addonRepo.findOne({ where: { addonCode } });
    if (!found) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: mã add-on ${addonCode} không khớp đề xuất nào`,
      );
      await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        null,
        'CODE_NOT_FOUND',
      );
      return { success: true, ignored: 'ADDON_NOT_MATCHED' };
    }
    const orderId = found.serviceOrderId;
    await this.webhookLogRepo.update(log.id, { matchedOrderId: orderId });

    let addonOrderInfo: {
      id: string;
      orderCode: string;
      customerId: string;
      providerId: string;
    } | null = null;
    const ignored = await this.dataSource.transaction(async (manager) => {
      // Khoá đơn trước (sổ ký quỹ theo đơn: 2 khoản tiền cùng vào không ghi chồng số dư), rồi khoá đề xuất.
      const order = await manager.findOne(ServiceOrder, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      const proposal = await manager.findOne(AddonProposal, {
        where: { id: found.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order || !proposal) {
        return 'ADDON_NOT_PAYABLE';
      }
      const now = new Date();
      // Truyền trạng thái đơn đã khoá: đề xuất tạo lúc khám cây không bị đóng NO_RESPONSE trước IN_CARE.
      const reason = overdueReason(proposal, now, order.status);
      if (reason) {
        // Tiền về sau hạn: đóng đề xuất (dòng này được commit vì không ném lỗi), tiền chờ admin hoàn.
        await expireAddon(manager, proposal, reason, now);
        return 'ADDON_NOT_PAYABLE';
      }
      if (proposal.status !== 'ACCEPTED' || order.status !== 'IN_CARE') {
        return 'ADDON_NOT_PAYABLE';
      }
      const amountDue = BigInt(proposal.price) + BigInt(proposal.customerFee);
      if (transferAmount < amountDue) {
        return 'INSUFFICIENT_AMOUNT';
      }

      const txn = await this.saveSuccessTransaction(
        manager,
        order.id,
        sepayTxnId,
        transferAmount,
        dto,
        rawBody,
      );
      const lastBalance = await escrowBalance(manager, order.id);
      await manager.save(
        manager.create(EscrowLedger, {
          serviceOrderId: order.id,
          transactionId: txn.id,
          entryType: 'DEPOSIT' as const,
          amount: transferAmount.toString(),
          balanceAfter: (lastBalance + transferAmount).toString(),
          note: `Thu add-on ${proposal.addonCode} của đơn ${order.orderCode} qua SePay #${sepayTxnId}`,
        }),
      );
      // Chuyển dư tiền add-on → thối ngay cho khách.
      await returnOverpay(
        manager,
        order,
        'ORDER',
        transferAmount - amountDue,
        'CUSTOMER',
        now,
        txn.id,
      );
      // Dòng hoá đơn add-on chỉ sinh khi tiền đã về → không bao giờ có dòng PENDING mồ côi.
      await manager.save(
        manager.create(PaymentComponent, {
          serviceOrderId: order.id,
          addonId: proposal.id,
          componentType: 'ADD_ON' as const,
          amount: proposal.price,
          customerFee: proposal.customerFee,
          status: 'PAID' as const,
        }),
      );
      proposal.status = 'PAID';
      proposal.paidAt = now;
      await manager.save(proposal);
      await manager.update(PaymentWebhookLog, log.id, { processed: true });
      addonOrderInfo = {
        id: order.id,
        orderCode: order.orderCode,
        customerId: order.customerId,
        providerId: order.providerId,
      };
      return null;
    });

    if (ignored) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: add-on ${addonCode} không ghi nhận được (${ignored}, nhận ${transferAmount})`,
      );
      const recorded = await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        orderId,
        addonUnmatchedReason(ignored),
      );
      if (recorded && ignored === 'INSUFFICIENT_AMOUNT') {
        await this.notifyShortPaymentByOrderId(orderId, {
          payer: 'CUSTOMER',
          purpose: `dịch vụ thêm "${found.title}"`,
          received: transferAmount,
          due: BigInt(found.price) + BigInt(found.customerFee),
        });
      }
      return { success: true, ignored };
    }
    if (addonOrderInfo) {
      const targetOrder = addonOrderInfo as {
        id: string;
        orderCode: string;
        customerId: string;
        providerId: string;
      };
      await this.notifications?.notifyOrderPartiesSafe(targetOrder, {
        customer: {
          type: 'ADDON_PAID',
          title: `Thanh toán dịch vụ phát sinh thành công`,
          body: `Hệ thống đã nhận ${formatVnd(transferAmount)}đ cho dịch vụ phát sinh "${found.title}" của đơn ${targetOrder.orderCode}.`,
          refEntity: 'ADDON',
          refId: found.id,
          metadata: {
            addonId: found.id,
            addonCode,
            orderId: targetOrder.id,
            orderCode: targetOrder.orderCode,
            amount: transferAmount.toString(),
          },
        },
        provider: {
          type: 'ADDON_PAID',
          title: `Khách đã thanh toán dịch vụ phát sinh`,
          body: `Khách hàng đã thanh toán "${found.title}" cho đơn ${targetOrder.orderCode}. Bạn có thể tiến hành thực hiện.`,
          refEntity: 'ADDON',
          refId: found.id,
          metadata: {
            addonId: found.id,
            addonCode,
            orderId: targetOrder.id,
            orderCode: targetOrder.orderCode,
            amount: transferAmount.toString(),
          },
        },
      });
    }
    return { success: true, addonCode, status: 'PAID' };
  }

  /**
   * Tiền bảo đảm của vườn vào (đơn đang HANDOVER_AWAITING_CONFIRM, phiên nhận cây AWAITING_DEPOSIT).
   * Đạt khi: khoản còn PENDING, đơn còn chờ, còn hạn 2 giờ, đủ tiền → 1 transaction DB: giao dịch SUCCESS + bút toán
   * SECURITY_IN vào sổ BẢO ĐẢM (số thực nhận) + khoản PAID + phiên nhận cây CONFIRMED + đơn IN_CARE,
   * ngày chăm tính từ LÚC NÀY (trước đó vườn chưa được mang cây đi).
   * Đơn mẫu: vườn chuyển 3.400.000 nội dung BAODAM5E6F7A8B → sổ bảo đảm +3.400.000 (sổ đơn vẫn 484.000).
   * Cùng transaction: đề xuất add-on tạo lúc khám cây còn PENDING được đặt lại hạn trả lời = lúc này + 48 giờ;
   * thông báo cho khách kèm số đề xuất đang chờ trả lời (metadata.pendingAddonCount, luôn có).
   * Không đạt (thiếu tiền, quá hạn, khoản đã nộp / đã huỷ, mã không khớp) → tiền thật vẫn ghi `transactions`
   * PENDING để admin hoàn tay cho vườn, trả 200 như mọi nhánh "không xử lý" khác, không đổi gì khác.
   */
  private async handleSecurityDepositPayment(
    log: PaymentWebhookLog,
    sepayTxnId: string,
    dto: SepayWebhookDto,
    rawBody: Record<string, unknown>,
    depositCode: string,
    transferAmount: bigint,
  ) {
    const found = await this.depositRepo.findOne({ where: { depositCode } });
    if (!found) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: mã bảo đảm ${depositCode} không khớp khoản nào`,
      );
      await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        null,
        'CODE_NOT_FOUND',
      );
      return { success: true, ignored: 'SECURITY_DEPOSIT_NOT_MATCHED' };
    }
    const orderId = found.serviceOrderId;
    await this.webhookLogRepo.update(log.id, { matchedOrderId: orderId });

    let depositOrderInfo: {
      id: string;
      orderCode: string;
      customerId: string;
      providerId: string;
      pendingAddonCount: number;
    } | null = null;
    const ignored = await this.dataSource.transaction(async (manager) => {
      // Khoá đơn trước rồi khoá khoản bảo đảm — cùng thứ tự với nhánh vườn huỷ / bộ quét 2 giờ,
      // nên tiền về và lệnh huỷ chạy cùng lúc chỉ một bên thắng.
      const order = await this.orderState.lock(manager, orderId);
      const deposit = await manager.findOne(SecurityDeposit, {
        where: { id: found.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !order ||
        !deposit ||
        deposit.status !== 'PENDING' ||
        order.status !== 'HANDOVER_AWAITING_CONFIRM'
      ) {
        return 'SECURITY_DEPOSIT_NOT_PENDING';
      }
      const now = new Date();
      // Chỉ ghi nhận khi "đủ tiền và còn hạn": quá 2 giờ thì đơn sắp bị bộ quét huỷ, hoàn khách 100%
      // → tiền tới trễ ghi chờ admin hoàn tay cho vườn, không đưa đơn vào IN_CARE nữa.
      if (deposit.dueAt.getTime() <= now.getTime()) {
        return 'SECURITY_DEPOSIT_EXPIRED';
      }
      if (transferAmount < BigInt(deposit.amount)) {
        // KHÔNG nhận một phần — giống luật thanh toán đơn.
        return 'INSUFFICIENT_AMOUNT';
      }

      const txn = await this.saveSuccessTransaction(
        manager,
        order.id,
        sepayTxnId,
        transferAmount,
        dto,
        rawBody,
      );
      // Ghi toàn bộ tiền thật nhận vào sổ BẢO ĐẢM (phần dư thối ngay ở dưới); balance_after là số dư riêng sổ này.
      const lastBalance = await escrowBalance(manager, order.id, 'SECURITY');
      await manager.save(
        manager.create(EscrowLedger, {
          serviceOrderId: order.id,
          transactionId: txn.id,
          book: 'SECURITY' as const,
          entryType: 'SECURITY_IN' as const,
          amount: transferAmount.toString(),
          balanceAfter: (lastBalance + transferAmount).toString(),
          note: `Vườn nộp tiền bảo đảm đơn ${order.orderCode} (${deposit.depositCode}) qua SePay #${sepayTxnId}`,
        }),
      );
      // Vườn nộp dư → trả phần dư cho vườn ngay; sổ bảo đảm chỉ giữ đúng số phải nộp.
      await returnOverpay(
        manager,
        order,
        'SECURITY',
        transferAmount - BigInt(deposit.amount),
        'PROVIDER',
        now,
        txn.id,
      );
      deposit.status = 'PAID';
      deposit.paidAt = now;
      deposit.transactionId = txn.id;
      await manager.save(deposit);

      await manager.update(
        Handover,
        {
          serviceOrderId: order.id,
          handoverType: 'IN',
          status: 'AWAITING_DEPOSIT',
        },
        { status: 'CONFIRMED', confirmedAt: now },
      );

      // Điểm khoá giá CHÍNH THỨC + bắt đầu kỳ chăm: gói 30 ngày → care_due_at = now + 30 ngày.
      order.careStartedAt = now;
      order.careDueAt = new Date(
        now.getTime() + order.durationDaysSnapshot * 24 * 60 * 60 * 1000,
      );
      await this.orderState.apply(manager, order, 'IN_CARE');
      // Đề xuất add-on tạo lúc khám cây: đồng hồ 48 giờ trả lời bắt đầu từ lúc này (đơn đã khoá ở trên).
      const pendingAddonCount = await restartAddonRespondWindow(
        manager,
        order.id,
        now,
      );
      await manager.update(PaymentWebhookLog, log.id, { processed: true });
      depositOrderInfo = {
        id: order.id,
        orderCode: order.orderCode,
        customerId: order.customerId,
        providerId: order.providerId,
        pendingAddonCount,
      };
      return null;
    });

    if (ignored) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: tiền bảo đảm ${depositCode} không ghi nhận được (${ignored}, nhận ${transferAmount})`,
      );
      const recorded = await this.recordPendingTransaction(
        log,
        sepayTxnId,
        dto,
        rawBody,
        orderId,
        depositUnmatchedReason(ignored),
      );
      if (recorded && ignored === 'INSUFFICIENT_AMOUNT') {
        await this.notifyShortPaymentByOrderId(orderId, {
          payer: 'PROVIDER',
          purpose: 'tiền bảo đảm',
          received: transferAmount,
          due: BigInt(found.amount),
        });
      }
      return { success: true, ignored };
    }
    if (depositOrderInfo) {
      const targetOrder = depositOrderInfo as {
        id: string;
        orderCode: string;
        customerId: string;
        providerId: string;
        pendingAddonCount: number;
      };
      const { pendingAddonCount } = targetOrder;
      const addonHint =
        pendingAddonCount > 0
          ? ` Có ${pendingAddonCount} dịch vụ thêm đang chờ anh/chị trả lời.`
          : '';
      await this.notifications?.notifyOrderPartiesSafe(targetOrder, {
        customer: {
          type: 'SECURITY_DEPOSIT_PAID',
          title: `Đơn ${targetOrder.orderCode} chính thức bắt đầu chăm sóc`,
          body: `Nhà vườn đã hoàn tất tiền bảo đảm cho đơn ${targetOrder.orderCode}. Kỳ chăm sóc cây đã bắt đầu.${addonHint}`,
          refEntity: 'ORDER',
          refId: targetOrder.id,
          metadata: {
            orderId: targetOrder.id,
            orderCode: targetOrder.orderCode,
            depositCode,
            pendingAddonCount,
          },
        },
        provider: {
          type: 'SECURITY_DEPOSIT_PAID',
          title: `Đã nhận tiền bảo đảm đơn ${targetOrder.orderCode}`,
          body: `Hệ thống đã ghi nhận ${formatVnd(transferAmount)}đ tiền bảo đảm. Đơn ${targetOrder.orderCode} chuyển sang trạng thái Đang chăm sóc.`,
          refEntity: 'ORDER',
          refId: targetOrder.id,
          metadata: {
            orderId: targetOrder.id,
            orderCode: targetOrder.orderCode,
            depositCode,
            amount: transferAmount.toString(),
          },
        },
      });
    }
    return { success: true, depositCode, status: 'PAID' };
  }

  // ---- helpers ----

  /**
   * Webhook tiền RA (transferType 'out'): admin vừa quét QR chuyển cho một lệnh chi → khớp mã GIAINGAN… +
   * số tiền (bank-payout.ts) rồi ghi dòng transactions OUT, cùng một transaction với việc đổi lệnh chi và
   * đánh dấu log đã xử lý. KHÔNG ghi escrow_ledger (bút toán đã ghi lúc tạo lệnh chi).
   *   khớp (PAID / ATTACHED) → transactions OUT SUCCESS gắn đơn của lệnh;
   *   không khớp (OUT_*)     → transactions OUT PENDING kèm lý do, lệnh không đổi — đợt này chỉ lưu,
   *                            màn tiền chưa khớp lọc IN nên không ai đem dòng này đi hoàn;
   *   REPLAY                 → lệnh đã gắn chính giao dịch này, không ghi gì thêm.
   * Hai webhook cùng id SePay chạy song song: cùng khoá dòng lệnh chi → người sau thấy REPLAY; ca không
   * khớp thì người sau đụng UNIQUE sepay_txn_id → trả duplicated (không 500 để SePay khỏi gửi lại mãi).
   * Thông báo cho người nhận gửi SAU commit; lỗi gửi không làm hỏng việc đã ghi.
   */
  private async handleOutgoingTransfer(
    log: PaymentWebhookLog,
    sepayTxnId: string,
    dto: SepayWebhookDto,
    rawBody: Record<string, unknown>,
    transferAmount: bigint,
  ) {
    const now = new Date();
    let result: Awaited<ReturnType<typeof applyBankPayout>>;
    try {
      result = await this.dataSource.transaction(async (manager) => {
        const payout = await applyBankPayout(manager, {
          content: dto.content ?? '',
          amount: transferAmount,
          sepayTxnId,
          referenceCode: dto.referenceCode,
          now,
        });
        const orderId = payout.disbursement?.serviceOrderId ?? null;
        const recorded = await manager.exists(PaymentTransaction, {
          where: { sepayTxnId },
        });
        if (payout.outcome !== 'REPLAY' && !recorded) {
          const matched =
            payout.outcome === 'PAID' || payout.outcome === 'ATTACHED';
          await manager.save(
            manager.create(PaymentTransaction, {
              serviceOrderId: orderId,
              direction: 'OUT' as const,
              amount: transferAmount.toString(),
              sepayTxnId,
              transferContent: dto.content?.slice(0, 255) ?? null,
              status: matched ? ('SUCCESS' as const) : ('PENDING' as const),
              rawPayload: rawBody,
              unmatchedReason: matched
                ? null
                : (payout.outcome as UnmatchedReason),
            }),
          );
        }
        await manager.update(PaymentWebhookLog, log.id, {
          processed: true,
          matchedOrderId: orderId,
        });
        return payout;
      });
    } catch (err) {
      // Chỉ nuốt đúng ca webhook cùng id SePay chạy song song đụng UNIQUE transactions.sepay_txn_id
      // (tên index do TypeORM sinh, khác nhau giữa DB → nhận theo detail của Postgres). Trùng khoá khác
      // là lỗi thật → ném tiếp, SePay gửi lại; không trả 200 làm mất giao dịch tiền ra.
      const pgError = err as {
        code?: string;
        detail?: string;
        driverError?: { detail?: string };
      };
      const detail = pgError.driverError?.detail ?? pgError.detail ?? '';
      if (
        pgError.code !== PG_UNIQUE_VIOLATION ||
        !detail.includes('(sepay_txn_id)')
      ) {
        throw err;
      }
      this.logger.warn(
        `Webhook ${sepayTxnId}: tiền ra đã có dòng transactions (webhook trùng chạy song song)`,
      );
      return { success: true, duplicated: true };
    }

    const { outcome, disbursement, early, held } = result;
    if (outcome !== 'PAID' && outcome !== 'ATTACHED' && outcome !== 'REPLAY') {
      this.logger.warn(
        `Webhook ${sepayTxnId}: tiền ra ${transferAmount}đ không khớp lệnh chi (${outcome})`,
      );
    }
    if (early && disbursement) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: lệnh chi ${disbursement.id} được chuyển TRƯỚC hạn đối soát (${disbursement.eligibleAt.toISOString()})`,
      );
    }
    if (held && disbursement) {
      this.logger.warn(
        `Webhook ${sepayTxnId}: lệnh chi ${disbursement.id} được chuyển khi đang bị giữ vì khiếu nại hoặc đã huỷ`,
      );
      await this.notifications?.notifyAdminsSafe({
        type: 'SYSTEM_ANNOUNCEMENT',
        title: 'Phí lấy cây đã chuyển khi đang có khiếu nại',
        body: `Ngân hàng báo ${formatVnd(disbursement.amount)}đ đã chuyển cho nhà vườn trong lúc lệnh chi bị giữ hoặc đã huỷ. Cần đối soát và xử lý tay.`,
        refEntity: 'DISBURSEMENT',
        refId: disbursement.id,
        metadata: {
          event: 'PICKUP_FEE_PAID_ON_HOLD',
          disbursementId: disbursement.id,
          orderId: disbursement.serviceOrderId,
        },
      });
    }
    if (outcome === 'PAID' && disbursement) {
      try {
        await this.disbursements.notifyPaid(disbursement.id);
      } catch (err) {
        this.logger.warn(
          `Webhook ${sepayTxnId}: đã đánh dấu lệnh chi ${disbursement.id} nhưng gửi thông báo lỗi: ${(err as Error).message}`,
        );
      }
    }
    return { success: true, payout: outcome };
  }

  /**
   * Ghi giao dịch tiền vào thành công. Retry sau crash có thể đã để lại dòng PENDING cùng
   * sepay_txn_id (UNIQUE) — nâng cấp dòng đó thay vì insert đụng khóa.
   * Dòng PENDING mà admin ĐÃ HOÀN (có refund_disbursement_id) thì tuyệt đối không nâng: tiền đó đã rời
   * tài khoản → ném TransactionAlreadyRefundedError, cả transaction huỷ, webhook trả ALREADY_REFUNDED.
   * Khoá dòng cùng kiểu với route hoàn của admin nên hai việc không chạy chồng.
   */
  private async saveSuccessTransaction(
    manager: EntityManager,
    orderId: string,
    sepayTxnId: string,
    transferAmount: bigint,
    dto: SepayWebhookDto,
    rawBody: Record<string, unknown>,
  ): Promise<PaymentTransaction> {
    const existing = await manager.findOne(PaymentTransaction, {
      where: { sepayTxnId },
      lock: { mode: 'pessimistic_write' },
    });
    if (existing) {
      if (existing.refundDisbursementId) {
        throw new TransactionAlreadyRefundedError(sepayTxnId);
      }
      existing.serviceOrderId = orderId;
      existing.amount = transferAmount.toString();
      existing.status = 'SUCCESS';
      existing.unmatchedReason = null;
      return manager.save(existing);
    }
    return manager.save(
      manager.create(PaymentTransaction, {
        serviceOrderId: orderId,
        direction: 'IN' as const,
        amount: transferAmount.toString(),
        sepayTxnId,
        transferContent: dto.content ?? null,
        status: 'SUCCESS' as const,
        rawPayload: rawBody,
      }),
    );
  }

  /**
   * Bỏ tiền thật chưa xử lý được vào "hộp": dòng transactions PENDING kèm lý do, có thể chưa gắn đơn.
   * Cùng lúc đánh dấu log đã xử lý — "không khớp" là quyết định chung cuộc (admin hoàn qua màn tiền
   * chưa khớp), SePay gửi lại cùng mã thì trả duplicated, không xét lại từ đầu.
   * Retry đụng UNIQUE sepay_txn_id → dòng đã có từ lần trước, giữ nguyên (vẫn đánh dấu log).
   */
  private async recordPendingTransaction(
    log: PaymentWebhookLog,
    sepayTxnId: string,
    dto: SepayWebhookDto,
    rawBody: Record<string, unknown>,
    serviceOrderId: string | null,
    reason: UnmatchedReason,
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const exists = await manager.findOne(PaymentTransaction, {
        where: { sepayTxnId },
      });
      if (!exists) {
        await manager.save(
          manager.create(PaymentTransaction, {
            serviceOrderId,
            direction: 'IN' as const,
            amount: dto.transferAmount,
            sepayTxnId,
            transferContent: dto.content ?? null,
            status: 'PENDING' as const,
            rawPayload: rawBody,
            unmatchedReason: reason,
          }),
        );
      }
      await manager.update(PaymentWebhookLog, log.id, { processed: true });
      // true = lần này mới ghi khoản tiền; SePay gửi lại chồng nhau thì false → không báo người chuyển lần 2.
      return !exists;
    });
  }

  /**
   * Chuyển THIẾU tiền: khoản đã vào sổ chờ Admin hoàn nhưng đơn đứng yên → báo người chuyển và Admin, không thì
   * người chuyển tưởng đã trả xong rồi đơn tự huỷ vì quá hạn. Ví dụ cần 484.000, chuyển 460.000: phải chuyển lại đủ
   * 484.000 trong MỘT lần (không cộng dồn), 460.000 được hoàn nguyên khoản.
   */
  private async notifyShortPayment(
    order: Pick<ServiceOrder, 'id' | 'orderCode' | 'customerId' | 'providerId'>,
    short: ShortPayment,
  ): Promise<void> {
    const received = `${formatVnd(short.received)}đ`;
    const due = `${formatVnd(short.due)}đ`;
    const base = {
      type: 'SYSTEM_ANNOUNCEMENT' as const,
      refEntity: 'ORDER' as const,
      refId: order.id,
      metadata: {
        event: 'PAYMENT_INSUFFICIENT',
        orderId: order.id,
        orderCode: order.orderCode,
        received: short.received.toString(),
        due: short.due.toString(),
      },
    };
    const toPayer = {
      ...base,
      title: `Đơn ${order.orderCode}: chuyển thiếu tiền`,
      body: `Hệ thống nhận được ${received} cho ${short.purpose}, cần đủ ${due} trong một lần chuyển. Khoản này chưa được tính. Vui lòng chuyển lại đủ ${due}; ${received} đã chuyển sẽ được quản trị viên hoàn lại.`,
    };
    if (short.payer === 'CUSTOMER') {
      await this.notifications?.notifyOrderCustomerSafe(order, toPayer);
    } else {
      await this.notifications?.notifyOrderProviderSafe(order, toPayer);
    }
    await this.notifications?.notifyAdminsSafe({
      ...base,
      title: `Tiền chuyển thiếu, đơn ${order.orderCode}`,
      body: `${short.payer === 'CUSTOMER' ? 'Khách' : 'Nhà vườn'} chuyển ${received} cho ${short.purpose}, cần ${due}. Khoản này đang chờ hoàn ở mục Tiền chưa khớp.`,
    });
  }

  private async notifyShortPaymentByOrderId(
    orderId: string,
    short: ShortPayment,
  ): Promise<void> {
    try {
      const order = await this.orderRepo.findOne({ where: { id: orderId } });
      if (order) {
        await this.notifyShortPayment(order, short);
      }
    } catch (err) {
      // Tiền đã ghi sổ xong: không để lỗi lúc báo làm webhook trả 500.
      this.logger.warn(
        `Không báo được chuyển thiếu tiền của đơn ${orderId}: ${String(err)}`,
      );
    }
  }

  // "Còn phải trả" = Σ (amount + customer_fee) của component PENDING — một nguồn sự thật duy nhất,
  // QR và webhook dùng chung. Phí 6% đã chốt vào component lúc ký (đơn ký trước CP2 có customer_fee = 0).
  private async sumPendingComponents(orderId: string): Promise<string> {
    const components = await this.componentRepo.find({
      where: { serviceOrderId: orderId, status: 'PENDING' },
    });
    return components
      .reduce(
        (sum, component) =>
          sum + BigInt(component.amount) + BigInt(component.customerFee),
        0n,
      )
      .toString();
  }

  // So sánh constant-time (chống timing attack dò key) — format SePay: "Apikey <key>".
  private assertWebhookKey(authorization: string | undefined) {
    const expected = `Apikey ${this.config.get<string>('SEPAY_WEBHOOK_KEY')}`;
    const received = authorization ?? '';
    const expectedBuf = Buffer.from(expected);
    const receivedBuf = Buffer.from(received);
    if (
      expectedBuf.length !== receivedBuf.length ||
      !timingSafeEqual(expectedBuf, receivedBuf)
    ) {
      throw new UnauthorizedException('WEBHOOK_UNAUTHORIZED');
    }
  }
}
