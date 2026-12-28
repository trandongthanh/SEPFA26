import axios from 'axios';
import type { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from './auth.store';
import { emitOrderChanged, orderIdFromUrl } from './order-events';

// ===== Kiểu dữ liệu khớp với BE DTO =====

export interface LoginPayload {
  email: string;
  password: string;
}

export interface RegisterPayload {
  email: string;
  password: string;
  fullName: string;
  phone: string;
  role?: 'CUSTOMER' | 'PROVIDER';
  providerType?: 'NURSERY' | 'EXPERT';
  gpsLat?: number;
  gpsLng?: number;
  otp?: string;
  verificationToken?: string;
}

export interface SendRegisterOtpPayload {
  email: string;
  fullName: string;
}

export interface SendRegisterOtpResponse {
  success: boolean;
  expiresInSeconds: number;
  cooldownSeconds: number;
}

export interface VerifyRegisterOtpPayload {
  email: string;
  otp: string;
}

export interface VerifyRegisterOtpResponse {
  success: boolean;
  verificationToken: string;
}

export interface AccountSummary {
  id: string;
  fullName: string;
  role: string;
}

export interface AuthTokensResponse {
  accessToken: string;
  refreshToken: string;
  account?: AccountSummary;
}

export interface RegisterResponse {
  accountId: string;
  email: string;
  role: string;
  status: string;
}

export interface GoogleLoginPayload {
  idToken: string;
  role?: 'CUSTOMER' | 'PROVIDER';
}

export interface GoogleAuthResponse extends AuthTokensResponse {
  isNewAccount?: boolean;
}

// ===== Axios instance duy nhất =====

export const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_BASE_URL ?? 'https://lancare-hub-api.onrender.com',
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

// ===== Mutex: tránh nhiều request cùng lúc đều gọi /auth/refresh =====

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (token: string) => void;
  reject: (err: unknown) => void;
}> = [];

function processQueue(error: unknown, token: string | null = null) {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) reject(error);
    else resolve(token!);
  });
  failedQueue = [];
}

// ===== Request interceptor: tự động gắn Bearer token (chủ động refresh nếu reload trang) =====

api.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  let { accessToken } = useAuthStore.getState();
  const { refreshToken, setTokens, clearAuth } = useAuthStore.getState();

  // Khi reload trang (F5): accessToken trong RAM bị mất nhưng refreshToken vẫn còn trong localStorage.
  // Chủ động gọi refresh trước khi gửi request để tránh bị lỗi 401 trên console trình duyệt.
  if (!accessToken && refreshToken && !config.url?.includes('/auth/')) {
    if (!isRefreshing) {
      isRefreshing = true;
      try {
        const baseURL = config.baseURL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? 'https://lancare-hub-api.onrender.com';
        const res = await axios.post<AuthTokensResponse>(`${baseURL}/api/v1/auth/refresh`, { refreshToken });
        accessToken = res.data.accessToken;
        setTokens({ accessToken: res.data.accessToken, refreshToken: res.data.refreshToken });
        processQueue(null, accessToken);
      } catch (err) {
        processQueue(err, null);
        clearAuth();
      } finally {
        isRefreshing = false;
      }
    } else {
      accessToken = await new Promise<string>((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      });
    }
  }

  if (accessToken && config.headers) {
    config.headers['Authorization'] = `Bearer ${accessToken}`;
  }
  return config;
});

// ===== Response interceptor: silent-refresh khi nhận 401 & chuẩn hóa thông báo lỗi người dùng =====

type RetryableConfig = InternalAxiosRequestConfig & { _retry?: boolean };

const FE_ERROR_CODE_MAP: Record<string, string> = {
  Unauthorized: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  UNAUTHORIZED: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  INVALID_REFRESH_TOKEN: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  REFRESH_TOKEN_REUSED: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  Forbidden: 'Bạn không có quyền thực hiện thao tác này.',
  FORBIDDEN: 'Bạn không có quyền thực hiện thao tác này.',
  INVALID_CREDENTIALS: 'Email hoặc mật khẩu không chính xác.',
  ACCOUNT_SUSPENDED: 'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.',
  ACCOUNT_INACTIVE: 'Tài khoản của bạn đang chờ phê duyệt.',
  ACCOUNT_NOT_FOUND: 'Không tìm thấy thông tin tài khoản.',
  CURRENT_PASSWORD_INCORRECT: 'Mật khẩu hiện tại không chính xác.',
  EMAIL_EXISTS: 'Email này đã được sử dụng bởi tài khoản khác.',
  PHONE_EXISTS: 'Số điện thoại này đã được sử dụng bởi tài khoản khác.',
  IDENTITY_LOCKED_AFTER_APPROVAL: 'Thông tin định danh đã được phê duyệt nên không thể chỉnh sửa.',
  CUSTOMER_IDENTITY_DOCUMENTS_REQUIRED: 'Hồ sơ khách hàng chưa đủ thông tin: họ tên, số điện thoại, địa chỉ thường trú, ngày sinh, quê quán.',
  PROVIDER_PROFILE_NOT_SUBMITTED: 'Hồ sơ nhà vườn chưa đủ điều kiện phê duyệt (cần đủ: họ tên, số điện thoại, địa chỉ thường trú, ngày sinh, quê quán).',
  PROVIDER_PROFILE_FIELDS_REQUIRED: 'Vui lòng nhập đầy đủ Loại hình đối tác và Tên nhà vườn hiển thị.',
  PROVIDER_IDENTITY_INCOMPLETE: 'Vui lòng cập nhật đầy đủ số điện thoại, địa chỉ thường trú, ngày sinh và quê quán tại mục Hồ sơ nhà vườn trước khi chấp nhận đơn và tạo hợp đồng!',
  PROVIDER_BANK_INFO_REQUIRED: 'Nhà vườn chưa khai đủ tài khoản ngân hàng (ngân hàng, số tài khoản, chủ tài khoản) nên chưa thể duyệt hoặc nhận đơn.',
  REFUND_BANK_ACCOUNT_REQUIRED: 'Vui lòng khai đủ tài khoản ngân hàng nhận tiền hoàn (ngân hàng, số tài khoản, chủ tài khoản).',
  BANK_INFO_INCOMPLETE: 'Vui lòng nhập đủ cả ba thông tin: tên ngân hàng, số tài khoản và tên chủ tài khoản.',
  BANK_INFO_CANNOT_BE_CLEARED: 'Không thể xoá tài khoản ngân hàng, chỉ có thể đổi sang tài khoản khác.',
  DISBURSEMENT_BANK_INFO_MISSING: 'Khách chưa khai tài khoản ngân hàng nên chưa thể xác nhận đã chuyển. Đợi khách bổ sung trên app rồi thử lại.',
  PROVIDER_BANK_INFO_MISSING: 'Nhà vườn chưa khai tài khoản ngân hàng nên chưa thể xác nhận đã chuyển. Nhắc nhà vườn bổ sung ở trang Hồ sơ rồi thử lại.',
  PROFILE_NOT_FOUND: 'Vui lòng hoàn thiện và lưu Hồ sơ nhà vườn trước khi thực hiện thao tác này.',
  PROFILE_NOT_APPROVED: 'Chỉ nhà vườn đã được Admin phê duyệt hồ sơ mới có thể thực hiện thao tác này.',
  GPS_PAIR_REQUIRED: 'Vui lòng nhập đầy đủ cả vĩ độ và kinh độ.',
  // Vườn huỷ ở chặng nhận cây (POST /orders/:id/handover/cancel)
  CUSTOMER_ABSENT_TOO_EARLY: 'Chưa tới giờ được báo khách vắng nhà (giờ hẹn + 30 phút). Vui lòng chờ thêm rồi thử lại.',
  ABSENCE_PHOTO_REQUIRED: 'Vui lòng chụp ít nhất 1 ảnh tại chỗ để báo khách vắng nhà.',
  REASON_CODE_REQUIRED: 'Vui lòng chọn lý do huỷ.',
  SECURITY_DEPOSIT_NOT_PENDING: 'Tiền bảo đảm vừa được nộp hoặc đơn đã được huỷ. Vui lòng kiểm tra trạng thái mới nhất.',
  ESCROW_BALANCE_INSUFFICIENT: 'Sổ tiền của đơn đang lệch nên chưa chia tiền được. Vui lòng liên hệ Ban quản trị LanCare.',
  UNASSESSED_PLANTS:'Vui lòng thẩm định đầy đủ tất cả các chậu cây trước khi hoàn tất bàn giao.',
  ALL_PLANTS_REJECTED: 'Không thể hoàn tất bàn giao khi tất cả chậu cây đều bị từ chối.',
  FINAL_TOTAL_REQUIRED: 'Vui lòng nhập tổng chi phí điều chỉnh cuối cùng.',
  FINAL_TOTAL_EXCEEDS_CAP: 'Chi phí điều chỉnh vượt quá mức trần cho phép.',
  ORDER_NOT_FOUND: 'Không tìm thấy thông tin đơn hàng.',
  SERVICE_ORDER_NOT_FOUND: 'Không tìm thấy thông tin đơn hàng.',
  ORDER_NOT_IN_CARE: 'Chỉ có thể gửi báo cáo cho đơn hàng đang trong giai đoạn chăm sóc.',
  CARE_NOT_DUE: 'Gói chăm sóc chưa đến hạn trả cây.',
  // Báo cáo kỳ theo cửa sổ (PR #108)
  FINAL_REPORT_REQUIRED: 'Cần nộp báo cáo kỳ cuối trước khi trả cây.',
  REPORT_WINDOW_NOT_OPEN: 'Hôm nay không nằm trong cửa sổ nộp báo cáo của kỳ nào.',
  PERIOD_ALREADY_SUBMITTED: 'Kỳ này đã nộp báo cáo rồi.',
  REPORT_METRIC_REQUIRED: 'Mỗi cây phải có đủ các chỉ số gói đã cam kết đo.',
  // Add-on chặn bắt đầu trả cây / vườn trả lại add-on
  ADDON_OPEN: 'Còn dịch vụ thêm khách đã thanh toán. Hãy báo hoàn tất hoặc trả lại tiền dịch vụ đó trước khi trả cây.',
  ADDON_AWAITING_PAYMENT: 'Còn dịch vụ thêm khách đã đồng ý và đang trong 24 giờ thanh toán. Chờ khách thanh toán hoặc hết hạn rồi mới trả cây.',
  ADDON_INVALID_STATE: 'Dịch vụ thêm này không còn ở trạng thái thực hiện được thao tác này. Vui lòng tải lại trang.',
  ADDON_BLOCKED_RETURNING: 'Khách đã lấy cây về sớm hoặc chấm dứt đơn, hoặc vườn đã báo khách vắng, không đề xuất thêm dịch vụ được nữa.',
  // Trả cây: khách vắng / chờ khách chọn giờ / chờ Admin (handover.service — return/start, return/cancel)
  AWAITING_REDELIVERY_TIME: 'Khách vắng 1 lần và chưa chọn giờ giao lại. Chờ khách chọn giờ rồi mới bắt đầu trả cây.',
  AWAITING_ADMIN_REVIEW: 'Đơn đang chờ Admin xét "khách bỏ cây", chưa bắt đầu trả cây được.',
  HANDOVER_TOO_EARLY: 'Chưa tới giờ: chỉ bắt đầu nhận cây được từ 3 giờ trước giờ hẹn.',
  PICKUP_GPS_TOO_FAR: 'Chưa có ảnh nào chụp gần nhà khách (trong 500 m). Bật định vị và chụp thêm ảnh tại chỗ.',
  REJECT_EVIDENCE_REQUIRED: 'Có cây từ chối với lý do không phải do cây. Chọn "Vườn không nhận được cây" hoặc sửa lý do.',
  PLANTS_NOT_ALL_REJECTED: 'Cần chấm Từ chối hết cây trước khi chọn "Từ chối hết cây vì cây".',
  REJECT_REASON_NOT_POOR: '"Cây yếu" cần ít nhất 1 bộ phận chấm Xấu.',
  REJECT_REASON_NOT_ALLOWED: 'Lý do từ chối chỉ dùng khi chọn Từ chối.',
  DISBURSEMENT_ON_HOLD: 'Lệnh chi đang giữ vì khách khiếu nại phí lấy cây. Phán khiếu nại xong mới chuyển được.',
  DISBURSEMENT_CANCELLED: 'Lệnh chi đã huỷ vì khách thắng khiếu nại, tiền đã chuyển sang lệnh hoàn khách.',
  COMPLAINT_NOT_ALLOWED: 'Đơn này không khiếu nại phí lấy cây được.',
  COMPLAINT_ALREADY_EXISTS: 'Đơn này đã có khiếu nại phí lấy cây.',
  COMPLAINT_WINDOW_CLOSED: 'Đã quá 3 ngày, không khiếu nại được nữa.',
  PICKUP_FEE_ALREADY_PAID: 'Phí lấy cây đã chuyển cho vườn, không khiếu nại được nữa.',
  COMPLAINT_ALREADY_RESOLVED: 'Khiếu nại này đã được phán.',
  ABSENCE_GPS_TOO_FAR: 'Không ảnh nào chụp gần nhà khách (trong 500 m). Hãy bật định vị và chụp lại tại địa chỉ khách.',
  CUSTOMER_ABSENT_OUTSIDE_WINDOW: 'Chưa tới giờ giao lại khách đã chọn nên chưa báo vắng lần 2 được.',
  ABSENCE_LIMIT_REACHED: 'Khách đã vắng đủ 2 lần, đơn đang chờ Admin xét.',
  NOT_ABANDONED: 'Đơn này không phải đơn khách bỏ cây.',
  ALREADY_COLLECTED: 'Đã ghi nhận khách lấy cây trước đó.',
  ADDON_NOT_FOUND: 'Không tìm thấy dịch vụ thêm này. Vui lòng tải lại trang.',
  // Admin hoàn tiền chưa khớp (POST /admin/unmatched-transactions/:id/refund)
  REFUND_BANK_INFO_REQUIRED: 'Chưa có tài khoản nhận tiền. Hãy nhập ngân hàng, số tài khoản và chủ tài khoản.',
  RESOLUTION_NOTE_REQUIRED: 'Cần ghi chú bằng chứng khi hoàn khoản không gắn đơn hoặc khi đổi tài khoản nhận.',
  TRANSACTION_ALREADY_RESOLVED: 'Khoản tiền này đã được hoàn trước đó.',
  TRANSACTION_NOT_REFUNDABLE: 'Khoản tiền này đã được ghi vào đơn nên không hoàn ở đây.',
  UNMATCHED_TRANSACTION_NOT_FOUND: 'Không tìm thấy khoản tiền chưa khớp này.',
  PLANT_NOT_IN_CARE: 'Chậu cây này không thuộc danh sách đang chăm sóc.',
  // Thẩm định nhận cây: phiếu chấm Lá / Thân / Rễ + cờ rủi ro (BE c123795 — handover/plants/:id/assess)
  ASSESSMENT_CONDITIONS_REQUIRED: 'Vui lòng chấm đủ Lá, Thân và Rễ.',
  PART_PHOTO_REQUIRED: 'Bộ phận chấm Xấu cần ảnh cận đúng bộ phận đó.',
  RISK_PARTS_REQUIRED: 'Nhận rủi ro cao cần chọn bộ phận rủi ro.',
  RISK_PARTS_TOO_MANY: 'Chỉ ghi tối đa 2 bộ phận rủi ro. Cả 3 bộ phận đều xấu thì nên Từ chối.',
  RISK_PART_NOT_POOR: 'Bộ phận rủi ro phải là bộ phận đã chấm Xấu.',
  RISK_PARTS_NOT_ALLOWED: 'Chỉ ghi bộ phận rủi ro khi chọn Nhận, rủi ro cao.',
  HIGH_RISK_FLAG_MISMATCH: 'Quyết định và cờ rủi ro không khớp. Vui lòng chọn lại quyết định.',
  REPORT_PLANTS_MISMATCH: 'Danh sách cây trong báo cáo không khớp với các cây đang chăm sóc của đơn hàng.',
  PLANT_PHOTO_REQUIRED: 'Mỗi cây cần ảnh toàn cảnh; bộ phận đánh giá Kém hoặc có sâu bệnh cần thêm ảnh cận tương ứng.',
  CARE_ACTIVITY_INVALID: 'Vui lòng nhập đầy đủ lượng nước khi đã tưới hoặc loại phân khi đã bón.',
  REPORT_PERIOD_NOT_STARTED: 'Kỳ báo cáo kế tiếp chưa bắt đầu nên chưa thể nộp.',
  ALL_PERIODS_SUBMITTED: 'Đơn hàng này đã hoàn tất nộp đủ tất cả các kỳ báo cáo.',
  CARE_REPORT_DUPLICATE: 'Báo cáo cho kỳ này đã được nộp trước đó.',
  CARE_REPORT_NOT_FOUND: 'Không tìm thấy báo cáo chăm sóc.',
  PROVIDER_NOT_ALLOWED: 'Chỉ nhà vườn đã được phê duyệt của đơn hàng mới có quyền thực hiện.',
  CUSTOMER_NOT_ALLOWED: 'Bạn không có quyền xem báo cáo này.',
  ORDER_NOT_CALLABLE: 'Đơn hàng ở trạng thái hiện tại không hỗ trợ gọi video.',
  VIDEO_CALL_IN_PROGRESS: 'Đang có một cuộc gọi video khác diễn ra trên đơn hàng này.',
  VIDEO_CALL_ENDED: 'Cuộc gọi video này đã kết thúc.',
  CALLEE_BUSY: 'Đối phương hiện đang trong cuộc gọi khác. Vui lòng thử lại sau.',
  CALLER_BUSY: 'Bạn đang có một cuộc gọi khác đang diễn ra.',
  VIDEO_PROVIDER_UNAVAILABLE: 'Dịch vụ gọi video đang tạm bận. Vui lòng thử lại sau.',
  IMAGE_FILE_REQUIRED: 'Vui lòng chọn tệp hình ảnh.',
  IMAGE_FILE_INVALID: 'Định dạng ảnh không hợp lệ (chỉ hỗ trợ JPG, PNG, WEBP).',
  IMAGE_FILE_TOO_LARGE: 'Kích thước ảnh vượt quá giới hạn 5MB.',
  CLOUDINARY_NOT_CONFIGURED: 'Dịch vụ lưu trữ hình ảnh đang bảo trì. Vui lòng thử lại sau.',
  EKYC_AI_SERVICE_UNAVAILABLE: 'Dịch vụ nhận diện tự động đang tạm bảo trì. Vui lòng thử lại sau.',
  EKYC_AI_SERVICE_TIMEOUT: 'Hệ thống nhận diện đang xử lý lâu hơn bình thường. Vui lòng thử lại sau giây lát.',
  SHIPPING_RATE_NOT_CONFIGURED: 'Hệ thống chưa cấu hình bảng phí lấy cây. Vui lòng thử lại sau hoặc liên hệ quản trị viên.',
  PICKUP_TOO_FAR: 'Địa chỉ lấy cây vượt quá phạm vi khoảng cách hỗ trợ.',
  PICKUP_TIME_IN_PAST: 'Thời gian hẹn lấy cây phải lớn hơn thời điểm hiện tại.',
  PICKUP_TOO_SOON: 'Thời gian hẹn lấy cây phải cách hiện tại hơn 3 giờ.',
  ORDER_DEADLINE_PASSED: 'Đơn hàng đã quá hạn xử lý. Hệ thống sẽ tự động cập nhật trạng thái đơn này.',
  SHIPPING_RATE_NO_ACTIVE_TIER: 'Bảng phí phải có ít nhất một bậc đang bật.',
  SHIPPING_RATE_MUST_START_AT_ZERO: 'Bậc đầu tiên đang bật phải bắt đầu từ 0 km.',
  INVALID_STATE_TRANSITION: 'Trạng thái đơn vừa thay đổi. Vui lòng tải lại trang rồi thử lại.',
  // Tranh chấp (disputes.service)
  DISPUTE_WINDOW_CLOSED: 'Đã hết 48 giờ kiểm cây nên không mở khiếu nại được nữa.',
  DISPUTE_NOT_FOUND: 'Không tìm thấy tranh chấp của đơn này. Vui lòng tải lại trang.',
  DISPUTE_CLOSED: 'Tranh chấp đã kết thúc nên không nộp thêm ảnh được nữa.',
  DISPUTE_NOT_NEGOTIATING: 'Tranh chấp đã hết thời gian thương lượng hoặc đã chuyển Admin phân xử.',
  DISPUTE_NOT_IN_REVIEW: 'Tranh chấp không còn ở bước chờ Admin phân xử. Vui lòng tải lại trang.',
  DISPUTE_VERDICT_INCOMPLETE: 'Cần chọn kết luận cho đủ mọi cây bị khiếu nại.',
  OFFER_INVALID: 'Số tiền đề nghị không hợp lệ.',
  OFFER_EMPTY: 'Tiền hoàn công và tiền đền không thể cùng bằng 0.',
  OFFER_EXCEEDS_CAP: 'Số tiền vượt mức tối đa hiện tại của tranh chấp. Vui lòng gửi đề nghị mới.',
  OFFER_NOT_FOUND: 'Không tìm thấy đề nghị này. Vui lòng tải lại trang.',
  OFFER_OWN: 'Không thể tự đồng ý đề nghị do chính mình gửi.',
  OFFER_NOT_PENDING: 'Đề nghị này đã bị thay bằng đề nghị mới hơn hoặc đã hết hạn thương lượng.',
  // Phản ánh báo cáo kỳ (care-report-feedbacks.service) — chặn chia tiền khi còn dòng chờ vườn / chờ Admin.
  CARE_FEEDBACK_PENDING: 'Còn phản ánh chờ phán nên chưa chia tiền được.',
  CARE_FEEDBACK_NOT_FOUND: 'Không tìm thấy phản ánh này. Vui lòng tải lại trang.',
  CARE_FEEDBACK_ORDER_NOT_IN_CARE: 'Đơn không còn trong kỳ chăm nên không thao tác phản ánh được nữa.',
  CARE_FEEDBACK_ALREADY_REPLIED: 'Phản ánh này đã được trả lời.',
  CARE_FEEDBACK_REPLY_CLOSED: 'Đã quá 48 giờ nên không trả lời phản ánh được nữa.',
  CARE_FEEDBACK_PLANT_INVALID: 'Có cây không thuộc phản ánh này. Vui lòng tải lại trang.',
  CARE_FEEDBACK_AWAITING_REPLY: 'Vườn còn trong hạn trả lời nên chưa phán được.',
  CARE_FEEDBACK_SILENCE_LOCKED: 'Đơn đã hết kỳ chăm hoặc khách đã lấy cây về, không lật được nữa.',
  CARE_FEEDBACK_LINE_FINAL: 'Cây này đã được phán rồi. Vui lòng tải lại trang.',
  CARE_FEEDBACK_ORDER_COMPLETED: 'Đơn đã hoàn tất và đã chia tiền nên không phán được nữa.',
};

// Lỗi kiểm tra dữ liệu của BE (class-validator) trả câu tiếng Anh, vd "reason should not be empty".
const VALIDATION_EN_PATTERN =
  /\b(should not be empty|must be|must contain|must not|must match|should not exist|is not allowed|each value in)\b/i;

function sanitizeFeErrorMessage(raw: unknown): string {
  if (!raw) return 'Hệ thống đang bận, vui lòng thử lại sau.';
  const text = Array.isArray(raw) ? raw.join(', ') : String(raw).trim();

  // Giữ nguyên mã cần xử lý nhánh riêng ở UI. Các mã khác (cả INVALID_STATE_TRANSITION) được dịch;
  // mã gốc nằm ở data.rawCode — so mã bằng getApiErrorCode().
  if (text === 'GOOGLE_ACCOUNT_NOT_REGISTERED') {
    return text;
  }

  if (FE_ERROR_CODE_MAP[text]) return FE_ERROR_CODE_MAP[text];
  if (/\b(photos|evidence) must contain at least\b/i.test(text)) {
    return 'Cần ít nhất 1 ảnh. Vui lòng chụp hoặc tải ảnh lên rồi thử lại.';
  }
  if (VALIDATION_EN_PATTERN.test(text) && !/[À-ỹ]/.test(text)) {
    return 'Thông tin gửi lên chưa hợp lệ. Vui lòng kiểm tra lại các ô đã nhập.';
  }

  const ocrHttp400Match = text.match(/^AI Service OCR lỗi HTTP 400:\s*(.+)$/i);
  if (ocrHttp400Match) {
    let detail = ocrHttp400Match[1].trim();
    try {
      const parsed = JSON.parse(detail);
      if (parsed && typeof parsed.detail === 'string') {
        detail = parsed.detail.trim();
      }
    } catch (_) {}
    if (/[\u00C0-\u1EF9]/.test(detail) && !/DeepFace|EasyOCR|OpenCV|Traceback|Exception/i.test(detail)) {
      return detail;
    }
    return 'Không nhận diện được ảnh mặt trước thẻ CCCD hợp lệ. Vui lòng chụp rõ nét mặt trước thẻ CCCD.';
  }

  if (/^AI Service FaceMatch:\s*/i.test(text)) {
    const cleaned = text.replace(/^AI Service FaceMatch:\s*/i, '').trim();
    if (/[\u00C0-\u1EF9]/.test(cleaned) && !/DeepFace|OpenCV|HTTP\s+\d+|Traceback|Exception/i.test(cleaned)) {
      return cleaned;
    }
    return 'Không thể nhận diện khuôn mặt rõ nét để đối chiếu. Vui lòng chụp lại rõ mặt và đủ ánh sáng.';
  }
  if (/Khuôn mặt không khớp.*similarity=|không trùng khớp.*độ tương đồng:/i.test(text)) {
    return 'Khuôn mặt trên ảnh chân dung chưa khớp với ảnh trên thẻ CCCD. Vui lòng chụp lại rõ mặt nơi đủ ánh sáng.';
  }
  if (/thẻ giả mạo.*fraud_score=|chụp lại từ màn hình.*điểm rủi ro:/i.test(text)) {
    return 'Ảnh thẻ CCCD chưa đạt yêu cầu (có thể bị mờ, chói sáng hoặc chụp qua màn hình). Vui lòng chụp trực tiếp thẻ CCCD gốc rõ nét.';
  }
  if (/selfie giả mạo|liveness_score=|kiểm tra người thật.*liveness=/i.test(text)) {
    return 'Ảnh chân dung chưa rõ nét hoặc chưa chụp trực tiếp. Vui lòng tự chụp lại khuôn mặt thật tại nơi đủ ánh sáng.';
  }

  if (/AI Service OCR quá thời gian|quá thời gian xử lý/i.test(text)) {
    return 'Hệ thống nhận diện đang xử lý lâu hơn bình thường. Vui lòng thử lại sau giây lát.';
  }
  if (/AI Service OCR không nhận diện được ảnh|EKYC_OCR_FAILED/i.test(text)) {
    return 'Không nhận diện được ảnh mặt trước thẻ CCCD hợp lệ. Vui lòng chụp rõ nét mặt trước thẻ CCCD.';
  }

  if (
    /localhost|127\.0\.0\.1|python\s+main\.py|AI_SERVICE_URL|AI Service không khả dụng|AI Service (?:OCR|FaceMatch) lỗi HTTP 5\d\d|ECONNREFUSED|fetch failed/i.test(
      text
    )
  ) {
    return 'Dịch vụ xử lý tự động đang tạm bảo trì. Vui lòng thử lại sau.';
  }
  if (/Request failed with status code|Network Error|timeout of|Internal server error|Bad Gateway|Service Unavailable/i.test(text)) {
    return 'Kết nối đến máy chủ bị gián đoạn hoặc hệ thống đang bận. Vui lòng thử lại sau.';
  }
  if (/^[A-Z0-9_]{5,}$/.test(text)) {
    return 'Không thể thực hiện thao tác lúc này. Vui lòng kiểm tra lại thông tin và thử lại.';
  }

  return text;
}

/**
 * BE trả cùng mã ORDER_DEADLINE_PASSED cho nhiều bước (orders.service / handover.service / payments.service) —
 * đoán bước theo API vừa gọi để nói rõ quá hạn gì, hệ thống sẽ làm gì, tiền ra sao (web nhà vườn).
 */
function deadlinePassedMessage(url = ''): string {
  if (/\/negotiation\/respond/.test(url)) {
    return 'Đã quá hạn trả lời đơn. Đơn sẽ tự chuyển sang Hết hạn trong khoảng 1 phút, không tính lỗi cho vườn.';
  }
  if (/\/agreement\/sign/.test(url)) {
    return 'Đã quá hạn ký hợp đồng. Hệ thống sẽ tự huỷ đơn trong khoảng 1 phút. Không ai mất tiền và không tính lỗi cho vườn.';
  }
  if (/\/handover\/cancel/.test(url)) {
    return 'Đã quá giờ hẹn 24 giờ nên không báo khách vắng được nữa. Hệ thống sẽ tự huỷ đơn: hoàn khách 100%, vườn bị tính 1 lần bỏ đơn.';
  }
  if (/\/handover\/(start|complete|plants\/)/.test(url)) {
    return 'Đã quá giờ hẹn 24 giờ nên không bàn giao được nữa. Hệ thống sẽ tự huỷ đơn: hoàn khách 100%, vườn bị tính 1 lần bỏ đơn.';
  }
  return 'Đơn đã quá hạn ở bước này. Hệ thống sẽ tự cập nhật trong khoảng 1 phút. Tải lại trang để xem trạng thái mới.';
}

function attachFriendlyError(error: AxiosError): AxiosError {
  const data = error.response?.data as Record<string, any> | undefined;
  if (data && typeof data === 'object' && data.message) {
    const rawMsg = data.message;
    if (rawMsg === 'ORDER_DEADLINE_PASSED') {
      data.rawCode = rawMsg;
      data.message = deadlinePassedMessage(error.config?.url);
      // Màn đơn đang mở tự tải lại để hiện nhãn "Đã quá hạn · Hệ thống đang tự xử lý" và khoá nút.
      emitOrderChanged(orderIdFromUrl(error.config?.url));
    } else if (rawMsg !== 'GOOGLE_ACCOUNT_NOT_REGISTERED') {
      data.rawCode = rawMsg;
      data.message = sanitizeFeErrorMessage(rawMsg);
    }
  }
  if (error.message && error.message !== 'GOOGLE_ACCOUNT_NOT_REGISTERED') {
    error.message = sanitizeFeErrorMessage(error.message);
  }
  return error;
}

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as RetryableConfig;

    // Bỏ qua nếu không phải 401, hoặc đã retry, hoặc chính là endpoint refresh/login
    if (
      error.response?.status !== 401 ||
      !originalRequest ||
      originalRequest._retry ||
      originalRequest.url?.includes('/auth/refresh') ||
      originalRequest.url?.includes('/auth/login')
    ) {
      return Promise.reject(attachFriendlyError(error));
    }

    const { refreshToken, setTokens, clearAuth } = useAuthStore.getState();

    if (!refreshToken) {
      clearAuth();
      if (typeof window !== 'undefined') window.location.href = '/auth/login';
      return Promise.reject(error);
    }

    // Có request khác đang refresh → đợi kết quả
    if (isRefreshing) {
      return new Promise<string>((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      }).then((newToken) => {
        originalRequest.headers['Authorization'] = `Bearer ${newToken}`;
        return api(originalRequest);
      });
    }

    originalRequest._retry = true;
    isRefreshing = true;

    try {
      const res = await api.post<AuthTokensResponse>('/api/v1/auth/refresh', { refreshToken });
      const { accessToken: newAccess, refreshToken: newRefresh } = res.data;
      setTokens({ accessToken: newAccess, refreshToken: newRefresh });
      processQueue(null, newAccess);
      originalRequest.headers['Authorization'] = `Bearer ${newAccess}`;
      return api(originalRequest);
    } catch (refreshError) {
      processQueue(refreshError, null);
      clearAuth();
      if (typeof window !== 'undefined') window.location.href = '/auth/login';
      return Promise.reject(refreshError);
    } finally {
      isRefreshing = false;
    }
  }
);

/**
 * Lấy access token mới bằng refresh token, dùng chung khoá với 2 interceptor ở trên
 * (đang có request khác refresh thì đợi kết quả của nó, không gọi /auth/refresh lần hai).
 * Dùng cho socket /ws: BE từ chối kết nối bằng UNAUTHORIZED khi access token hết hạn,
 * mà socket không đi qua interceptor của axios nên phải tự xin token mới.
 * Trả null khi không có refresh token hoặc refresh lỗi. BE từ chối refresh token (4xx) thì
 * phiên đã chết → xoá phiên như interceptor; lỗi mạng / BE đang khởi động thì giữ phiên để thử lại sau.
 */
export async function refreshAccessToken(): Promise<string | null> {
  const { refreshToken, setTokens, clearAuth } = useAuthStore.getState();
  if (!refreshToken) return null;

  if (isRefreshing) {
    return new Promise<string>((resolve, reject) => {
      failedQueue.push({ resolve, reject });
    }).catch(() => null);
  }

  isRefreshing = true;
  try {
    const baseURL = api.defaults.baseURL ?? 'https://lancare-hub-api.onrender.com';
    const res = await axios.post<AuthTokensResponse>(`${baseURL}/api/v1/auth/refresh`, { refreshToken });
    setTokens({ accessToken: res.data.accessToken, refreshToken: res.data.refreshToken });
    processQueue(null, res.data.accessToken);
    return res.data.accessToken;
  } catch (err) {
    processQueue(err, null);
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    if (status !== undefined && status >= 400 && status < 500) clearAuth();
    return null;
  } finally {
    isRefreshing = false;
  }
}

// ===== Các hàm gọi API auth (khớp đúng với BE endpoints) =====

export const authApi = {
  login: async (payload: LoginPayload) => {
    const res = await api.post<AuthTokensResponse>('/api/v1/auth/login', payload);
    return res.data;
  },

  register: async (payload: RegisterPayload) => {
    const res = await api.post<RegisterResponse>('/api/v1/auth/register', {
      ...payload,
      role: payload.role ?? 'CUSTOMER',
    });
    return res.data;
  },

  sendRegisterOtp: async (payload: SendRegisterOtpPayload) => {
    const res = await api.post<SendRegisterOtpResponse>('/api/v1/auth/register/send-otp', {
      email: payload.email.trim().toLowerCase(),
      fullName: payload.fullName.trim(),
    });
    return res.data;
  },

  verifyRegisterOtp: async (payload: VerifyRegisterOtpPayload) => {
    const res = await api.post<VerifyRegisterOtpResponse>('/api/v1/auth/register/verify-otp', {
      email: payload.email.trim().toLowerCase(),
      otp: payload.otp.trim(),
    });
    return res.data;
  },

  // Không gọi trực tiếp từ UI — chỉ dùng bởi interceptor
  refreshToken: async (refreshToken: string) => {
    const res = await api.post<AuthTokensResponse>('/api/v1/auth/refresh', { refreshToken });
    return res.data;
  },

  // refreshToken không bắt buộc: có → revoke 1 thiết bị; không có → revoke toàn bộ thiết bị
  logout: async (refreshToken?: string) => {
    const res = await api.post<{ success: boolean }>(
      '/api/v1/auth/logout',
      refreshToken ? { refreshToken } : {}
    );
    return res.data;
  },

  loginGoogle: async (payload: GoogleLoginPayload) => {
    const res = await api.post<GoogleAuthResponse>('/api/v1/auth/google', payload);
    return res.data;
  },

  // Quên mật khẩu: BE luôn trả 200 (kể cả email không tồn tại) để không lộ email nào có tài khoản.
  // Giới hạn: mỗi tài khoản 3 lần, mỗi IP 10 lần → quá thì 429.
  forgotPassword: async (email: string) => {
    const res = await api.post<{ message?: string }>('/api/v1/auth/forgot-password', { email });
    return res.data;
  },

  // Đặt lại mật khẩu bằng token trong link mail (hạn 30 phút, dùng 1 lần) → 204.
  // Sai / hết hạn / đã dùng → 400 RESET_TOKEN_INVALID. Thành công: mọi phiên bị đăng xuất.
  resetPassword: async (token: string, newPassword: string) => {
    await api.post('/api/v1/auth/reset-password', { token, newPassword });
  },

  // Đổi mật khẩu khi đang đăng nhập → 204. Sai mật khẩu hiện tại → 400 CURRENT_PASSWORD_INCORRECT.
  // Thành công: MỌI phiên (kể cả thiết bị hiện tại) bị đăng xuất → FE phải về trang đăng nhập.
  changePassword: async (currentPassword: string, newPassword: string) => {
    await api.patch('/api/v1/accounts/me/password', { currentPassword, newPassword });
  },

  // Đổi mật khẩu bằng email + mật khẩu hiện tại (không cần phiên đăng nhập sẵn trên FE).
  // Phục vụ trang /account/change-password từ link email đăng ký Google (hỗ trợ cả CUSTOMER lẫn PROVIDER/ADMIN).
  changePasswordWithCredentials: async (
    email: string,
    currentPassword: string,
    newPassword: string
  ): Promise<{ role?: string }> => {
    const loginRes = await api.post<AuthTokensResponse>('/api/v1/auth/login', {
      email: email.trim(),
      password: currentPassword,
    });
    const baseURL = api.defaults.baseURL ?? 'https://lancare-hub-api.onrender.com';
    await axios.patch(
      `${baseURL}/api/v1/accounts/me/password`,
      { currentPassword, newPassword },
      {
        timeout: 15_000,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${loginRes.data.accessToken}`,
        },
      }
    );
    return { role: loginRes.data.account?.role };
  },
};

// Mã lỗi gốc của BE (vd "RESET_TOKEN_INVALID"). Interceptor đã đổi data.message thành câu tiếng Việt
// và cất mã gốc vào data.rawCode → so sánh mã lỗi phải dùng hàm này, không đọc data.message.
export function getApiErrorCode(err: unknown): string | undefined {
  const data = (err as { response?: { data?: { rawCode?: unknown; message?: unknown } } })?.response?.data;
  const raw = data?.rawCode ?? data?.message;
  const code = Array.isArray(raw) ? raw[0] : raw;
  return typeof code === 'string' ? code : undefined;
}

// Câu lỗi đã được interceptor đổi sang tiếng Việt (data.message); mảng (lỗi kiểm dữ liệu) → nối dòng.
export function getApiErrorMessage(err: unknown): string | undefined {
  const msg = (err as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  if (Array.isArray(msg)) return msg.filter((m) => typeof m === 'string').join('\n') || undefined;
  return typeof msg === 'string' && msg ? msg : undefined;
}

// Quy tắc mật khẩu của BE (ChangePasswordDto / ResetPasswordDto): 8–64 ký tự.
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 64;
