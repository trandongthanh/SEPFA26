import React from 'react';
import { Tag } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  InteractionOutlined,
} from '@ant-design/icons';
import type { DisputeOutcome, DisputeStatus, DisputeVerdict } from '@/lib/admin.api';
import { getApiErrorCode } from '@/lib/api';

export const formatVnd = (value: string | number | null | undefined) =>
  `${Number(value || 0).toLocaleString('vi-VN')} VNĐ`;

// tsconfig target ES2017 không cho viết literal `0n` → dùng BigInt(…) (trình duyệt vẫn chạy bigint thật).
const B0 = BigInt(0);
const B2 = BigInt(2);
const B6 = BigInt(6);
const B100 = BigInt(100);
const B200 = BigInt(200);
const toBig = (value: string | number | null | undefined): bigint => {
  try {
    return BigInt(String(value ?? '0').split('.')[0] || '0');
  } catch {
    return B0;
  }
};

export interface VerdictPreview {
  faultyCount: number;
  // Tiền công hoàn cho mỗi cây lỗi: đơn chăm đủ gói = công chốt ÷ số cây đang chăm, đơn lấy sớm = phần công đã dùng của 1 cây.
  refundPerPlant: string;
  // true khi mọi cây đang chăm đều lỗi → R = trọn tiền công (đơn lấy sớm: trọn phần đã dùng), không mất phần lẻ.
  refundIsFullUsed: boolean;
  refund: string;
  refundFee: string;
  compensation: string;
  customerReceives: string;
}

// Dữ liệu đơn khách lấy cây về sớm cần cho việc xem trước (từ order.earlyReturn).
export interface VerdictPreviewEarlyReturn {
  usedAmount: string;
  refundPerPlant: string;
}

/**
 * Xem trước số tiền khi admin phân xử — chép đúng BE dispute-rules.ts + early-return.ts (orderLaborTerms):
 * computeVerdictAmounts (R = Σ công đã dùng của từng cây vườn có lỗi, C = Σ mức đền cây VALUE_LOST)
 * và customerReceives (R + HALF_UP(6% × R) + C). Tính bằng bigint như BE để khớp từng đồng.
 *   Đơn chăm đủ gói          → công mỗi cây = floor(công chốt ÷ số cây đang chăm) (BR-173, không phải giá gói).
 *   Đơn khách lấy cây về sớm → công mỗi cây = refundPerPlant (phần công ĐÃ DÙNG của cây đó).
 *   Mọi cây đang chăm đều lỗi → R = trọn công chốt (đơn lấy sớm: trọn usedAmount), không để phần lẻ ở lại vườn.
 *   Dòng 6% ở đơn lấy sớm BE làm tròn trên (phần chưa dùng + R) nên có thể lệch 1 đồng.
 * Chưa trừ phần BE cắt tiền đền theo số dư tiền bảo đảm (FE không biết số dư) — giao diện ghi chú điều đó.
 */
export function computeVerdictPreview(
  finalTotal: string | number | null | undefined,
  caredPlantCount: number,
  plants: { verdict: DisputeVerdict | undefined; compensationCap: string | null }[],
  earlyReturn?: VerdictPreviewEarlyReturn | null,
): VerdictPreview {
  const cared = caredPlantCount > 0 ? caredPlantCount : 1;
  const laborTotal = earlyReturn ? toBig(earlyReturn.usedAmount) : toBig(finalTotal);
  const perPlant = earlyReturn ? toBig(earlyReturn.refundPerPlant) : toBig(finalTotal) / BigInt(cared);
  let compensation = B0;
  let faultyCount = 0;
  for (const plant of plants) {
    if (!plant.verdict || plant.verdict === 'NOT_AT_FAULT') continue;
    faultyCount += 1;
    if (plant.verdict === 'VALUE_LOST') compensation += toBig(plant.compensationCap);
  }
  let refund = BigInt(faultyCount) * perPlant;
  const refundIsFullUsed = faultyCount > 0 && faultyCount >= cared;
  if (refundIsFullUsed) refund = laborTotal;
  const refundFee = (refund * B6 * B2 + B100) / B200; // HALF_UP, giống halfUpPercent của BE
  return {
    faultyCount,
    refundPerPlant: perPlant.toString(),
    refundIsFullUsed,
    refund: refund.toString(),
    refundFee: refundFee.toString(),
    compensation: compensation.toString(),
    customerReceives: (refund + refundFee + compensation).toString(),
  };
}

export const OUTCOME_LABELS: Record<DisputeOutcome, string> = {
  AGREED: 'Hai bên thỏa thuận',
  WITHDRAWN: 'Khách rút khiếu nại',
  ADJUDICATED: 'Admin phân xử',
};

export const VERDICT_OPTIONS: { value: DisputeVerdict; label: string; hint: string }[] = [
  {
    value: 'NOT_AT_FAULT',
    label: 'Vườn không có lỗi',
    hint: 'Không hoàn, không đền; tiền bảo đảm khai giá của cây (nếu có) chuyển cho vườn',
  },
  {
    value: 'SERVICE_FAULT',
    label: 'Vườn có lỗi – hoàn tiền công',
    hint: 'Hoàn tiền công chăm sóc của cây này',
  },
  {
    value: 'VALUE_LOST',
    label: 'Vườn có lỗi, cây mất giá trị',
    hint: 'Hoàn tiền công + đền trọn mức đền của cây',
  },
];

export const VERDICT_LABELS: Record<DisputeVerdict, string> = {
  NOT_AT_FAULT: 'Vườn không có lỗi',
  SERVICE_FAULT: 'Vườn có lỗi – hoàn tiền công',
  VALUE_LOST: 'Vườn có lỗi, cây mất giá trị',
};

// Mã lỗi BE (disputes.service / admin-disputes.controller) → câu dễ hiểu cho admin.
export const DISPUTE_ERROR_MESSAGES: Record<string, string> = {
  DISPUTE_NOT_FOUND: 'Không tìm thấy tranh chấp này.',
  DISPUTE_NOT_IN_REVIEW:
    'Tranh chấp không còn ở bước chờ admin phân xử (có thể hai bên vừa thỏa thuận xong). Hãy tải lại trang.',
  DISPUTE_VERDICT_INCOMPLETE:
    'Phải kết luận đủ mọi cây bị khiếu nại, không thiếu và không trùng.',
  ESCROW_BALANCE_INSUFFICIENT:
    'Số dư ký quỹ của đơn không đủ để chia tiền. Hãy báo đội kỹ thuật kiểm tra.',
};

export const toDisputeError = (err: any, fallback: string) => {
  const code = getApiErrorCode(err);
  // Mã chưa có trong bảng trên → dùng câu tiếng Việt interceptor đã dịch sẵn.
  return (code && DISPUTE_ERROR_MESSAGES[code]) || err?.response?.data?.message || fallback;
};

export function DisputeStatusTag({
  status,
  outcome,
  isOverdue,
}: {
  status: DisputeStatus;
  outcome: DisputeOutcome | null;
  isOverdue: boolean;
}) {
  if (status === 'ADMIN_REVIEW') {
    return isOverdue ? (
      <Tag color="error" icon={<ExclamationCircleOutlined />} className="!rounded-lg">
        Quá hạn xử lý
      </Tag>
    ) : (
      <Tag color="warning" icon={<ClockCircleOutlined />} className="!rounded-lg">
        Chờ phân xử
      </Tag>
    );
  }
  if (status === 'NEGOTIATING') {
    return (
      <Tag color="processing" icon={<InteractionOutlined />} className="!rounded-lg">
        Đang thương lượng
      </Tag>
    );
  }
  return (
    <Tag color="success" icon={<CheckCircleOutlined />} className="!rounded-lg">
      {outcome ? OUTCOME_LABELS[outcome] : 'Đã giải quyết'}
    </Tag>
  );
}
