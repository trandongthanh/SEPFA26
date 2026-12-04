import type { EntityManager } from 'typeorm';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { escrowBalance } from '../payments/escrow-balance';
import {
  createCustomerDisbursement,
  writeLedgerEntries,
} from '../payments/settle-order';
import { assertAddonTransition } from './addon-rules';
import { AddonProposal } from './entities/addon-proposal.entity';
import type { ServiceOrder } from './entities/service-order.entity';

export interface RefundPaidAddonOptions {
  // Ai bấm hoàn: vườn (trả lại add-on), khách (huỷ add-on khi lấy cây về sớm), Admin (bỏ cây);
  // null = hệ thống tự hoàn (add-on KEEP chưa xong lúc vườn bắt đầu trả cây).
  byAccountId: string | null;
  // Lý do ghi vào addon_proposals.refund_reason (khách đọc được).
  reason: string;
  // Ghi chú dòng sổ REFUND; bỏ trống = câu "vườn trả lại add-on" như route refund cũ.
  ledgerNote?: string;
}

/**
 * Hoàn một add-on khách đã trả tiền (PAID → REFUNDED) — dùng chung cho route vườn trả lại add-on, khách lấy cây
 * về sớm (CANCEL / KEEP chưa xong) và Admin chốt bỏ cây. Gọi TRONG transaction, sau khi đã khoá ĐƠN rồi khoá
 * ĐỀ XUẤT (cùng thứ tự webhook tiền add-on); hàm không tự khoá, không kiểm trạng thái đơn.
 * Việc làm: dòng hoá đơn ADD_ON → REFUNDED, sổ đơn REFUND −(giá + 6%), lệnh chi REFUND cho khách chi ngay
 * (eligibleAt = now), đề xuất → REFUNDED kèm người hoàn + lý do. Nền tảng không giữ đồng phí nào; chia tiền
 * cuối đơn chỉ đọc dòng PAID nên tự bỏ add-on này.
 * Đơn mẫu: add-on 100.000 khách đã chuyển 106.000 → hoàn 106.000, sổ đơn 590.000 → 484.000.
 * Đề xuất không ở PAID → 409 (assertAddonTransition).
 */
export async function refundPaidAddon(
  manager: EntityManager,
  order: ServiceOrder,
  proposal: AddonProposal,
  now: Date,
  opts: RefundPaidAddonOptions,
): Promise<AddonProposal> {
  assertAddonTransition(proposal.status, 'REFUNDED');

  const amount = BigInt(proposal.price) + BigInt(proposal.customerFee);
  await manager.update(
    PaymentComponent,
    { addonId: proposal.id, componentType: 'ADD_ON', status: 'PAID' },
    { status: 'REFUNDED' },
  );
  const balance = await escrowBalance(manager, order.id, 'ORDER');
  await writeLedgerEntries(manager, order.id, 'ORDER', balance, [
    {
      type: 'REFUND',
      amount,
      note:
        opts.ledgerNote ??
        `Vườn trả lại add-on ${proposal.addonCode} của đơn ${order.orderCode}: giá + phí 6%`,
    },
  ]);
  await createCustomerDisbursement(manager, order, 'REFUND', amount, now);

  proposal.status = 'REFUNDED';
  proposal.refundedAt = now;
  proposal.refundedByAccountId = opts.byAccountId;
  proposal.refundReason = opts.reason;
  return manager.save(proposal);
}
