import { ConflictException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import {
  AddonExpiredReason,
  assertAddonTransition,
  overdueReason,
  respondDueAt,
} from './addon-rules';
import { AddonProposal } from './entities/addon-proposal.entity';
import type { OrderStatus } from './order-status';

/**
 * Đóng đề xuất add-on — chỉ nhận `manager` (không DI) để chạy trong transaction của nơi gọi,
 * giống settle-order.ts. Dùng chung cho route add-on, webhook tiền vào, lúc vườn chốt biên bản nhận cây,
 * lúc đơn bị huỷ trước kỳ chăm, lúc đơn sang IN_CARE và lúc vườn bắt đầu trả cây.
 * Các hàm khoá dòng đề xuất đều gọi SAU khi nơi gọi đã khoá dòng đơn (thứ tự khoá: đơn → đề xuất).
 */

/**
 * Ghi EXPIRED cho một đề xuất đang PENDING / ACCEPTED, CHỈ khi dòng trong DB vẫn đúng trạng thái lúc đọc.
 * Route xem danh sách và lấy QR đọc đề xuất mà không khoá dòng: đúng mốc hạn, webhook (hoặc khách bấm đồng ý)
 * có thể vừa ghi PAID / ACCEPTED sau lúc đọc. Câu UPDATE phải chờ khoá, xong Postgres xét lại WHERE trên dòng mới
 * nên không ghi đè; 0 dòng bị đổi → trả đề xuất đọc lại từ DB.
 * Nơi gọi không khoá dòng mà còn dùng tiếp đề xuất thì phải dùng giá trị trả về.
 */
export async function expireAddon(
  manager: EntityManager,
  proposal: AddonProposal,
  reason: AddonExpiredReason,
  now: Date,
): Promise<AddonProposal> {
  assertAddonTransition(proposal.status, 'EXPIRED');
  const expired = {
    status: 'EXPIRED' as const,
    expiredReason: reason,
    expiredAt: now,
  };
  const result = await manager.update(
    AddonProposal,
    { id: proposal.id, status: proposal.status },
    expired,
  );
  if (!result.affected) {
    return manager.findOneByOrFail(AddonProposal, { id: proposal.id });
  }
  return Object.assign(proposal, expired);
}

/**
 * Kiểm hạn lúc chạm: chưa có tác vụ hẹn giờ, nên mỗi lần có ai đọc / ghi đề xuất của đơn thì
 * chuyển các đề xuất đã quá hạn (48 giờ chưa trả lời, 24 giờ chưa trả tiền) sang EXPIRED.
 * `orderStatus`: đơn chưa IN_CARE thì đề xuất PENDING không hết hạn (xem overdueReason).
 * Sau này tác vụ quét hạn chỉ việc gọi lại hàm này cho từng đơn.
 */
export async function expireOverdueAddons(
  manager: EntityManager,
  orderId: string,
  now: Date,
  orderStatus: OrderStatus,
): Promise<void> {
  const waiting = await manager.find(AddonProposal, {
    where: { serviceOrderId: orderId, status: In(['PENDING', 'ACCEPTED']) },
  });
  for (const proposal of waiting) {
    const reason = overdueReason(proposal, now, orderStatus);
    if (reason) {
      await expireAddon(manager, proposal, reason, now);
    }
  }
}

/**
 * Vườn bắt đầu trả cây — gọi BÊN TRONG transaction đã khoá dòng đơn.
 * - Còn add-on khách đã trả tiền mà vườn chưa báo xong → 409 ADDON_OPEN (phải làm xong rồi mới trả cây,
 *   vì tiền add-on chia cùng đơn và phí chỉ tính trên việc đã làm).
 * - Khách đã đồng ý, còn trong hạn trả tiền 24 giờ → 409 ADDON_AWAITING_PAYMENT (chờ khách trả hoặc quá hạn).
 * - Đề xuất còn chờ trả lời (hoặc đã quá hạn trả tiền) → đóng thành EXPIRED (ORDER_RETURNING / lý do quá hạn):
 *   cây sắp về nhà khách, không còn làm thêm được nữa.
 */
export async function closeAddonsForReturn(
  manager: EntityManager,
  orderId: string,
  now: Date,
): Promise<void> {
  const open = await manager.find(AddonProposal, {
    where: {
      serviceOrderId: orderId,
      status: In(['PENDING', 'ACCEPTED', 'PAID']),
    },
    // Khoá theo id cố định → nhiều giao dịch khoá cùng lô đề xuất không deadlock.
    order: { id: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
  if (open.some((proposal) => proposal.status === 'PAID')) {
    throw new ConflictException('ADDON_OPEN');
  }
  // Khách đã đồng ý và còn trong 24 giờ trả tiền → chờ (chốt 23/11): đóng lúc này thì khách vừa quét QR
  // xong tiền đã rơi vào hộp chờ admin hoàn tay. Quá hạn thì overdueReason ra NOT_PAID, đóng như thường.
  if (
    open.some(
      (proposal) =>
        proposal.status === 'ACCEPTED' && !overdueReason(proposal, now),
    )
  ) {
    throw new ConflictException('ADDON_AWAITING_PAYMENT');
  }
  for (const proposal of open) {
    await expireAddon(
      manager,
      proposal,
      overdueReason(proposal, now) ?? 'ORDER_RETURNING',
      now,
    );
  }
}

/**
 * Đơn bị huỷ TRƯỚC kỳ chăm (mọi đường: khách / vườn huỷ, bộ quét, khách không giao cây, vườn không nộp
 * tiền bảo đảm) — gọi BÊN TRONG transaction đã khoá dòng đơn, cùng lúc đơn sang CANCELLED.
 * Mọi đề xuất còn chờ trả lời → EXPIRED / ORDER_CANCELLED. Trước IN_CARE khách không đồng ý / trả tiền được,
 * nên không có tiền add-on nào phải hoàn; gặp ACCEPTED / PAID là dữ liệu sai → 409 ADDON_OPEN để cả
 * giao dịch huỷ đơn rollback (không đóng âm thầm một khoản có thể đã có tiền).
 */
export async function closeAddonsForCancel(
  manager: EntityManager,
  orderId: string,
  now: Date,
): Promise<void> {
  const open = await manager.find(AddonProposal, {
    where: {
      serviceOrderId: orderId,
      status: In(['PENDING', 'ACCEPTED', 'PAID']),
    },
    // Khoá theo id cố định → nhiều giao dịch khoá cùng lô đề xuất không deadlock.
    order: { id: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
  if (open.some((proposal) => proposal.status !== 'PENDING')) {
    throw new ConflictException('ADDON_OPEN');
  }
  for (const proposal of open) {
    await expireAddon(manager, proposal, 'ORDER_CANCELLED', now);
  }
}

/**
 * Vườn chốt biên bản nhận cây — gọi BÊN TRONG transaction đã khoá dòng đơn.
 * Đề xuất còn chờ trả lời gắn với cây có quyết định cuối REJECT → EXPIRED / PLANT_REJECTED (cây ở lại nhà
 * khách, không làm thêm được). Đề xuất cho cả đơn / cho cây được nhận giữ nguyên PENDING.
 * Cùng luật với closeAddonsForCancel: ACCEPTED / PAID không thể có trước IN_CARE → 409 ADDON_OPEN.
 */
export async function closeAddonsForRejectedPlants(
  manager: EntityManager,
  orderId: string,
  plantIds: string[],
  now: Date,
): Promise<void> {
  if (plantIds.length === 0) {
    return;
  }
  const open = await manager.find(AddonProposal, {
    where: {
      serviceOrderId: orderId,
      plantId: In(plantIds),
      status: In(['PENDING', 'ACCEPTED', 'PAID']),
    },
    // Khoá theo id cố định → nhiều giao dịch khoá cùng lô đề xuất không deadlock.
    order: { id: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
  if (open.some((proposal) => proposal.status !== 'PENDING')) {
    throw new ConflictException('ADDON_OPEN');
  }
  for (const proposal of open) {
    await expireAddon(manager, proposal, 'PLANT_REJECTED', now);
  }
}

/**
 * Đơn vừa sang IN_CARE (tiền bảo đảm về) — gọi BÊN TRONG transaction đã khoá dòng đơn.
 * Đề xuất tạo lúc khám cây còn PENDING: hạn trả lời đặt lại = lúc vào IN_CARE + 48 giờ (trước đó khách
 * chưa trả lời được nên đồng hồ chưa chạy). Trả số đề xuất PENDING để báo khách.
 * Ví dụ: vườn đề xuất 08:00 ngày 1, đơn vào IN_CARE 10:00 ngày 4 → hạn trả lời 10:00 ngày 6.
 */
export async function restartAddonRespondWindow(
  manager: EntityManager,
  orderId: string,
  now: Date,
): Promise<number> {
  const pending = await manager.find(AddonProposal, {
    where: { serviceOrderId: orderId, status: 'PENDING' },
    // Khoá theo id cố định → nhiều giao dịch khoá cùng lô đề xuất không deadlock.
    order: { id: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
  if (pending.length === 0) {
    return 0;
  }
  await manager.update(
    AddonProposal,
    { id: In(pending.map((proposal) => proposal.id)) },
    { respondDueAt: respondDueAt(now) },
  );
  return pending.length;
}
