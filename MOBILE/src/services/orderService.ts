import type { PackageCarePlan } from '../types/carePlan';
import { apiClient } from '../config/api';

export interface CreateOrderPlantDto {
  name: string;
  speciesName?: string;
  isValueDeclared?: boolean;
  declaredValue?: string; // Digits string, e.g. "500000"
}

export interface PublicOrchidPriceReport {
  id: string;
  status: string;
  asOf: string;
  windowStart: string | null;
  windowEnd: string | null;
  report: { summaries?: Array<{ species: string; reference_price_vnd: number | null; lowest_price_vnd: number | null; highest_price_vnd: number | null; observation_count: number }> } | null;
}

export interface CreateOrderDto {
  servicePackageId: string;
  scheduledPickupAt: string; // ISO 8601 with TZ (e.g. 2026-09-15T09:00:00+07:00)
  pickupAddress?: string;
  pickupGpsLat: number;
  pickupGpsLng: number;
  customerNote?: string;
  plants: CreateOrderPlantDto[];
}

export interface AddInitialPhotoDto {
  photoUrl: string;
  caption?: string;
}

export interface OrderPlantPhoto {
  id: string;
  photoUrl: string;
  caption?: string;
}

export interface OrderPlantItem {
  id: string;
  name: string;
  speciesName?: string;
  isValueDeclared?: boolean;
  declaredValue?: string;
  declaredDeposit?: string;
  handoverDecision?: string | null;
  initialPhotos?: OrderPlantPhoto[];
  // Thẻ chậu LC-XXXX (BE sinh khi tạo đơn); ảnh báo cáo kỳ của vườn phải thấy thẻ này. Cây đơn cũ = null.
  tagCode?: string | null;
  // Bộ phận vườn ghi trên cờ rủi ro lúc nhận (LEAF / STEM / ROOT) — BE c123795; cây không gắn cờ = null / [].
  riskParts?: string[] | null;
  // CUSTOMER = bạn giữ lại cây gắn cờ khi xác nhận biên bản (handoverDecision thành REJECT, không tính tiền).
  excludedBy?: 'CUSTOMER' | null;
  // Lý do vườn từ chối cây lúc nhận (BE f7c3a95): POOR_CONDITION | WRONG_PLANT | CANNOT_CARE; cây không bị từ chối = null.
  rejectReason?: string | null;
}

/**
 * "Việc của bạn" của GET /orders/:orderId (BE order-next-action.ts): 1 dòng ai đang phải làm gì, trước mấy giờ,
 * quá hạn thì sao — BE tính theo vai người xem. Đơn đã đóng → null (trừ đơn bỏ cây khách chưa lấy).
 * message / onTimeout là câu tiếng Việt BE viết sẵn (giờ VN "HH:mm dd/MM"); dueAt để đếm ngược.
 */
export type NextActionActor = 'YOU' | 'OTHER_PARTY' | 'ADMIN' | 'SYSTEM';
export interface NextAction {
  actor: NextActionActor;
  code: string;
  message: string;
  dueAt: string | null;
  onTimeout: string | null;
}

export interface CareReportSchedule {
  nextReportDueAt: string | null;
  isReportOverdue: boolean;
  submittedCount: number;
  expectedCount: number;
  totalPeriods: number;
  /** Đơn có gói chi tiết: số kỳ vườn bỏ lỡ (đã khoá). Đơn cũ = null. */
  missedCount?: number | null;
  /** Hết hạn chăm mà kỳ cuối chưa nộp → vườn chưa trả cây được (BE 409 FINAL_REPORT_REQUIRED). */
  finalReportRequired?: boolean;
}

export interface ServicePackageInfo {
  id: string;
  name: string;
  durationDays: number;
  reportFrequencyDays: number;
  maxPlants: number;
  basePrice: string;
}

export interface ProviderProfileInfo {
  id: string;
  gardenName: string;
  address?: string;
  phone?: string;
  avatarUrl?: string;
  gpsLat?: string | null;
  gpsLng?: string | null;
}

export interface OrderItem {
  id: string;
  orderCode: string;
  status: string;
  plantCount: number;
  basePriceSnapshot: string;
  pickupFeeSnapshot: string;
  durationDaysSnapshot: number;
  reportFrequencySnapshot: number;
  provisionalTotal: string;
  finalTotal?: string | null;
  scheduledPickupAt: string;
  pickupAddress?: string;
  pickupGpsLat?: number | string | null;
  pickupGpsLng?: number | string | null;
  customerNote?: string;
  createdAt: string;
  servicePackage?: ServicePackageInfo;
  provider?: ProviderProfileInfo;
  plants?: OrderPlantItem[];
  agreement?: {
    id: string;
    agreementNo: string;
    status: string;
    signatures?: { id?: string; signerRole: string; signedAt: string }[];
  } | null;
  handover?: {
    status: string;
    customerConfirmDueAt?: string;
    // Lần thẩm định mới nhất của từng cây lúc vườn NHẬN cây (kèm ảnh vườn tự chụp).
    // Phiếu chấm Lá / Thân / Rễ (GOOD | NORMAL | POOR) + bộ phận ghi trên cờ (BE c123795); bản ghi cũ = null.
    // Ảnh có evidenceType: OVERVIEW = toàn cảnh, LEAF / STEM / ROOT = ảnh cận bộ phận; bản ghi cũ = null.
    assessments?: Array<{
      plantId: string;
      note?: string | null;
      assessedAt?: string;
      leafCondition?: string | null;
      stemCondition?: string | null;
      rootCondition?: string | null;
      riskParts?: string[] | null;
      rejectReason?: string | null;
      photos?: Array<{ photoUrl: string; caption?: string | null; evidenceType?: string | null }>;
    }>;
  } | null;
  handoverStatus?: string | null;
  // Khiếu nại phí lấy cây của đơn huỷ (BE f7c3a95); đơn không có phí lấy cây bị giữ = null.
  pickupFeeComplaint?: OrderPickupFeeComplaint | null;
  returnHandover?: {
    status: string;
    customerConfirmDueAt?: string;
    confirmedAt?: string | null;
    assessments?: Array<{
      id: string;
      plantId: string;
      checklist?: Record<string, any>;
      note?: string | null;
      assessedAt?: string;
      photos?: Array<{ id?: string; photoUrl: string; caption?: string | null }>;
    }>;
  } | null;
  isReturnOverdue?: boolean;
  /** Cờ chỉ đọc từ BE: đơn đã quá hạn xử lý, đang chờ bộ quét tự đóng (1 phút/lần). */
  isOverdue?: boolean;
  careReportSchedule?: CareReportSchedule | null;
  /** "Việc của bạn" (BE 4d1b85a) — chỉ có ở chi tiết đơn. */
  nextAction?: NextAction | null;
  /** Bản chụp gói chi tiết lúc tạo đơn (PR #108); đơn cũ / gói chưa khai = null. */
  packageSnapshot?: PackageCarePlan | null;
  declaredDepositTotal?: string;
  settlement?: CustomerSettlement | null;
  // Danh sách lệnh chi cho khách của đơn (tiền hoàn, bồi thường, khai giá trả lại, chuyển dư).
  customerDisbursements?: CustomerDisbursementItem[];
  // Các mốc giờ BE trả kèm chi tiết đơn (orders.service getOrderDetail).
  deadlines?: OrderDeadlines;
  // Lúc tiền đơn về (SePay). null = chưa từng trả, kể cả đơn huỷ trước khi trả (BE PR #48).
  paidAt?: string | null;
  // Chỉ có khi đơn PAID: "huỷ bây giờ nhận lại bao nhiêu" (order-cancel.service previewCancel).
  cancelPreview?: CancelPreview | null;
  // Chỉ có khi khách còn bấm được "Không giao cây" (cancel-rules isDeclineOpen) — previewDecline.
  declinePreview?: DeclinePreview | null;
  // Tranh chấp của đơn (mỗi đơn tối đa 1) — chi tiết đầy đủ ở GET /orders/:id/dispute.
  dispute?: OrderDisputeSummary | null;
  cancelledBy?: 'CUSTOMER' | 'PROVIDER' | 'SYSTEM' | null;
  cancelCode?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  // ---- Chặng trả cây: lấy sớm / khách vắng / bỏ cây (BE PR #94) ----
  // Cột của đơn (có cả trong danh sách đơn).
  // Lúc bắt đầu chăm (biên bản nhận cây xong) — tính ngày đang chăm cho bảng công.
  careStartedAt?: string | null;
  serviceEndAt?: string | null;
  returnDueAt?: string | null;
  // Từ BE 0d061a8 chỉ là dấu "lúc bấm cửa mở vì bỏ báo cáo" — biết lấy về vì vườn có lỗi thì đọc faultExitAt.
  faultMissedDays?: number | null;
  // Lúc lần lấy về được tính là qua cửa "vườn có lỗi" (bỏ báo cáo / phản ánh); null = lấy về thường / đơn thường.
  faultExitAt?: string | null;
  customerAbsentCount?: number;
  absentReportedAt?: string | null;
  redeliveryAt?: string | null;
  // Đơn vào danh sách Admin xét "khách bỏ cây" (vắng 2 lần / quá 48 giờ không chọn giờ).
  abandonReviewAt?: string | null;
  abandonedAt?: string | null;
  plantHoldUntil?: string | null;
  plantsCollectedAt?: string | null;
  // Chỉ khách, chỉ khi bấm "lấy cây về sớm" được (BE buildEarlyReturnPreview) — null = ẩn nút.
  earlyReturnPreview?: EarlyReturnPreview | null;
  // Chỉ khách, chỉ khi bấm "lấy cây về vì vườn có lỗi" được (BE buildProviderFaultPreview) — null = ẩn nút.
  providerFaultPreview?: ProviderFaultPreview | null;
  // Khách ĐÃ bấm lấy sớm (cả hai bên) — null với đơn thường.
  earlyReturn?: EarlyReturnView | null;
  // Hạn trả / khách vắng / chờ Admin — null khi chưa có hạn trả, chưa vắng lần nào, chưa từng trễ.
  returnSchedule?: ReturnSchedule | null;
  // Chỉ có sau khi Admin chốt "khách bỏ cây".
  abandonment?: Abandonment | null;
  // Lịch ô (cây, ngày) của đơn từ lúc đang chăm (BE 0d061a8). Chưa bấm lấy về → tính như chăm đủ gói
  // (usedDays = số ngày gói); dòng phản ánh còn chờ coi như không lỗi.
  labor?: LaborView | null;
}

export interface LaborGap {
  fromDay: number;
  toDay: number;
  // MISSED_REPORT = vườn bỏ báo cáo kỳ (gạch mọi cây) · CARE_FEEDBACK_FAULT = phản ánh thành lỗi vườn (đúng cây).
  reason: 'MISSED_REPORT' | 'CARE_FEEDBACK_FAULT';
  periodIndex: number;
  feedbackId: string | null;
}

export interface LaborView {
  usedDays: number;
  durationDays: number;
  plantCount: number;
  paidPlantDays: number;
  totalPlantDays: number;
  // Tiền công vườn được trả.
  usedAmount: string;
  autoRefund: string;
  pickupFeeToCustomer: boolean;
  plants: { plantId: string; paidDays: number; unpaidDays: number; usedAmount: string; gaps: LaborGap[] }[];
}

// Số tiền "nếu dòng phản ánh đang chờ thành lỗi vườn".
export interface IfFaultAmounts {
  usedAmount: string;
  refundAmount: string;
  feeRefund: string;
  pickupFeeRefunded: string;
  customerReceives: string;
  customerTotalRefund: string;
}

// Số tiền của việc lấy sớm (BE early-return-view.ts EarlyReturnAmountsView) — chuỗi số đồng.
export interface EarlyReturnAmounts {
  // CUSTOMER_EARLY = lấy về thường; PROVIDER_FAULT = lấy về qua cửa "vườn có lỗi" (bỏ báo cáo / phản ánh).
  reason?: 'CUSTOMER_EARLY' | 'PROVIDER_FAULT';
  // Lý do cửa mở (rỗng = lấy về thường): MISSED_REPORTS trước, rồi CARE_FEEDBACK_FAULT.
  reasons?: ('MISSED_REPORTS' | 'CARE_FEEDBACK_FAULT')[];
  usedDays: number;
  // Số ngày các kỳ vườn bỏ lỡ bị trừ (lấy sớm thường: 0) và số ngày vườn được trả công = usedDays − missedDaysDeducted.
  missedDaysDeducted?: number;
  paidDays?: number;
  durationDays: number;
  // Tiền công phần đã chăm (vườn được tính).
  usedAmount: string;
  // Tiền công phần chưa chăm — hoàn cho khách.
  refundAmount: string;
  // Phí dịch vụ 6% hoàn kèm phần chưa chăm.
  feeRefund: string;
  // Phí lấy cây khách nhận lại (chỉ PROVIDER_FAULT; lấy sớm thường "0").
  pickupFeeRefunded?: string;
  // = refundAmount + feeRefund + pickupFeeRefunded.
  customerReceives: string;
  // Tổng khách nhận lại từ tiền đơn nếu đơn kết thúc với sự việc hiện tại.
  customerTotalRefund?: string;
  // Còn phản ánh chờ vườn / chờ Admin → số chính tính như "không lỗi", ifFault = nếu là lỗi vườn.
  pendingFeedback?: boolean;
  ifFault?: IfFaultAmounts | null;
  labor?: LaborView | null;
}

// Khối providerFaultPreview (chỉ khách, chỉ khi cửa "vườn có lỗi" mở: bỏ báo cáo kỳ liên tiếp ≥ 6 ngày,
// hoặc phản ánh thành lỗi vườn còn trong 48 giờ).
export interface ProviderFaultPreview extends EarlyReturnPreview {
  // Số ngày của chuỗi kỳ bỏ lỡ liên tiếp hiện tại (có thể 0 khi cửa mở vì phản ánh).
  missedRunDays: number;
}

export interface EarlyReturnPreview extends EarlyReturnAmounts {
  // Tiền bảo đảm khai giá trả lại khi đơn xong (không khai giá → "0").
  declaredDepositReturned: string;
  // Hạn muộn nhất còn lấy về vì phản ánh (min(lúc thành lỗi + 48 giờ, hạn chăm)); không có → null.
  feedbackExitUntil?: string | null;
  // Hạn vườn chốt biên bản trả NẾU bấm ngay bây giờ (bây giờ + 24 giờ).
  returnDueAt: string;
  // Add-on khách đã trả mà vườn chưa làm xong — bắt buộc chọn KEEP / CANCEL cho từng cái.
  paidAddons: { addonId: string; title: string; amount: string }[];
}

export interface EarlyReturnView extends EarlyReturnAmounts {
  // Lúc khách bấm (= serviceEndAt).
  requestedAt: string;
  faultExitAt?: string | null;
}

export type EarlyReturnAddonDecision = 'KEEP' | 'CANCEL';

export interface EarlyReturnResult {
  orderId: string;
  serviceEndAt: string;
  returnDueAt: string;
  earlyReturn: EarlyReturnView | null;
  refundedAddons: { addonId: string; amount: string }[];
}

// BE return-schedule-view.ts buildReturnSchedule (vai CUSTOMER).
export interface ReturnSchedule {
  // Chỉ có khi đơn còn ở chặng trả (IN_CARE / RETURN_IN_PROGRESS).
  returnDueAt: string | null;
  isLate: boolean;
  lateAt: string | null;
  absentCount: number;
  absentReportedAt: string | null;
  // = báo vắng + 48 giờ.
  rescheduleDeadline: string | null;
  // Khách còn chọn giờ giao lại được (vắng đúng 1 lần, chưa chọn, còn ≥ 3 giờ trước hạn).
  canReschedule: boolean;
  // Khoảng giờ được chọn — chỉ có khi canReschedule.
  redeliveryEarliest: string | null;
  redeliveryLatest: string | null;
  redeliveryAt: string | null;
  secondAbsenceWindow: { from: string; to: null } | null;
  // Đơn đang chờ Admin xét "khách bỏ cây".
  awaitingAdmin: boolean;
}

export interface Abandonment {
  abandonedAt: string;
  note: string | null;
  plantHoldUntil: string | null;
  plantsCollectedAt: string | null;
}

export interface OrderPickupFeeComplaint {
  // null = chưa gửi khiếu nại.
  status: 'OPEN' | 'UPHELD' | 'REJECTED' | null;
  dueAt: string;
  canOpen: boolean;
  reason: string | null;
  photoUrls: string[];
  createdAt: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
}

export interface OrderDeadlines {
  providerRespondDueAt: string | null;
  agreementDueAt: string | null;
  paymentDueAt: string | null;
  // Khách huỷ đơn đã thanh toán miễn phí tới mốc này (giờ hẹn − 3 giờ).
  freeCancelUntil: string;
  // Từ mốc này (giờ hẹn + 30 phút) khách mới báo được "vườn không tới".
  noShowFrom: string;
}

// Mã huỷ khi khách bấm huỷ đơn đã thanh toán (BE cancel-rules decideCancel).
export type CustomerPaidCancelCode =
  | 'CUSTOMER_CANCELLED_FREE'
  | 'CUSTOMER_CANCELLED_LATE'
  | 'PROVIDER_NO_SHOW';

export interface CancelPreview {
  cancelCode: CustomerPaidCancelCode;
  refundAmount: string;
  declaredDepositReturned: string;
  // Phần vườn giữ (phí lấy cây) nếu huỷ lúc này; huỷ miễn phí → "0".
  pickupFeeKept: string;
}

// Khách không giao cây: vườn giữ phí lấy cây (KEEP_PICKUP_FEE). Đơn mẫu 424.000 / 300.000 / 60.000.
export interface DeclinePreview {
  refundAmount: string;
  declaredDepositReturned: string;
  pickupFeeKept: string;
  // CUSTOMER_DECLINED: vườn giữ phí lấy cây. PROVIDER_CANNOT_SERVE: mọi cây vườn nhận đều gắn cờ rủi ro
  // → hoàn 100% kể cả phí lấy cây (BE c123795). BE cũ chưa trả trường này.
  cancelCode?: 'CUSTOMER_DECLINED' | 'PROVIDER_CANNOT_SERVE';
}

/** Body POST /orders/:id/handover/confirm (BE ConfirmHandoverDto). */
export interface ConfirmHandoverInput {
  keepPlantIds?: string[];
  objectionNote?: string;
  /** URL ảnh đã tải lên, tối đa HANDOVER_OBJECTION_MAX_PHOTOS. */
  objectionPhotos?: string[];
}
// BE HANDOVER_OBJECTION_MAX_PHOTOS / MaxLength objectionNote.
export const HANDOVER_OBJECTION_MAX_PHOTOS = 10;
export const HANDOVER_OBJECTION_NOTE_MAX = 2000;

export interface OrderDisputeSummary {
  id: string;
  status: DisputeStatus;
  outcome: DisputeOutcome | null;
  negotiationDueAt: string | null;
  adminDueAt: string | null;
}

// Response POST /orders/:id/cancel (khách) và POST /orders/:id/handover/decline.
export interface CustomerCancelResult {
  status: string;
  cancelCode?: string;
  refundAmount: string;
  declaredDepositReturned: string;
}

// Khách rút / huỷ được ở các trạng thái này (BE decideCancel, vai CUSTOMER). Trạng thái khác → 409.
export const CUSTOMER_WITHDRAW_STATUSES = ['PENDING_PROVIDER', 'AGREEMENT_PENDING', 'AWAITING_PAYMENT'];
export const CANCEL_REASON_MAX = 500;

export interface CustomerSettlement {
  packageAmount: string;
  customerFee: string;
  pickupFee: string;
  addonAmount: string;
  customerTotal: string;
  refundAmount: string;
  compensationAmount: string;
  declaredDeposit: string;
  declaredDepositReturned: string;
  declaredDepositForfeited: string;
  // Tiền bạn chuyển DƯ (đơn / add-on) đã được trả lại ngay lúc tiền về; không nằm trong customerTotal.
  // BE cũ không có field này → coi như "0".
  overpayReturned?: string;
}

export interface CustomerDisbursementItem {
  id: string;
  type: 'REFUND' | 'COMPENSATION' | 'DECLARED_RETURN' | 'OVERPAY_RETURN';
  amount: string;
  status: 'PENDING' | 'PAID' | 'CANCELLED';
  eligibleAt: string;
  paidAt: string | null;
  receiptUrl: string | null;
}

export const ORDER_PAGE_SIZE = 20;

export interface PaginatedOrdersResponse {
  items: OrderItem[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export const orderService = {
  async getCurrentOrchidPrices(): Promise<PublicOrchidPriceReport | null> {
    const response = await apiClient.get<PublicOrchidPriceReport | null>('/orchid-prices/current');
    return response.data;
  },
  /**
   * Xem trước phí lấy cây qua Google Routes (GET /orders/pickup-fee-quote)
   */
  async quotePickupFee(params: {
    servicePackageId: string;
    pickupGpsLat: number;
    pickupGpsLng: number;
  }): Promise<{ distanceKm: number; pickupFee: string }> {
    const response = await apiClient.get<{ distanceKm: number; pickupFee: string }>(
      '/orders/pickup-fee-quote',
      { params }
    );
    return response.data;
  },

  /**
   * Khách tạo đơn nháp (POST /orders)
   */
  async createOrder(data: CreateOrderDto, options?: { timeout?: number }): Promise<OrderItem> {
    const response = await apiClient.post<OrderItem>('/orders', data, options);
    return response.data;
  },

  /**
   * Khách thêm ảnh hiện trạng cây vào đơn nháp (POST /orders/:orderId/plants/:plantId/initial-photos)
   */
  async addInitialPhoto(
    orderId: string,
    plantId: string,
    data: AddInitialPhotoDto,
    options?: { timeout?: number }
  ): Promise<any> {
    const response = await apiClient.post(
      `/orders/${orderId}/plants/${plantId}/initial-photos`,
      data,
      options
    );
    return response.data;
  },

  /**
   * Khách gửi đơn cho nhà vườn (POST /orders/:orderId/submit)
   */
  async submitOrder(orderId: string, options?: { timeout?: number }): Promise<OrderItem> {
    const response = await apiClient.post<OrderItem>(`/orders/${orderId}/submit`, undefined, options);
    return response.data;
  },

  /**
   * Danh sách đơn hàng phía mình (GET /orders)
   */
  async listOrders(status?: string, page = 1, limit = ORDER_PAGE_SIZE): Promise<PaginatedOrdersResponse> {
    const params: Record<string, any> = { page, limit };
    if (status && status !== 'ALL') {
      params.status = status;
    }
    // BE trả { data, total, page, limit, statusCounts }.
    const response = await apiClient.get<any>('/orders', { params });
    const raw = response.data;
    const items: OrderItem[] = Array.isArray(raw?.data) ? raw.data : [];
    const total = typeof raw?.total === 'number' ? raw.total : items.length;
    return {
      items,
      total,
      page,
      limit,
      hasMore: page * limit < total,
    };
  },

  /**
   * Tải đủ mọi trang (mỗi trang 50 = tối đa của BE). Dùng khi phải lọc nhiều trạng thái ở máy,
   * ví dụ tab "Đã thanh toán" gộp PAID → COMPLETED mà BE chỉ lọc được 1 trạng thái.
   */
  async listAllOrders(status?: string): Promise<OrderItem[]> {
    const all: OrderItem[] = [];
    for (let page = 1; page <= 100; page++) {
      const res = await orderService.listOrders(status, page, 50);
      all.push(...res.items);
      if (!res.hasMore || res.items.length === 0) break;
    }
    return all;
  },

  /**
   * Chi tiết đơn hàng (GET /orders/:orderId)
   */
  async getOrderDetail(orderId: string): Promise<OrderItem> {
    const response = await apiClient.get<OrderItem>(`/orders/${orderId}`);
    return response.data;
  },

  /**
   * Ký hợp đồng điện tử online (POST /orders/:orderId/agreement/sign)
   */
  async signAgreement(orderId: string): Promise<any> {
    const response = await apiClient.post(`/orders/${orderId}/agreement/sign`, {});
    return response.data;
  },

  /**
   * Xem hợp đồng điện tử đầy đủ (GET /orders/:orderId/agreement/contract)
   */
  async getContract(orderId: string): Promise<any> {
    const response = await apiClient.get(`/orders/${orderId}/agreement/contract`);
    return response.data;
  },

  /**
   * Lấy mã VietQR thanh toán (POST /orders/:orderId/payment/qr)
   */
  async getPaymentQr(orderId: string): Promise<{
    qrImageUrl: string;
    bankBin: string;
    bankAccountNumber: string;
    bankAccountName: string;
    amount: string | number;
    transferContent: string;
  }> {
    const response = await apiClient.post(`/orders/${orderId}/payment/qr`);
    return response.data;
  },

  /**
   * Khách xác nhận bàn giao cây (POST /orders/:orderId/handover/confirm).
   * keepPlantIds = cây gắn cờ rủi ro khách giữ lại (BE c123795): cây đó không giao vườn, không tính tiền.
   * Giữ lại hết số cây vườn nhận → BE báo ALL_PLANTS_WITHDRAWN, phải dùng "Không giao cây" (/handover/decline).
   */
  async confirmHandover(orderId: string, opts: ConfirmHandoverInput = {}): Promise<any> {
    // ConfirmHandoverDto: keepPlantIds (cây gắn cờ khách giữ lại), objectionNote + objectionPhotos (ý kiến khách
    // không đồng ý chỗ vườn ghi, khoá cùng biên bản làm bằng chứng nếu tranh chấp khi trả cây). Đều tuỳ chọn.
    const body: Record<string, unknown> = {};
    if (opts.keepPlantIds && opts.keepPlantIds.length > 0) body.keepPlantIds = opts.keepPlantIds;
    const note = opts.objectionNote?.trim();
    if (note) body.objectionNote = note;
    if (opts.objectionPhotos && opts.objectionPhotos.length > 0) {
      body.objectionPhotos = opts.objectionPhotos.map((photoUrl) => ({ photoUrl }));
    }
    const response = await apiClient.post(`/orders/${orderId}/handover/confirm`, body);
    return response.data;
  },

  /**
   * Khách rút / huỷ đơn trước khi vườn mở phiên nhận cây (POST /orders/:orderId/cancel).
   * Chỉ gửi lý do — mã lý do và số tiền hoàn do BE quyết theo trạng thái đơn và giờ hẹn.
   */
  async cancelOrder(orderId: string, reason: string): Promise<CustomerCancelResult> {
    const response = await apiClient.post<CustomerCancelResult>(`/orders/${orderId}/cancel`, { reason });
    return response.data;
  },

  /**
   * Khách không giao cây sau khi xem biên bản nhận cây (POST /orders/:orderId/handover/decline).
   * Vườn giữ phí lấy cây, khách nhận lại phần còn lại.
   */
  async declineHandover(orderId: string, reason: string): Promise<CustomerCancelResult> {
    const response = await apiClient.post<CustomerCancelResult>(`/orders/${orderId}/handover/decline`, { reason });
    return response.data;
  },

  /**
   * Khách xác nhận đã nhận lại cây (POST /orders/:orderId/return/confirm)
   */
  async confirmReturn(orderId: string): Promise<any> {
    const response = await apiClient.post(`/orders/${orderId}/return/confirm`, {});
    return response.data;
  },

  /**
   * Khách lấy cây về sớm (POST /orders/:orderId/early-return) — không rút lại được.
   * addonDecisions: đúng 1 quyết định cho MỖI add-on trong earlyReturnPreview.paidAddons (thiếu → 400 ADDON_DECISION_REQUIRED).
   * 409: EARLY_RETURN_ALREADY_REQUESTED | CARE_ALREADY_DUE | RETURN_ABSENCE_PENDING | INVALID_STATE_TRANSITION.
   */
  async requestEarlyReturn(
    orderId: string,
    addonDecisions: { addonId: string; decision: EarlyReturnAddonDecision }[],
  ): Promise<EarlyReturnResult> {
    const response = await apiClient.post<EarlyReturnResult>(`/orders/${orderId}/early-return`, {
      addonDecisions,
    });
    return response.data;
  },

  /**
   * Khách chấm dứt do vườn vi phạm (POST /orders/:orderId/provider-fault-termination) — cùng body và kết quả với lấy sớm.
   * 409: PROVIDER_FAULT_NOT_REACHED | PROVIDER_FAULT_NOT_SUPPORTED | EARLY_RETURN_ALREADY_REQUESTED | RETURN_ABSENCE_PENDING | INVALID_STATE_TRANSITION.
   */
  async requestProviderFaultTermination(
    orderId: string,
    addonDecisions: { addonId: string; decision: EarlyReturnAddonDecision }[],
  ): Promise<EarlyReturnResult> {
    const response = await apiClient.post<EarlyReturnResult>(`/orders/${orderId}/provider-fault-termination`, {
      addonDecisions,
    });
    return response.data;
  },

  /**
   * Khách chọn giờ giao lại sau khi vườn báo vắng (POST /orders/:orderId/return/reschedule) — chỉ 1 lần.
   * redeliveryAt: ISO kèm múi giờ, trong [redeliveryEarliest, redeliveryLatest] của returnSchedule.
   * 400: REDELIVERY_TOO_SOON | REDELIVERY_TOO_LATE. 409: RESCHEDULE_NOT_AVAILABLE | RESCHEDULE_ALREADY_USED | RESCHEDULE_WINDOW_CLOSED.
   */
  async rescheduleReturn(
    orderId: string,
    redeliveryAt: string,
  ): Promise<{ orderId: string; redeliveryAt: string; returnDueAt: string }> {
    const response = await apiClient.post(`/orders/${orderId}/return/reschedule`, { redeliveryAt });
    return response.data;
  },

  /**
   * Danh sách tranh chấp của đơn (GET /orders/:orderId/disputes)
   */
  /**
   * Xem hồ sơ tranh chấp của đơn (GET /orders/:orderId/dispute)
   */
  async getDispute(orderId: string): Promise<DisputeDetail | null> {
    try {
      const response = await apiClient.get<DisputeDetail>(`/orders/${orderId}/dispute`);
      return response.data;
    } catch (err: any) {
      if (err?.response?.status === 404) return null;
      throw err;
    }
  },

  /**
   * Khách mở tranh chấp trong 48 giờ sau khi trả cây (POST /orders/:orderId/dispute)
   */
  async openDispute(
    orderId: string,
    payload: {
      reason: string;
      description: string;
      plantIds: string[];
      evidence: Array<{ photoUrl: string; caption?: string; plantId?: string }>;
    }
  ): Promise<DisputeDetail> {
    const response = await apiClient.post<DisputeDetail>(`/orders/${orderId}/dispute`, payload);
    return response.data;
  },

  /**
   * Nộp thêm bằng chứng tranh chấp (POST /orders/:orderId/dispute/evidence)
   */
  async addDisputeEvidence(
    orderId: string,
    payload: {
      photos: Array<{ photoUrl: string; caption?: string; plantId?: string }>;
      note?: string;
    }
  ): Promise<any> {
    const response = await apiClient.post(`/orders/${orderId}/dispute/evidence`, payload);
    return response.data;
  },

  /**
   * Tạo đề nghị thương lượng tranh chấp (POST /orders/:orderId/dispute/offers)
   */
  async createDisputeOffer(
    orderId: string,
    payload: {
      refundAmount: string;
      compensationAmount: string;
      message?: string;
    }
  ): Promise<any> {
    const response = await apiClient.post(`/orders/${orderId}/dispute/offers`, payload);
    return response.data;
  },

  /**
   * Đồng ý một đề nghị thương lượng (POST /orders/:orderId/dispute/offers/:offerId/accept)
   */
  async acceptDisputeOffer(orderId: string, offerId: string): Promise<any> {
    const response = await apiClient.post(`/orders/${orderId}/dispute/offers/${offerId}/accept`, {});
    return response.data;
  },

  /**
   * Khách rút khiếu nại (POST /orders/:orderId/dispute/withdraw)
   */
  async withdrawDispute(orderId: string): Promise<any> {
    const response = await apiClient.post(`/orders/${orderId}/dispute/withdraw`, {});
    return response.data;
  },

  /**
   * Danh sách đề xuất add-on (dịch vụ thêm) của đơn (GET /orders/:orderId/addons)
   */
  async listAddons(orderId: string): Promise<AddonItem[]> {
    const response = await apiClient.get<AddonItem[]>(`/orders/${orderId}/addons`);
    return Array.isArray(response.data) ? response.data : [];
  },

  /**
   * Khách đồng ý hoặc từ chối đề xuất add-on (POST /orders/:orderId/addons/:addonId/respond)
   */
  async respondAddon(
    orderId: string,
    addonId: string,
    payload: { decision: 'ACCEPT' | 'REJECT'; note?: string }
  ): Promise<AddonItem> {
    const response = await apiClient.post<AddonItem>(
      `/orders/${orderId}/addons/${addonId}/respond`,
      payload
    );
    return response.data;
  },

  /**
   * Khách lấy VietQR thanh toán cho add-on (POST /orders/:orderId/addons/:addonId/payment/qr)
   */
  async getAddonPaymentQr(
    orderId: string,
    addonId: string
  ): Promise<AddonPaymentQrResponse> {
    const response = await apiClient.post<AddonPaymentQrResponse>(
      `/orders/${orderId}/addons/${addonId}/payment/qr`,
      {}
    );
    return response.data;
  },
};

export type AddonStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'PAID'
  | 'DONE'
  | 'REJECTED'
  | 'EXPIRED'
  | 'REFUNDED'; // vườn trả lại add-on bạn đã trả tiền → được hoàn giá + 6%

export interface AddonItem {
  id: string;
  orderId: string;
  addonCode: string;
  title: string;
  reason: string;
  photoUrls: string[];
  plant: { id: string; name: string | null } | null;
  price: string;
  customerFee: string;
  amountDue: string;
  status: AddonStatus;
  respondDueAt: string | null;
  decidedAt: string | null;
  customerNote: string | null;
  paymentDueAt: string | null;
  paidAt: string | null;
  doneAt: string | null;
  donePhotoUrls: string[] | null;
  doneNote: string | null;
  donePlantHealth?: 'GOOD' | 'AVERAGE' | 'POOR' | null;
  // EARLY_RETURN: khách bấm lấy cây về sớm khi đề xuất còn chờ đồng ý / chờ thanh toán (BE PR #94).
  expiredReason: 'NO_RESPONSE' | 'NOT_PAID' | 'ORDER_RETURNING' | 'ORDER_CANCELLED' | 'PLANT_REJECTED' | 'EARLY_RETURN' | null;
  expiredAt: string | null;
  refundedAt?: string | null;
  refundReason?: string | null;
  createdAt: string;
}

export interface AddonPaymentQrResponse {
  qrImageUrl: string;
  bankBin: string;
  bankAccountNumber: string;
  bankAccountName: string;
  amount: string;
  transferContent: string;
}

// Đúng mã BE (BE/src/orders/dispute-rules.ts).
export type DisputeStatus = 'NEGOTIATING' | 'ADMIN_REVIEW' | 'RESOLVED';
// AGREED hai bên đồng ý 1 đề nghị · WITHDRAWN khách rút · ADJUDICATED admin phân xử.
export type DisputeOutcome = 'AGREED' | 'WITHDRAWN' | 'ADJUDICATED';
// Kết luận admin cho từng cây: NOT_AT_FAULT vườn không lỗi · SERVICE_FAULT vườn lỗi, hoàn tiền công cây đó ·
// VALUE_LOST vườn lỗi và cây mất giá trị: hoàn tiền công + đền trọn mức đền.
export type DisputeVerdict = 'NOT_AT_FAULT' | 'SERVICE_FAULT' | 'VALUE_LOST';

export const DISPUTE_OUTCOME_LABELS: Record<DisputeOutcome, string> = {
  AGREED: 'Hai bên đã thống nhất',
  WITHDRAWN: 'Khách đã rút khiếu nại',
  ADJUDICATED: 'Ban quản trị đã phân xử',
};
export const DISPUTE_VERDICT_LABELS: Record<DisputeVerdict, string> = {
  NOT_AT_FAULT: 'Vườn không có lỗi',
  SERVICE_FAULT: 'Vườn có lỗi, hoàn tiền công cây này',
  VALUE_LOST: 'Cây mất giá trị, hoàn tiền công + đền trọn mức đền',
};

export interface DisputeEvidenceItem {
  id: string;
  plantId: string | null;
  photoUrl: string;
  caption: string | null;
  note: string | null;
  createdAt: string;
}

export interface DisputeOfferItem {
  id: string;
  proposedBy: 'CUSTOMER' | 'PROVIDER';
  refundAmount: string;
  compensationAmount: string;
  customerReceives: string;
  message: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'SUPERSEDED'; // BE không có REJECTED
  respondedAt: string | null;
  createdAt: string;
}

export interface DisputePlantItem {
  plantId: string;
  name: string | null;
  compensationCap: string | null;
  verdict: DisputeVerdict | null;
}

export interface DisputeDetail {
  id: string;
  orderId: string;
  status: DisputeStatus;
  outcome: DisputeOutcome | null;
  reason: string;
  description: string;
  openedAt: string;
  negotiationDueAt: string;
  escalatedAt: string | null;
  adminDueAt: string | null;
  resolvedAt: string | null;
  plants: DisputePlantItem[];
  evidence: {
    customer: DisputeEvidenceItem[];
    provider: DisputeEvidenceItem[];
  };
  handoverObjection: {
    note: string | null;
    photos: Array<{ photoUrl: string; caption: string | null; createdAt: string }>;
  } | null;
  offers: DisputeOfferItem[];
  caps: {
    refundCap: string;
    compensationCap: string;
  } | null;
  refundAmount: string | null;
  compensationAmount: string | null;
  customerReceives: string | null;
  declaredForfeitAmount?: string | null;
}

export type DisputeReason = 'MISMATCHED_PLANT' | 'DAMAGE' | 'PICKUP' | 'OTHER';

export interface OrderDisputeItem {
  id: string;
  serviceOrderId: string;
  openedByAccountId: string;
  status: 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED';
  reason: DisputeReason | string;
  description: string;
  evidence: Array<{ photoUrl: string; caption?: string }>;
  resolution: string | null;
  resolvedByAccountId: string | null;
  createdAt: string;
  updatedAt: string;
}

