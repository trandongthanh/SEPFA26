import type { CareEnvironment, CareTask, CommittedMetric, MonitoringCommitment, SuitableSpecies } from './care-plan';
import { api } from './api';
import type { CareReportItem } from './provider.api';

// ===== TypeScript Interfaces (khớp với BE entity + service response) =====

export interface AdminAccountInfo {
  id: string;
  email: string;
  fullName: string;
  role: 'CUSTOMER' | 'PROVIDER' | 'ADMIN';
  status: 'ACTIVE' | 'SUSPENDED' | 'PENDING';
  phone: string | null;
}

export interface AdminProviderItem {
  id: string;
  accountId: string;
  providerType: 'NURSERY' | 'EXPERT';
  displayName: string;
  bio: string | null;
  licenseInfo: string | null;
  portfolioUrl: string | null;
  verificationStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  verificationNote: string | null;
  ratingAvg: string | null;
  address: string | null;
  gpsLat: string | null;
  gpsLng: string | null;
  experience: string | null;
  specialties: string | null;
  serviceAreas: string | null;
  certificates: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankHolder: string | null;
  // Mã BIN 6 số của ngân hàng (không bắt buộc).
  bankBin: string | null;
  phone?: string | null;
  // Người đại diện — không thu số CCCD hay ảnh giấy tờ tuỳ thân.
  dateOfBirth: string | null;
  placeOfOrigin: string | null;
  businessLicenseUrl: string | null;
  cancelledOrderCount?: number;
  // Số đơn vườn trả cây trễ hạn (BE bộ quét cộng tối đa 1 lần/đơn). Chỉ admin thấy.
  lateReturnCount?: number;
  // Số kỳ báo cáo vườn bỏ lỡ (PR #108; GET /admin/providers và /admin/providers/:id). Chỉ admin thấy.
  missedReportCount?: number;
  // Số đơn Admin phán ≥ 1 cây vườn có lỗi trong tranh chấp (BE 0d061a8). Chỉ admin thấy.
  faultVerdictCount?: number;
  // Chỉ có ở GET /admin/providers (danh sách).
  canVerify?: boolean;
  account: AdminAccountInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminProviderDetailResponse {
  provider: AdminProviderItem;
  packages: AdminServicePackage[];
}

export interface AdminServicePackage {
  // Gói chi tiết (PR #108) — GET /admin/providers/packages trả nguyên cột; gói cũ = null.
  careSchedule?: CareTask[] | null;
  inclusions?: string[] | null;
  exclusions?: string[] | null;
  acceptanceConditions?: string[] | null;
  careEnvironment?: CareEnvironment | null;
  committedMetrics?: CommittedMetric[] | null;
  suitableSpecies?: SuitableSpecies[] | null;
  // Cam kết giám sát mỗi kỳ (0–5 mục); gói cũ = null.
  monitoringCommitments?: MonitoringCommitment[] | null;
  id: string;
  providerId: string;
  name: string;
  description: string | null;
  durationDays: number;
  reportFrequencyDays: number;
  maxPlants: number;
  basePrice: string;
  isActive: boolean;
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  rejectionReason?: string | null;
  createdAt: string;
}

// GET /admin/providers/packages — mỗi gói kèm hồ sơ nhà vườn (relation provider).
export interface AdminPackageWithProvider extends AdminServicePackage {
  provider: Pick<AdminProviderItem, 'id' | 'displayName' | 'verificationStatus'> | null;
}

// NOT_SUBMITTED: chưa làm eKYC · APPROVED: eKYC đạt · REJECTED: eKYC không đạt.
// PENDING chỉ còn ở dữ liệu cũ (hồ sơ tự khai trước khi chốt xác thực bằng eKYC).
export type CustomerVerificationStatus = 'NOT_SUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED';

// GET /customers/admin(/:id) — không còn số CCCD hay ảnh; danh tính lấy từ eKYC.
export interface AdminCustomerItem {
  id: string;
  accountId: string;
  // Địa chỉ thường trú (eKYC đọc từ thẻ).
  address: string | null;
  defaultPickupAddress: string | null;
  gpsLat: string | null;
  gpsLng: string | null;
  dateOfBirth: string | null;
  placeOfOrigin: string | null;
  verificationStatus: CustomerVerificationStatus;
  verificationNote: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankHolder: string | null;
  bankBin: string | null;
  lostDisputeCount: number;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  account: AdminAccountInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerifyDecisionPayload {
  decision: 'APPROVED' | 'REJECTED';
  note?: string;
}

export interface OrchidPriceSummary {
  species: string;
  unit: 'mature_plant' | 'branch' | 'seedling' | 'kilogram';
  observation_count: number;
  source_count: number;
  latest_price_vnd: number | null;
  lowest_price_vnd: number | null;
  highest_price_vnd: number | null;
  reference_price_vnd: number | null;
  confidence: string;
  latest_observed_date: string | null;
}

export interface OrchidPriceObservation {
  species: string;
  price_vnd: number;
  unit: 'mature_plant' | 'branch' | 'seedling' | 'kilogram';
  observed_date: string;
  source_name: string;
  source_url: string;
  source_type: string;
  note?: string;
}

export interface OrchidPriceReportView {
  id: string;
  status: 'RUNNING' | 'DRAFT' | 'APPROVED' | 'REJECTED' | 'FAILED';
  asOf: string;
  windowStart: string | null;
  windowEnd: string | null;
  method: string | null;
  report: { summaries?: OrchidPriceSummary[]; observations?: OrchidPriceObservation[]; excluded_observations?: OrchidPriceObservation[] } | null;
  fetchedSources: number;
  extractedCount: number;
  sourceErrors: Array<{ source_name?: string; source_url?: string; error?: string }>;
  aiJobId: string | null;
  createdAt: string;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export interface OrchidPriceSourceItem {
  id: string;
  name: string;
  url: string;
  sourceType: string;
  priceScope: string;
  defaultSpecies: string | null;
  enabled: boolean;
  createdAt: string;
}

// ===== Admin API Functions =====

export const adminApi = {
  // --- Provider ---
  listProviders: async () => {
    const res = await api.get<AdminProviderItem[]>('/api/v1/admin/providers');
    return res.data;
  },

  getProviderDetail: async (providerId: string) => {
    const res = await api.get<AdminProviderDetailResponse>(`/api/v1/admin/providers/${providerId}`);
    return res.data;
  },

  verifyProvider: async (providerId: string, payload: VerifyDecisionPayload) => {
    const res = await api.post(`/api/v1/admin/providers/${providerId}/verify`, payload);
    return res.data;
  },

  listAllPackages: async () => {
    const res = await api.get<AdminPackageWithProvider[]>('/api/v1/admin/providers/packages');
    return res.data;
  },

  verifyPackage: async (
    packageId: string,
    payload: { isActive?: boolean; decision?: 'APPROVED' | 'REJECTED'; note?: string },
  ) => {
    const res = await api.post(`/api/v1/admin/providers/packages/${packageId}/verify`, payload);
    return res.data;
  },

  // --- Customer ---
  listCustomers: async () => {
    const res = await api.get<AdminCustomerItem[]>('/api/v1/customers/admin');
    return res.data;
  },

  getCustomerDetail: async (customerId: string) => {
    const res = await api.get<AdminCustomerItem>(`/api/v1/customers/admin/${customerId}`);
    return res.data;
  },

  resetProviderPassword: async (providerId: string) => {
    const res = await api.post<{ tempPassword: string }>(
      `/api/v1/admin/providers/${providerId}/reset-password`,
    );
    return res.data;
  },

  deleteProvider: async (providerId: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/api/v1/admin/providers/${providerId}`,
    );
    return res.data;
  },

  // --- Bảng phí lấy cây (Shipping rates) ---
  listShippingRates: async () => {
    const res = await api.get<ShippingRate[]>('/api/v1/admin/shipping-rates');
    return res.data;
  },

  replaceShippingRates: async (rates: ShippingRateInput[]) => {
    const res = await api.put<ShippingRate[]>('/api/v1/admin/shipping-rates', { rates });
    return res.data;
  },

  // --- Bảng giá lan AI ---
  listOrchidPriceReports: async () => (await api.get<OrchidPriceReportView[]>('/api/v1/admin/orchid-price/reports')).data,
  getOrchidPriceReport: async (id: string) => (await api.get<OrchidPriceReportView>(`/api/v1/admin/orchid-price/reports/${id}`)).data,
  startOrchidPriceScan: async (payload: { asOf?: string; discoverSources?: boolean; discoveryLimitPerSpecies?: number } = {}) =>
    (await api.post<OrchidPriceReportView>('/api/v1/admin/orchid-price/reports/scans', payload)).data,
  decideOrchidPriceReport: async (id: string, payload: { decision: 'APPROVED' | 'REJECTED'; note?: string }) =>
    (await api.post<OrchidPriceReportView>(`/api/v1/admin/orchid-price/reports/${id}/decision`, payload)).data,
  listOrchidPriceSources: async () => (await api.get<OrchidPriceSourceItem[]>('/api/v1/admin/orchid-price/sources')).data,
  createOrchidPriceSource: async (payload: { name: string; url: string; sourceType?: string; priceScope?: string; defaultSpecies?: string }) =>
    (await api.post<OrchidPriceSourceItem>('/api/v1/admin/orchid-price/sources', payload)).data,
  updateOrchidPriceSource: async (id: string, payload: { name: string; url: string; sourceType?: string; priceScope?: string; defaultSpecies?: string; enabled?: boolean }) =>
    (await api.patch<OrchidPriceSourceItem>(`/api/v1/admin/orchid-price/sources/${id}`, payload)).data,
  deleteOrchidPriceSource: async (id: string) => api.delete(`/api/v1/admin/orchid-price/sources/${id}`),

  // --- Bằng chứng của đơn: báo cáo chăm sóc + add-on (admin được xem mọi đơn) ---
  // BE trả { data, total, page, limit }; xem theo 1 đơn thì xếp kỳ 1→n. limit 50 (tối đa của BE) đủ mọi kỳ của một đơn.
  listOrderCareReports: async (serviceOrderId: string): Promise<CareReportItem[]> => {
    const res = await api.get<{ data?: CareReportItem[] }>('/api/v1/care-reports', {
      params: { serviceOrderId, limit: 50 },
    });
    return Array.isArray(res.data?.data) ? res.data.data : [];
  },

  listOrderAddons: async (orderId: string) => {
    const res = await api.get<OrderAddonItem[]>(`/api/v1/orders/${orderId}/addons`);
    return res.data;
  },

  // --- Tranh chấp (Disputes) ---
  listDisputes: async (params?: {
    status?: DisputeStatus;
    page?: number;
    limit?: number;
  }) => {
    const res = await api.get<DisputeListResponse>('/api/v1/admin/disputes', { params });
    return res.data;
  },

  getDispute: async (disputeId: string) => {
    const res = await api.get<AdminDisputeDetail>(`/api/v1/admin/disputes/${disputeId}`);
    return res.data;
  },

  resolveDispute: async (disputeId: string, payload: ResolveDisputePayload) => {
    const res = await api.post<ResolveDisputeResult>(
      `/api/v1/admin/disputes/${disputeId}/resolve`,
      payload,
    );
    return res.data;
  },

  // --- Giải ngân cho nhà vườn (Disbursements) ---
  listDisbursements: async (params?: {
    status?: DisbursementStatus;
    page?: number;
    limit?: number;
  }) => {
    const res = await api.get<DisbursementListResponse>('/api/v1/admin/disbursements', {
      params,
    });
    return res.data;
  },

  // --- Tiền chưa khớp ---
  listUnmatchedTransactions: async (params?: { status?: 'OPEN' | 'RESOLVED'; page?: number; limit?: number }) => {
    const res = await api.get<{ data: UnmatchedTransactionItem[]; total: number; page: number; limit: number }>(
      '/api/v1/admin/unmatched-transactions',
      { params },
    );
    return res.data;
  },

  refundUnmatchedTransaction: async (id: string, payload: RefundUnmatchedPayload) => {
    const res = await api.post<UnmatchedTransactionItem>(
      `/api/v1/admin/unmatched-transactions/${id}/refund`,
      payload,
    );
    return res.data;
  },

  // --- Xét "khách bỏ cây" (BE admin-orders.controller) ---
  listAbandonReviews: async (params?: { page?: number; limit?: number }) => {
    const res = await api.get<AbandonReviewListResponse>('/api/v1/admin/orders/abandon-reviews', {
      params,
    });
    return res.data;
  },

  getAbandonReview: async (orderId: string) => {
    const res = await api.get<AbandonReviewDetail>(`/api/v1/admin/orders/${orderId}/abandon-review`);
    return res.data;
  },

  abandonOrder: async (orderId: string, note: string) => {
    const res = await api.post<AbandonOrderResult>(`/api/v1/admin/orders/${orderId}/abandon`, { note });
    return res.data;
  },

  markDisbursementPaid: async (
    id: string,
    payload: { transferCode: string; note?: string; receiptUrl?: string },
  ) => {
    const res = await api.post<DisbursementItem>(
      `/api/v1/admin/disbursements/${id}/mark-paid`,
      payload,
    );
    return res.data;
  },
};

export type DisbursementStatus = 'PENDING' | 'PAID' | 'CANCELLED';

// Loại lệnh chi BE tạo khi đơn kết thúc (payments/settle-order.ts).
export type DisbursementType =
  | 'PAYOUT' // tiền công còn lại → vườn
  | 'SECURITY_RETURN' // trả lại tiền bảo đảm → vườn
  | 'DECLARED_FORFEIT' // tiền bảo đảm khai giá của khách → vườn (khách khiếu nại sai)
  | 'REFUND' // hoàn tiền công + 6% → khách
  | 'COMPENSATION' // đền giá trị cây → khách
  | 'DECLARED_RETURN' // trả lại tiền bảo đảm khai giá → khách
  | 'OVERPAY_RETURN' // thối tiền chuyển dư → khách (tiền đơn/add-on) hoặc vườn (tiền bảo đảm), chi ngay
  | 'UNMATCHED_REFUND'; // admin hoàn một khoản tiền chưa khớp đơn nào, chi ngay

// OTHER = không gắn khách/vườn (UNMATCHED_REFUND về tài khoản admin nhập tay).
export type DisbursementRecipient = 'CUSTOMER' | 'PROVIDER' | 'OTHER';

export interface DisbursementItem {
  id: string;
  // Null với UNMATCHED_REFUND của khoản tiền không gắn đơn nào.
  orderId: string | null;
  orderCode: string | null;
  // Khoản tiền chưa khớp sinh ra lệnh này (chỉ UNMATCHED_REFUND).
  sourceTransactionId?: string | null;
  recipient: DisbursementRecipient;
  // Tên người nhận đúng bên: tên vườn hoặc họ tên khách.
  recipientName: string | null;
  customerId: string | null;
  // Lệnh của khách thì providerId / providerName là null.
  providerId: string | null;
  providerName: string | null;
  type: DisbursementType;
  amount: string | number;
  eligibleAt: string;
  isEligible: boolean;
  status: DisbursementStatus;
  bank: {
    bankName: string;
    bankAccount: string;
    bankHolder: string;
    bankBin: string | null;
  } | null;
  // Ảnh VietQR để admin quét chuyển khoản (chỉ có khi PENDING và có bankBin).
  qrImageUrl?: string | null;
  // Mã lệnh chi riêng (GIAINGAN + 8 hex) và nội dung CK chuẩn để webhook SePay tiền ra tự xác nhận.
  payoutCode?: string | null;
  transferContent?: string | null;
  paidSource?: 'BANK' | 'ADMIN' | null;
  transferCode: string | null;
  paidAt: string | null;
  note: string | null;
  receiptUrl?: string | null;
  // PICKUP_FEE_COMPLAINT = khách đang khiếu nại phí lấy cây, chưa chuyển được dù đã tới hạn.
  holdReason?: 'PICKUP_FEE_COMPLAINT' | null;
}

// ===== Tiền chưa khớp — khớp BE payments/unmatched-transactions.service toView =====
// Tiền đã vào tài khoản LanCare nhưng không ghi được vào đơn nào. Admin hoàn → BE tạo lệnh chi UNMATCHED_REFUND.

export type UnmatchedReason =
  | 'NO_CODE' // nội dung chuyển khoản không có mã
  | 'CODE_NOT_FOUND' // có mã nhưng không khớp đơn / add-on / tiền bảo đảm nào
  | 'ORDER_NOT_AWAITING_PAYMENT' // đơn không còn chờ thanh toán (đã trả / đã huỷ)
  | 'PAYMENT_DEADLINE_PASSED' // tiền về sau hạn thanh toán
  | 'INSUFFICIENT_AMOUNT' // chuyển thiếu tiền đơn
  | 'ADDON_NOT_PAYABLE' // add-on quá hạn trả / đã trả / đã đóng
  | 'ADDON_INSUFFICIENT' // chuyển thiếu tiền add-on
  | 'DEPOSIT_NOT_PENDING' // tiền bảo đảm của vườn: khoản đã nộp / đã huỷ
  | 'DEPOSIT_EXPIRED' // tiền bảo đảm về trễ
  | 'DEPOSIT_INSUFFICIENT' // nộp thiếu tiền bảo đảm
  | 'LEGACY_UNKNOWN'; // dòng cũ từ trước khi BE lưu lý do

export interface BankInfo {
  bankName: string;
  bankAccount: string;
  bankHolder: string;
  bankBin: string | null;
}

export interface UnmatchedTransactionItem {
  id: string;
  sepayTxnId: string | null;
  amount: string;
  transferContent: string | null;
  receivedAt: string;
  reason: UnmatchedReason;
  order: { id: string; orderCode: string } | null;
  // Người BE đoán là người chuyển (tiền bảo đảm → vườn, còn lại → khách). Null khi không gắn được đơn.
  suggestedRecipient: {
    type: 'CUSTOMER' | 'PROVIDER';
    id: string;
    name: string | null;
    bank: BankInfo | null; // null = hồ sơ chưa khai đủ tài khoản
  } | null;
  // Đã hoàn: lệnh chi nào, ai bấm, lúc nào, ghi chú.
  resolution: {
    disbursementId: string;
    disbursementStatus: DisbursementStatus | null;
    resolvedBy: string | null;
    resolvedAt: string | null;
    note: string | null;
  } | null;
}

export interface RefundUnmatchedPayload {
  // Bỏ trống cả 3 = dùng tài khoản gợi ý. Nhập thì phải đủ 3 trường.
  bankName?: string;
  bankAccount?: string;
  bankHolder?: string;
  bankBin?: string;
  // Bắt buộc khi không gắn đơn hoặc khi đổi sang tài khoản khác tài khoản gợi ý.
  note?: string;
  // Phiếu báo đã chuyển tiền đi kèm (phải đang mở) → BE chuyển phiếu sang RESOLVED.
  claimId?: string;
}

export interface DisbursementListResponse {
  data: DisbursementItem[];
  total: number;
  page: number;
  limit: number;
}

// ===== Tranh chấp (Disputes) — khớp BE disputes.service listForAdmin / getForAdmin / resolve =====

export type DisputeStatus = 'NEGOTIATING' | 'ADMIN_REVIEW' | 'RESOLVED';
export type DisputeOutcome = 'AGREED' | 'WITHDRAWN' | 'ADJUDICATED';
export type DisputeVerdict = 'NOT_AT_FAULT' | 'SERVICE_FAULT' | 'VALUE_LOST';
export type DisputeParty = 'CUSTOMER' | 'PROVIDER';

export interface DisputeListItem {
  id: string;
  orderId: string;
  orderCode: string;
  status: DisputeStatus;
  outcome: DisputeOutcome | null;
  reason: string;
  openedAt: string;
  negotiationDueAt: string;
  escalatedAt: string | null;
  adminDueAt: string | null;
  resolvedAt: string | null;
  refundAmount: string | null;
  compensationAmount: string | null;
  isOverdue: boolean;
}

export interface DisputeListResponse {
  data: DisputeListItem[];
  total: number;
  page: number;
  limit: number;
}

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
  proposedBy: DisputeParty;
  refundAmount: string;
  compensationAmount: string;
  customerReceives: string;
  message: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'SUPERSEDED';
  respondedAt: string | null;
  createdAt: string;
}

export interface DisputeHandoverView {
  status: string;
  customerConfirmDueAt: string | null;
  confirmedAt: string | null;
  assessments: {
    id: string;
    plantId: string | null;
    checklist: Record<string, unknown>;
    note: string | null;
    assessedAt: string;
    photos: { photoUrl: string; caption: string | null }[];
  }[];
}

// Khối `labor` — lịch ô (cây, ngày) của đơn (BE early-return-view LaborView).
export interface LaborGap {
  fromDay: number;
  toDay: number;
  // MISSED_REPORT = vườn bỏ báo cáo kỳ (mọi cây) · CARE_FEEDBACK_FAULT = phản ánh thành lỗi vườn (đúng cây).
  reason: 'MISSED_REPORT' | 'CARE_FEEDBACK_FAULT';
  periodIndex: number;
  feedbackId: string | null;
}

export interface LaborPlant {
  plantId: string;
  paidDays: number;
  unpaidDays: number;
  usedAmount: string;
  gaps: LaborGap[];
}

export interface LaborView {
  usedDays: number;
  durationDays: number;
  plantCount: number;
  paidPlantDays: number;
  totalPlantDays: number;
  usedAmount: string;
  autoRefund: string;
  pickupFeeToCustomer: boolean;
  plants: LaborPlant[];
}

// Khối "khách lấy cây về sớm" BE trả trong chi tiết tranh chấp (disputes.service getDetail).
export interface DisputeEarlyReturn {
  serviceEndAt: string;
  usedDays: number;
  durationDays: number;
  usedAmount: string;
  // Số trung bình BE chỉ giữ cho app cũ — KHÔNG dùng để hoàn (hoàn theo labor.plants[].usedAmount).
  refundPerPlant: string;
  // Chấm dứt do vườn bỏ báo cáo kỳ (BE f7549c2): ngày bị trừ (lấy sớm thường 0) và ngày được trả công.
  missedDays?: number;
  paidDays?: number;
}

export interface AdminDisputeDetail {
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
  isOverdue: boolean;
  plants: {
    plantId: string;
    name: string | null;
    compensationCap: string | null;
    verdict: DisputeVerdict | null;
  }[];
  evidence: { customer: DisputeEvidenceItem[]; provider: DisputeEvidenceItem[] };
  handoverObjection: {
    note: string | null;
    photos: { photoUrl: string; caption: string | null; createdAt: string }[];
  } | null;
  offers: DisputeOfferItem[];
  caps: { refundCap: string; compensationCap: string } | null;
  refundAmount: string | null;
  compensationAmount: string | null;
  customerReceives: string | null;
  // Tiền bảo đảm khai giá của khách chuyển sang vườn (admin phán vườn không lỗi); chưa xong → null, không có → "0".
  declaredForfeitAmount?: string | null;
  resolvedByAccountId: string | null;
  resolutionNote: string | null;
  order: {
    id: string;
    orderCode: string;
    status: string;
    basePrice: string | null;
    finalTotal: string | null;
    pickupFee: string | null;
    careStartedAt: string | null;
    careDueAt: string | null;
    // null = đơn không dừng sớm. Có giá trị = khách lấy cây về sớm (số ngày, tiền công vườn được tính).
    // Tiền hoàn mỗi cây lỗi đọc ở `labor`, không ở đây. Phần công chưa dùng hệ thống tự hoàn riêng lúc chia tiền.
    earlyReturn?: DisputeEarlyReturn | null;
    // Còn dòng phản ánh báo cáo kỳ chờ vườn / chờ Admin → labor, earlyReturn, caps tính như dòng đó là lỗi;
    // phân xử lúc này bị 409 CARE_FEEDBACK_PENDING.
    pendingFeedback?: boolean;
    // Lịch ô (cây, ngày) của đơn (BE 0d061a8): mỗi cây lỗi hoàn labor.plants[].usedAmount của chính cây đó.
    labor?: LaborView | null;
  };
  customer: { id: string; fullName: string | null; lostDisputeCount: number };
  provider: { id: string; displayName: string | null };
  orderPlants: {
    plantId: string;
    name: string;
    speciesName: string | null;
    isValueDeclared: boolean;
    declaredValue: string | null;
    compensationCap: string | null;
    handoverDecision: 'ACCEPT' | 'ACCEPT_HIGH_RISK' | 'REJECT' | null;
    isHighRisk: boolean;
  }[];
  handoverIn: DisputeHandoverView | null;
  handoverOut: DisputeHandoverView | null;
  careReports: {
    submittedCount: number;
    reports: {
      id: string;
      periodIndex: number;
      periodStart: string;
      periodEnd: string;
      submittedAt: string | null;
    }[];
  };
}

export interface ResolveDisputePayload {
  plants: { plantId: string; verdict: DisputeVerdict }[];
  note: string;
}

export interface ResolveDisputeResult {
  status: DisputeStatus;
  outcome: DisputeOutcome | null;
  refundAmount: string | null;
  compensationAmount: string | null;
  // Tiền bảo đảm khai giá của khách chuyển sang vườn (cây phán NOT_AT_FAULT có khai giá); không có → "0".
  declaredForfeitAmount: string | null;
}

// ===== Xét "khách bỏ cây" — khớp BE order-abandon.service.ts =====
// Đơn vào danh sách khi khách vắng 2 lần, hoặc vắng 1 lần mà quá 48 giờ chưa chọn giờ giao lại.

export interface AbandonReviewItem {
  orderId: string;
  orderCode: string;
  isEarlyReturn: boolean;
  customer: { fullName: string | null; phone: string | null };
  provider: { displayName: string | null };
  absentCount: number;
  absentReportedAt: string | null;
  redeliveryAt: string | null;
  abandonReviewAt: string;
  canAbandon: boolean;
}

export interface AbandonReviewListResponse {
  data: AbandonReviewItem[];
  total: number;
  page: number;
  limit: number;
}

export interface AbandonAbsence {
  handoverId: string;
  // Lúc vườn báo vắng (ảnh vắng sớm nhất của phiên).
  reportedAt: string;
  note: string | null;
  photos: {
    photoUrl: string;
    gpsLat: string | null;
    gpsLng: string | null;
    // Khoảng cách tới địa chỉ khách (m); null = ảnh không có GPS.
    distanceM: number | null;
  }[];
}

export interface AbandonReviewDetail {
  order: {
    id: string;
    orderCode: string;
    status: string;
    isEarlyReturn: boolean;
    plantCount: number;
    durationDays: number;
    pickupAddress: string | null;
    careStartedAt: string | null;
    careDueAt: string | null;
    serviceEndAt: string | null;
    abandonReviewAt: string | null;
    abandonedAt: string | null;
    abandonNote: string | null;
    plantHoldUntil: string | null;
    plantsCollectedAt: string | null;
  };
  customer: { id: string; fullName: string | null; phone: string | null };
  provider: { id: string; displayName: string | null; phone: string | null };
  absences: AbandonAbsence[];
  redeliveryAt: string | null;
  returnSchedule: {
    returnDueAt: string | null;
    isLate: boolean;
    lateAt: string | null;
    absentCount: number;
    absentReportedAt: string | null;
    rescheduleDeadline: string | null;
    redeliveryAt: string | null;
    awaitingAdmin: boolean;
  } | null;
  // null = đơn không còn tiền chờ chia (đã COMPLETED) hoặc sổ lệch.
  settlementPreview: {
    customerReceives: string;
    providerReceives: string;
    platformFee: string;
    declaredDepositReturned: string;
    securityDepositReturned: string;
    // Còn phản ánh báo cáo kỳ chờ phán → chốt bỏ cây bị 409 CARE_FEEDBACK_PENDING; số trên tính như "không lỗi".
    pendingFeedback: boolean;
  } | null;
  canAbandon: boolean;
}

export interface AbandonOrderResult {
  orderId: string;
  status: string;
  abandonedAt: string;
  plantHoldUntil: string;
}

// ===== Bảng phí lấy cây — khớp BE ShippingRate entity / ReplaceShippingRatesDto =====
// Số trả về là string (numeric/bigint của Postgres); gửi lên là number.

export interface ShippingRate {
  id: string;
  minKm: string;
  maxKm: string | null;
  baseFee: string;
  perKmFee: string;
  billingUnitKm: string | null;
  isActive: boolean;
}

export interface ShippingRateInput {
  minKm: number;
  maxKm: number | null;
  baseFee: number;
  perKmFee: number;
  billingUnitKm: number | null;
  isActive?: boolean;
}

// ===== Add-on của đơn — GET /orders/:orderId/addons (khớp BE addons.service toViews) =====

export type AddonStatus = 'PENDING' | 'ACCEPTED' | 'PAID' | 'DONE' | 'REJECTED' | 'EXPIRED' | 'REFUNDED';

export interface OrderAddonItem {
  id: string;
  orderId: string;
  addonCode: string;
  title: string;
  reason: string | null;
  photoUrls: string[] | null;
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
  donePlantHealth: 'GOOD' | 'AVERAGE' | 'POOR' | null;
  expiredReason: 'NO_RESPONSE' | 'NOT_PAID' | 'ORDER_RETURNING' | null;
  expiredAt: string | null;
  refundedAt?: string | null;
  refundReason?: string | null;
  createdAt: string;
}
