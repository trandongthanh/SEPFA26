import type { ProviderProfile } from './entities/provider-profile.entity';

/**
 * Vườn được làm tiếp các đơn ĐÃ NHẬN không (nhận cây, báo cáo, add-on, trả cây, nộp tiền bảo đảm, huỷ đơn)?
 *  - APPROVED → được.
 *  - PENDING vì vườn tự sửa giấy phép / ngày sinh / quê quán giữa đơn (tài khoản vẫn ACTIVE) → vẫn được; không thì vườn
 *    bị tính bỏ báo cáo, mất tiền oan chỉ vì sửa hồ sơ (chốt 29/12/2026).
 *  - REJECTED, hoặc bị từ chối rồi nộp lại thành PENDING → không. Admin từ chối thì `verifyProvider` đưa tài khoản về
 *    PENDING, còn nộp lại hồ sơ không đổi trạng thái tài khoản → vườn giấy phép giả bấm lưu lại hồ sơ vẫn bị khoá.
 * PENDING + ACTIVE không chứng minh vườn từng được duyệt (đăng ký kèm eKYC cũng ACTIVE ngay), nhưng vườn chưa từng duyệt
 * thì không có đơn đã nhận nào để làm.
 * Nhận đơn mới và tạo gói KHÔNG dùng hàm này: vẫn phải APPROVED. Nơi gọi phải nạp quan hệ `account`.
 */
export function canServeAcceptedOrders(
  provider: Pick<ProviderProfile, 'verificationStatus'> & {
    account?: { status: string } | null;
  },
): boolean {
  return (
    provider.verificationStatus === 'APPROVED' ||
    (provider.verificationStatus === 'PENDING' &&
      provider.account?.status === 'ACTIVE')
  );
}
