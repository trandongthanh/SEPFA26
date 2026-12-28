'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  AppstoreAddOutlined,
  ArrowLeftOutlined,
  AuditOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  StopOutlined,
  CloseCircleOutlined,
  ContainerOutlined,
  CopyOutlined,
  DollarOutlined,
  EnvironmentOutlined,
  ExclamationCircleOutlined,
  FileDoneOutlined,
  FileProtectOutlined,
  FileTextOutlined,
  FormOutlined,
  PictureOutlined,
  PrinterOutlined,
  ToolOutlined,
  UploadOutlined,
  UserOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import { Avatar, Button, Checkbox, Image, Input, Modal, Select, Spin, Tag, message } from 'antd';
import { useAuthStore } from '@/lib/auth.store';
import {
  AddonItem,
  AddonStatus,
  DisputeDetail,
  ProviderProfileResponse,
  providerApi,
} from '@/lib/provider.api';
import { videoCallApi } from '@/lib/video-call.api';
import ProviderHeader from '../../components/ProviderHeader';
import ProviderSidebar from '../../components/ProviderSidebar';
import HandoverCancelModal, { canCancelHandover } from '../../components/HandoverCancelModal';
import HandoverAssessModal from '../../components/HandoverAssessModal';
import OrderDeadline from '../../components/OrderDeadline';
import NextActionCard from '../../components/NextActionCard';
import CancelledOrderInfo from '../../components/CancelledOrderInfo';
import ReturnCancelPanel from '../../components/ReturnCancelPanel';
import { PlantHealthPicker, PlantHealthTag } from '../../components/PlantHealth';
import ReturnPayoutPreview from '../../components/ReturnPayoutPreview';
import ProviderPayoutStatus, { ProviderEarlyPayouts } from '../../components/ProviderPayoutStatus';
import ReturnSchedulePanel, {
  isAddonBlockedByReturn,
  addonBlockedReason,
  returnStartBlockedReason,
} from '../../components/ReturnSchedulePanel';
import EarlyReturnInfo from '../../components/EarlyReturnInfo';
import CareFeedbackPanel from '../../components/CareFeedbackPanel';
import ContractDocument from '../../components/ContractDocument';
import OrderCarePlan from '../../components/OrderCarePlan';
import AbandonedOrderInfo from '../../components/AbandonedOrderInfo';
import { getApiErrorCode } from '@/lib/api';

// Khách đã bấm lấy cây về sớm / vườn đã báo khách vắng → BE chặn đề xuất add-on (409 ADDON_BLOCKED_RETURNING).
const isAddonBlocked = isAddonBlockedByReturn;
import OrderCancelModal, { PROVIDER_CANCELLABLE_STATUSES } from '../../components/OrderCancelModal';
import RefundAddonModal from '../../components/RefundAddonModal';
import PaymentClaimsModal from '../../components/PaymentClaimsModal';
import { useReadToEnd } from '../../components/useReadToEnd';
import { useOrderLiveRefresh } from '@/lib/useOrderLiveRefresh';
import dayjs from 'dayjs';

// Phiếu chấm lúc nhận cây (BE c123795): mức Lá / Thân / Rễ và bộ phận ghi trên cờ rủi ro.
const PART_CONDITION_LABEL: Record<string, string> = { GOOD: 'Tốt', NORMAL: 'Bình thường', POOR: 'Xấu' };
const RISK_PART_LABEL: Record<string, string> = { LEAF: 'Lá', STEM: 'Thân', ROOT: 'Rễ' };

const CALL_ELIGIBLE_STATUSES = new Set([
  'PENDING_PROVIDER',
  'AGREEMENT_PENDING',
  'AWAITING_PAYMENT',
  'PAID',
  'HANDOVER_IN_PROGRESS',
  'HANDOVER_AWAITING_CONFIRM',
  'IN_CARE',
  'RETURN_IN_PROGRESS',
  'RETURN_AWAITING_CONFIRM',
  'COMPLETED',
  'DISPUTED',
]);

export default function ProviderOrderDetailPage() {
  const router = useRouter();
  const params = useParams();
  const orderId = params?.id as string;

  const [mounted, setMounted] = useState(false);
  const [profile, setProfile] = useState<ProviderProfileResponse | null>(null);
  const [order, setOrder] = useState<any | null>(null);
  const [cancelHandoverOpen, setCancelHandoverOpen] = useState(false);
  const [cancelOrderOpen, setCancelOrderOpen] = useState(false);
  // Hộp "Trả cây" có 2 chế độ chuyển tại chỗ (không mở hộp thoại chồng lên): ghi nhận tình trạng / không giao được cây.
  const [returnView, setReturnView] = useState<'record' | 'cancel'>('record');
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  // Đơn đang mở hộp thẩm định & bàn giao nhận cây (components/HandoverAssessModal).
  const [handoverOrderId, setHandoverOrderId] = useState<string | null>(null);
  const [videoCallLoading, setVideoCallLoading] = useState(false);

  // Addons state
  const [addons, setAddons] = useState<AddonItem[]>([]);
  // Add-on đang mở hộp thoại "Trả lại tiền" (null = đóng).
  const [refundAddon, setRefundAddon] = useState<AddonItem | null>(null);
  const [paymentClaimsModalOpen, setPaymentClaimsModalOpen] = useState(false);
  const [addonsLoading, setAddonsLoading] = useState(false);

  // State for Addon Proposal Modal
  const [addonModalOpen, setAddonModalOpen] = useState(false);
  const [addonTitle, setAddonTitle] = useState('');
  const [addonReason, setAddonReason] = useState('');
  const [addonPrice, setAddonPrice] = useState('');
  const [addonPlantId, setAddonPlantId] = useState<string | undefined>(undefined);
  const [addonPhotoUrls, setAddonPhotoUrls] = useState<string[]>([]);
  const [addonUploading, setAddonUploading] = useState(false);
  const [addonSubmitting, setAddonSubmitting] = useState(false);

  // State for Complete Addon Modal
  const [completeModalOpen, setCompleteModalOpen] = useState(false);
  const [selectedAddonForComplete, setSelectedAddonForComplete] = useState<AddonItem | null>(null);
  const [completePhotoUrls, setCompletePhotoUrls] = useState<string[]>([]);
  const [completeNote, setCompleteNote] = useState('');
  const [completePlantHealth, setCompletePlantHealth] = useState<'GOOD' | 'AVERAGE' | 'POOR'>('GOOD');
  const [completeUploading, setCompleteUploading] = useState(false);
  const [completeSubmitting, setCompleteSubmitting] = useState(false);

  // State for Contract Modal
  const [contractModalOpen, setContractModalOpen] = useState(false);
  const [contractLoading, setContractLoading] = useState(false);
  const [contractData, setContractData] = useState<any | null>(null);
  const [signingContract, setSigningContract] = useState(false);
  const [confirmSignChecked, setConfirmSignChecked] = useState(false);
  // Phải lướt hết hợp đồng mới được tick đồng ý / bấm ký; mở lại hoặc tải xong thì đặt lại.
  const contractRead = useReadToEnd(`${contractModalOpen}-${contractLoading}`);

  // State for Return Handover Modal
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [returnLoading, setReturnLoading] = useState(false);
  const [returnPlantForms, setReturnPlantForms] = useState<
    Record<
      string,
      {
        leafCondition: string;
        rootCondition: string;
        hasPest: boolean;
        note: string;
        photoUrls: string[];
        saved?: boolean;
      }
    >
  >({});
  const [savingReturnPlantId, setSavingReturnPlantId] = useState<string | null>(null);
  const [uploadingReturnPlantId, setUploadingReturnPlantId] = useState<string | null>(null);
  const [completingReturn, setCompletingReturn] = useState(false);

  // State for Security Deposit Modal (Nhà vườn nộp tiền bảo lãnh)
  const [depositModalOpen, setDepositModalOpen] = useState(false);
  const [depositLoading, setDepositLoading] = useState(false);
  const [depositQrData, setDepositQrData] = useState<any | null>(null);

  const handleOpenDepositModal = async () => {
    if (!order) return;
    setDepositQrData(null);
    setDepositModalOpen(true);
    setDepositLoading(true);
    try {
      const data = await providerApi.getSecurityDepositQr(order.id);
      setDepositQrData(data);
    } catch (err: any) {
      setDepositQrData(null);
      setDepositModalOpen(false);
      const msg = err?.response?.data?.message || 'Không thể lấy mã QR nộp tiền bảo lãnh lúc này.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
      await loadData();
    } finally {
      setDepositLoading(false);
    }
  };

  // Dispute Room state
  const [disputeModalOpen, setDisputeModalOpen] = useState(false);
  const [disputeDetail, setDisputeDetail] = useState<DisputeDetail | null>(null);
  const [disputeLoading, setDisputeLoading] = useState(false);
  const [disputeEvidenceUploading, setDisputeEvidenceUploading] = useState(false);
  const [disputeOfferSubmitting, setDisputeOfferSubmitting] = useState(false);
  const [disputeOfferRefund, setDisputeOfferRefund] = useState('');
  const [disputeOfferCompensation, setDisputeOfferCompensation] = useState('');
  const [disputeOfferMessage, setDisputeOfferMessage] = useState('');
  const [acceptingOfferId, setAcceptingOfferId] = useState<string | null>(null);

  const handleOpenDisputeModal = async () => {
    if (!order) return;
    setDisputeModalOpen(true);
    setDisputeOfferRefund('');
    setDisputeOfferCompensation('');
    setDisputeOfferMessage('');
    setDisputeLoading(true);
    try {
      const data = await providerApi.getDispute(order.id);
      setDisputeDetail(data);
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không thể tải hồ sơ tranh chấp.');
      setDisputeDetail(null);
    } finally {
      setDisputeLoading(false);
    }
  };

  const handleUploadProviderEvidence = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !order) return;
    setDisputeEvidenceUploading(true);
    try {
      const uploaded = await providerApi.uploadDocument(file);
      await providerApi.addDisputeEvidence(order.id, {
        photos: [{ photoUrl: uploaded.url }],
      });
      message.success('Đã nộp thêm ảnh bằng chứng.');
      const data = await providerApi.getDispute(order.id);
      setDisputeDetail(data);
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không thể nộp ảnh bằng chứng.');
    } finally {
      setDisputeEvidenceUploading(false);
    }
  };

  const handleSubmitOffer = async () => {
    if (!order || !disputeDetail) return;
    const refNum = parseInt(disputeOfferRefund || '0', 10);
    const compNum = parseInt(disputeOfferCompensation || '0', 10);
    if (isNaN(refNum) || isNaN(compNum) || (refNum === 0 && compNum === 0)) {
      message.warning('Vui lòng nhập số tiền hoàn công hoặc bồi thường lớn hơn 0.');
      return;
    }
    if (disputeDetail.caps) {
      const maxRef = parseInt(disputeDetail.caps.refundCap, 10);
      const maxComp = parseInt(disputeDetail.caps.compensationCap, 10);
      if (refNum > maxRef) {
        message.warning(`Tiền hoàn công không được vượt trần ${maxRef.toLocaleString('vi-VN')} VNĐ.`);
        return;
      }
      if (compNum > maxComp) {
        message.warning(`Tiền bồi thường không được vượt trần ${maxComp.toLocaleString('vi-VN')} VNĐ.`);
        return;
      }
    }
    setDisputeOfferSubmitting(true);
    try {
      await providerApi.createDisputeOffer(order.id, {
        refundAmount: refNum.toString(),
        compensationAmount: compNum.toString(),
        message: disputeOfferMessage.trim() || undefined,
      });
      message.success('Đã gửi đề xuất thương lượng mới.');
      setDisputeOfferRefund('');
      setDisputeOfferCompensation('');
      setDisputeOfferMessage('');
      const data = await providerApi.getDispute(order.id);
      setDisputeDetail(data);
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Gửi đề xuất thương lượng thất bại.');
    } finally {
      setDisputeOfferSubmitting(false);
    }
  };

  const handleAcceptOffer = async (offerId: string) => {
    if (!order) return;
    setAcceptingOfferId(offerId);
    try {
      await providerApi.acceptDisputeOffer(order.id, offerId);
      message.success('Đã chấp nhận đề xuất thương lượng. Tranh chấp đã được giải quyết!');
      const data = await providerApi.getDispute(order.id);
      setDisputeDetail(data);
      loadData();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Chấp nhận đề xuất thất bại.');
    } finally {
      setAcceptingOfferId(null);
    }
  };

  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Chỉ kiểm tra đăng nhập sau khi mount (store đã đọc xong localStorage) — giống trang danh sách đơn.
  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated) {
      router.replace('/auth/login');
    }
  }, [mounted, isAuthenticated, router]);

  // silent = tải lại ngầm (sau thao tác / khi socket báo đơn đổi), không che cả trang bằng vòng xoay.
  const loadData = async (silent = false) => {
    if (!orderId) return;
    if (!silent) setLoading(true);
    setAddonsLoading(true);
    try {
      const [profData, orderData, addonList] = await Promise.all([
        providerApi.getProfile().catch(() => null),
        providerApi.getOrderDetail(orderId),
        providerApi.listAddons(orderId).catch(() => []),
      ]);
      setProfile(profData);
      setOrder(orderData);
      setAddons(addonList || []);
    } catch (err: any) {
      message.error('Không thể tải chi tiết đơn hàng.');
      router.push('/provider/orders');
    } finally {
      setLoading(false);
      setAddonsLoading(false);
    }
  };

  useEffect(() => {
    if (mounted && isAuthenticated && orderId) {
      loadData();
    }
  }, [mounted, isAuthenticated, orderId]);

  // Đơn này đổi trạng thái (socket / quá hạn / quay lại tab) → tải lại ngầm, không cần F5.
  useOrderLiveRefresh(orderId, () => loadData(true), mounted && isAuthenticated && !!orderId);

  const handleRespondOrder = async (action: 'ACCEPT' | 'REJECT') => {
    if (!order) return;
    setActionLoading(action);
    try {
      await providerApi.respondNegotiation(order.id, action);
      message.success(action === 'ACCEPT' ? 'Đã chấp nhận đơn hàng!' : 'Đã từ chối đơn hàng.');
      await loadData();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Thao tác thất bại.');
    } finally {
      setActionLoading(null);
    }
  };

  // Bắt đầu phiên bàn giao (PAID → HANDOVER_IN_PROGRESS) rồi mở luôn hộp thẩm định.
  const handleStartHandover = async () => {
    if (!order) return;
    setActionLoading('START_HANDOVER');
    try {
      await providerApi.startHandover(order.id);
      message.success('Đã mở phiên tiếp nhận bàn giao cây! Vui lòng tiến hành thẩm định từng cây.');
      await loadData(true);
      setHandoverOrderId(order.id);
    } catch (err: any) {
      const raw = err?.response?.data?.message || err?.message || 'Không thể bắt đầu bàn giao.';
      const text = Array.isArray(raw) ? raw.join(', ') : String(raw);
      if (getApiErrorCode(err) === 'INVALID_STATE_TRANSITION') {
        message.warning('Trạng thái đơn hàng vừa thay đổi. Đang làm mới...');
        loadData(true);
      } else {
        message.error(text);
      }
    } finally {
      setActionLoading(null);
    }
  };

  const handleStartVideoCall = async () => {
    if (!order) return;
    setVideoCallLoading(true);
    try {
      const session = await videoCallApi.createCall(order.id);
      const callId = session.call.id;
      const callType = session.stream?.callType || 'default';
      if (typeof window !== 'undefined') {
        sessionStorage.setItem(`lancare_call_session_${callId}`, JSON.stringify(session));
      }
      router.push(`/calls/${callType}/${callId}`);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể bắt đầu cuộc gọi.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setVideoCallLoading(false);
    }
  };

  // === Add-on methods ===
  const handleOpenAddonModal = () => {
    setAddonModalOpen(true);
    setAddonTitle('');
    setAddonReason('');
    setAddonPrice('');
    setAddonPlantId(undefined);
    setAddonPhotoUrls([]);
  };

  const handleUploadAddonPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (addonPhotoUrls.length >= 5) {
      message.warning('Tối đa 5 ảnh minh chứng.');
      return;
    }
    setAddonUploading(true);
    try {
      const uploaded = await providerApi.uploadDocument(file);
      setAddonPhotoUrls((prev) => [...prev, uploaded.url]);
      message.success('Đã tải ảnh minh chứng.');
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Tải ảnh thất bại.');
    } finally {
      setAddonUploading(false);
    }
  };

  const handleCreateAddon = async () => {
    if (!order) return;
    if (!addonTitle.trim()) {
      message.warning('Vui lòng nhập tiêu đề dịch vụ phát sinh.');
      return;
    }
    if (!addonReason.trim()) {
      message.warning('Vui lòng nhập lý do đề xuất.');
      return;
    }
    const numPrice = Number(addonPrice);
    if (!addonPrice || isNaN(numPrice) || numPrice < 1000 || numPrice > 50000000) {
      message.warning('Giá dịch vụ từ 1.000 đến 50.000.000 VNĐ.');
      return;
    }

    setAddonSubmitting(true);
    try {
      await providerApi.createAddon(order.id, {
        title: addonTitle.trim(),
        reason: addonReason.trim(),
        price: Math.round(numPrice).toString(),
        photoUrls: addonPhotoUrls,
        plantId: addonPlantId || undefined,
      });
      message.success('Đã gửi đề xuất dịch vụ thêm cho khách hàng.');
      setAddonModalOpen(false);
      const list = await providerApi.listAddons(order.id);
      setAddons(list);
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Gửi đề xuất dịch vụ thêm thất bại.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setAddonSubmitting(false);
    }
  };

  const handleOpenCompleteModal = (addon: AddonItem) => {
    setSelectedAddonForComplete(addon);
    setCompletePhotoUrls([]);
    setCompleteNote('');
    setCompletePlantHealth('GOOD');
    setCompleteModalOpen(true);
  };

  const handleUploadCompletePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (completePhotoUrls.length >= 5) {
      message.warning('Tối đa 5 ảnh sau khi làm.');
      return;
    }
    setCompleteUploading(true);
    try {
      const uploaded = await providerApi.uploadDocument(file);
      setCompletePhotoUrls((prev) => [...prev, uploaded.url]);
      message.success('Đã tải ảnh hoàn tất.');
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Tải ảnh thất bại.');
    } finally {
      setCompleteUploading(false);
    }
  };

  const handleSubmitCompleteAddon = async () => {
    if (!order || !selectedAddonForComplete) return;

    const trimmedNote = completeNote.trim();
    if (!trimmedNote || trimmedNote.length < 10) {
      message.warning('Vui lòng nhập mô tả công việc đã làm (tối thiểu 10 ký tự).');
      return;
    }
    if (trimmedNote.length > 1000) {
      message.warning('Mô tả công việc không được vượt quá 1000 ký tự.');
      return;
    }

    if (completePhotoUrls.length === 0) {
      message.warning('Vui lòng tải lên ít nhất 1 ảnh nghiệm thu sau khi hoàn thành.');
      return;
    }

    const hasPlant = Boolean(selectedAddonForComplete.plant?.id);

    setCompleteSubmitting(true);
    try {
      await providerApi.completeAddon(order.id, selectedAddonForComplete.id, {
        photoUrls: completePhotoUrls,
        note: trimmedNote,
        plantHealthAfter: hasPlant ? completePlantHealth : undefined,
      });
      message.success('Đã báo hoàn tất dịch vụ thêm.');
      setCompleteModalOpen(false);
      setSelectedAddonForComplete(null);
      const list = await providerApi.listAddons(order.id);
      setAddons(list);
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Báo hoàn tất thất bại.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setCompleteSubmitting(false);
    }
  };

  // === Contract methods ===
  const handleOpenContractModal = async () => {
    if (!order) return;
    setConfirmSignChecked(false);
    setContractModalOpen(true);
    setContractLoading(true);
    try {
      const data = await providerApi.getContract(order.id);
      setContractData(data);
    } catch (err: any) {
      message.error('Không thể tải dữ liệu hợp đồng.');
      setContractModalOpen(false);
    } finally {
      setContractLoading(false);
    }
  };

  const handleSignContract = async () => {
    if (!order) return;
    if (!contractRead.reachedEnd) {
      message.warning('Vui lòng lướt hết hợp đồng tới cuối trước khi ký.');
      return;
    }
    if (!confirmSignChecked) {
      message.warning('Vui lòng xác nhận bạn đã đọc và đồng ý các điều khoản.');
      return;
    }
    setSigningContract(true);
    try {
      await providerApi.signAgreement(order.id);
      message.success('Đã ký hợp đồng điện tử thành công!');
      setContractModalOpen(false);
      await loadData();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Ký hợp đồng thất bại.');
      // Quá hạn ký: đóng hộp, trang tự tải lại (lib/api.ts phát orderChanged) để hiện trạng thái quá hạn.
      if (err?.response?.data?.rawCode === 'ORDER_DEADLINE_PASSED') setContractModalOpen(false);
    } finally {
      setSigningContract(false);
    }
  };

  // === Return handover methods ===
  const handleStartReturn = async () => {
    if (!order) return;
    setActionLoading('RETURN');
    try {
      await providerApi.startReturn(order.id);
      message.success('Đã bắt đầu phiên bàn giao trả cây!');
      await loadData();
      handleOpenReturnModal();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không thể bắt đầu trả cây lúc này.');
    } finally {
      setActionLoading(null);
    }
  };

  // Cây trả lại cho khách = cây vườn đã nhận chăm (bỏ cây bị từ chối lúc nhận) — giống BE completeReturn.
  const returnPlants: any[] = (order?.plants || []).filter((p: any) => p.handoverDecision !== 'REJECT');

  const handleOpenReturnModal = () => {
    if (!order) return;
    const initialForms: Record<string, any> = {};
    // BE trả assessments[] = { plantId, checklist: { leaf, root, pest }, note, photos[] }.
    const existingAssessments: any[] = order.returnHandover?.assessments || [];
    // Cây bị từ chối lúc nhận: vườn chưa từng giữ → không thẩm định trả (BE báo PLANT_NOT_IN_CARE).
    returnPlants.forEach((p: any) => {
      const prev = existingAssessments.find((a: any) => a.plantId === p.id);
      initialForms[p.id] = {
        leafCondition: prev?.checklist?.leaf || '',
        rootCondition: prev?.checklist?.root || '',
        hasPest: Boolean(prev?.checklist?.pest),
        note: prev?.note || '',
        photoUrls: Array.isArray(prev?.photos)
          ? prev.photos.map((ph: any) => ph?.photoUrl).filter(Boolean)
          : [],
        saved: !!prev,
      };
    });
    setReturnPlantForms(initialForms);
    setReturnView('record');
    setReturnModalOpen(true);
  };

  const MAX_RETURN_PHOTOS = 5;

  const handleUploadReturnPhotos = async (plantId: string, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const currentUrls = returnPlantForms[plantId]?.photoUrls || [];
    const remaining = MAX_RETURN_PHOTOS - currentUrls.length;
    if (remaining <= 0) {
      message.warning(`Mỗi chậu cây chỉ tải tối đa ${MAX_RETURN_PHOTOS} ảnh.`);
      return;
    }
    // Chép ra mảng ngay (trước await): ô chọn file bị xoá giá trị ngay sau khi gọi hàm này.
    const files = Array.from(fileList).slice(0, remaining);
    if (fileList.length > remaining) {
      message.info(`Chỉ tải thêm ${remaining} ảnh (tối đa ${MAX_RETURN_PHOTOS} ảnh/chậu).`);
    }
    setUploadingReturnPlantId(plantId);
    try {
      // allSettled: 1 ảnh lỗi không làm mất các ảnh đã tải xong.
      const results = await Promise.allSettled(files.map((f) => providerApi.uploadDocument(f)));
      const newUrls = results
        .map((r) => (r.status === 'fulfilled' ? r.value?.url : null))
        .filter((u): u is string => !!u);
      if (newUrls.length > 0) {
        setReturnPlantForms((prev) => ({
          ...prev,
          [plantId]: {
            ...prev[plantId],
            photoUrls: [...(prev[plantId]?.photoUrls || []), ...newUrls].slice(0, MAX_RETURN_PHOTOS),
            saved: false,
          },
        }));
      }
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) {
        const raw = failed.reason?.response?.data?.message || failed.reason?.message || 'Không thể tải ảnh lên.';
        const msg = Array.isArray(raw) ? raw.join(', ') : raw;
        message.error(
          newUrls.length > 0 ? `Tải được ${newUrls.length}/${files.length} ảnh. ${msg}` : msg,
        );
      } else {
        message.success(`Đã tải lên ${newUrls.length} ảnh trả cây.`);
      }
    } finally {
      setUploadingReturnPlantId(null);
    }
  };

  const handleSaveReturnPlant = async (plantId: string) => {
    const form = returnPlantForms[plantId];
    if (!form) return;
    if (!form.leafCondition || !form.rootCondition) {
      message.warning('Vui lòng điền tình trạng lá và rễ trước khi lưu.');
      return;
    }
    // BE bắt buộc ít nhất 1 ảnh mỗi cây lúc trả (AssessReturnPlantDto.photos ≥ 1).
    const cleanPhotos = (form.photoUrls || []).map((u) => u.trim()).filter(Boolean);
    if (cleanPhotos.length === 0) {
      message.warning('Vui lòng chụp hoặc tải ít nhất 1 ảnh tình trạng cây lúc trả trước khi lưu.');
      return;
    }
    setSavingReturnPlantId(plantId);
    try {
      await providerApi.assessReturnPlant(order.id, plantId, {
        checklist: {
          leaf: form.leafCondition,
          root: form.rootCondition,
          pest: form.hasPest,
        },
        note: form.note?.trim() || undefined,
        photos: cleanPhotos.map((photoUrl, idx) => ({
          photoUrl,
          caption:
            cleanPhotos.length === 1
              ? 'Ảnh tình trạng cây lúc bàn giao trả'
              : `Ảnh tình trạng cây lúc bàn giao trả #${idx + 1}`,
        })),
      });
      message.success('Đã lưu kết quả thẩm định chậu cây.');
      setReturnPlantForms((prev) => ({
        ...prev,
        [plantId]: { ...prev[plantId], saved: true },
      }));
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không thể lưu thẩm định.');
    } finally {
      setSavingReturnPlantId(null);
    }
  };

  const handleCompleteReturn = async () => {
    if (!order) return;
    setCompletingReturn(true);
    try {
      await providerApi.completeReturn(order.id);
      message.success('Đã gửi thông tin bàn giao trả cây cho khách xác nhận!');
      setReturnModalOpen(false);
      await loadData();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Hoàn tất bàn giao thất bại.');
    } finally {
      setCompletingReturn(false);
    }
  };

  const getStatusBadge = (status: string, handoverStatus?: string | null) => {
    // Khách đã đồng ý biên bản (phiên nhận cây AWAITING_DEPOSIT) → lượt của vườn nộp tiền bảo đảm.
    if (status === 'HANDOVER_AWAITING_CONFIRM' && handoverStatus === 'AWAITING_DEPOSIT') {
      return (
        <Tag color="gold" icon={<DollarOutlined />}>
          Khách đã xác nhận — chờ nộp tiền bảo lãnh
        </Tag>
      );
    }
    switch (status) {
      case 'DRAFT':
        return <Tag color="default">Bản nháp</Tag>;
      case 'PENDING_PROVIDER':
        return (
          <Tag color="orange" icon={<ClockCircleOutlined />}>
            Chờ duyệt đặt lịch
          </Tag>
        );
      case 'AGREEMENT_PENDING':
        return (
          <Tag color="gold" icon={<FileProtectOutlined />}>
            Chờ ký hợp đồng
          </Tag>
        );
      case 'AWAITING_PAYMENT':
        return (
          <Tag color="cyan" icon={<DollarOutlined />}>
            Chờ khách thanh toán
          </Tag>
        );
      case 'PAID':
        return (
          <Tag color="blue" icon={<CheckCircleOutlined />}>
            Đã thanh toán
          </Tag>
        );
      case 'HANDOVER_IN_PROGRESS':
        return (
          <Tag color="purple" icon={<AuditOutlined />}>
            Đang nhận bàn giao cây
          </Tag>
        );
      case 'HANDOVER_AWAITING_CONFIRM':
        return (
          <Tag color="volcano" icon={<ClockCircleOutlined />}>
            Chờ khách xác nhận bàn giao
          </Tag>
        );
      case 'IN_CARE':
        return (
          <Tag color="processing" icon={<ClockCircleOutlined />}>
            Đang chăm sóc
          </Tag>
        );
      case 'RETURN_IN_PROGRESS':
        return (
          <Tag color="magenta" icon={<EnvironmentOutlined />}>
            Đang bàn giao trả cây
          </Tag>
        );
      case 'RETURN_AWAITING_CONFIRM':
        return (
          <Tag color="gold" icon={<ClockCircleOutlined />}>
            Chờ khách xác nhận trả cây
          </Tag>
        );
      case 'COMPLETED':
        return (
          <Tag color="success" icon={<CheckCircleOutlined />}>
            Hoàn thành
          </Tag>
        );
      case 'DISPUTED':
        return (
          <Tag color="error" icon={<ExclamationCircleOutlined />}>
            Khiếu nại / Tranh chấp
          </Tag>
        );
      case 'CANCELLED':
        return (
          <Tag color="default" icon={<CloseCircleOutlined />}>
            Đã hủy
          </Tag>
        );
      case 'REJECTED':
        return (
          <Tag color="default" icon={<CloseCircleOutlined />}>
            Đã từ chối
          </Tag>
        );
      case 'EXPIRED':
        return (
          <Tag color="default" icon={<ClockCircleOutlined />}>
            Quá hạn phản hồi
          </Tag>
        );
      default:
        // Trạng thái mới BE thêm mà FE chưa có nhãn → không hiện mã tiếng Anh.
        return <Tag color="default">Đang cập nhật</Tag>;
    }
  };

  if (!mounted || loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#FAF8FE]">
        <Spin size="large" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center bg-[#FAF8FE] gap-4">
        <p className="text-[#6E6A8A]">Không tìm thấy thông tin đơn hàng.</p>
        <Button type="primary" onClick={() => router.push('/provider/orders')}>
          Quay lại danh sách
        </Button>
      </div>
    );
  }

  // Vườn còn phải ký hợp đồng (ký online lần 1): đơn chờ ký, chưa quá hạn, chưa có chữ ký của vườn.
  const providerSignedContract = [
    ...((order as any).agreement?.signatures ?? []),
    ...(contractData?.signatures ?? []),
  ].some(
    (s: any) => (s.signerRole === 'PROVIDER' || s.role === 'PROVIDER') && (s.signedAt || s.signatureHash),
  );
  const canProviderSign = order.status === 'AGREEMENT_PENDING' && !order.isOverdue && !providerSignedContract;

  return (
    <div className="flex h-screen bg-[#F6F4FC] font-sans antialiased text-[#1E1B2E] overflow-hidden">
      {/* Sidebar */}
      <ProviderSidebar profile={profile} />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <ProviderHeader profile={profile} />

        <main className="p-6 md:p-8 space-y-6 max-w-6xl mx-auto w-full pb-16">
          {/* Breadcrumb & Navigation */}
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3">
              <Button
                icon={<ArrowLeftOutlined />}
                onClick={() => router.push('/provider/orders')}
                className="!h-9 !px-3.5 !rounded-xl !bg-white !border-[#ECE7FA] !text-[#4B4764] hover:!text-[#6027D2] hover:!border-[#6027D2] font-semibold text-xs flex items-center gap-1.5 shadow-xs"
              >
                Quay lại danh sách
              </Button>
              <div className="hidden sm:flex items-center gap-2 text-xs text-[#8B86A4]">
                <span>Đơn hàng chăm sóc</span>
                <span>/</span>
                <span className="font-semibold text-[#6027D2]">#{order.orderCode}</span>
              </div>
            </div>

            {/* Top Quick Actions */}
            <div className="flex items-center gap-2 flex-wrap">
              {order.agreement &&
                (canProviderSign ? (
                  <Button
                    type="primary"
                    icon={<FormOutlined />}
                    onClick={handleOpenContractModal}
                    className="!h-9 !px-4 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none font-semibold text-xs shadow-xs"
                  >
                    Xem & Ký hợp đồng
                  </Button>
                ) : (
                  <Button
                    icon={<FileProtectOutlined />}
                    onClick={handleOpenContractModal}
                    className="!h-9 !px-3.5 !rounded-xl !bg-white !border-[#ECE7FA] !text-[#1E1B2E] hover:!bg-[#F8F6FC] font-semibold text-xs shadow-xs"
                  >
                    Xem Hợp đồng
                  </Button>
                ))}

              {CALL_ELIGIBLE_STATUSES.has(order.status) && (
                <Button
                  icon={<VideoCameraOutlined />}
                  loading={videoCallLoading}
                  onClick={handleStartVideoCall}
                  className="!h-9 !px-4 !rounded-xl !bg-emerald-50 !border-emerald-200 !text-emerald-700 hover:!bg-emerald-100 font-semibold text-xs"
                >
                  Gọi Video
                </Button>
              )}

              {order.isOverdue && (
                <Tag color="error" className="!h-9 !px-3 !rounded-xl flex items-center font-semibold text-xs !m-0">
                  Đã quá hạn
                </Tag>
              )}

              {!order.isOverdue && order.status === 'PENDING_PROVIDER' && (
                <>
                  <Button
                    onClick={() => handleRespondOrder('REJECT')}
                    loading={actionLoading === 'REJECT'}
                    className="!h-9 !px-4 !rounded-xl !bg-[#F6F4FC] !border-none !text-[#4B4764] font-semibold text-xs"
                  >
                    Từ chối
                  </Button>
                  <Button
                    type="primary"
                    onClick={() => handleRespondOrder('ACCEPT')}
                    loading={actionLoading === 'ACCEPT'}
                    className="!h-9 !px-5 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold text-xs"
                  >
                    Chấp nhận đơn
                  </Button>
                </>
              )}

              {/* Khoản bảo đảm chỉ có sau khi khách đồng ý biên bản (phiên nhận cây sang AWAITING_DEPOSIT). */}
              {!order.isOverdue && order.status === 'HANDOVER_AWAITING_CONFIRM' && order.handoverStatus === 'AWAITING_DEPOSIT' && (
                <Button
                  type="primary"
                  icon={<DollarOutlined />}
                  onClick={handleOpenDepositModal}
                  className="!h-9 !px-4 !rounded-xl !bg-[#D97706] hover:!bg-[#B45309] !text-white !border-none font-semibold text-xs shadow-xs"
                >
                  Nộp tiền bảo lãnh nhận cây
                </Button>
              )}

              {/* Huỷ đơn trước khi bắt đầu nhận cây (POST /orders/:id/cancel). */}
              {PROVIDER_CANCELLABLE_STATUSES.includes(order.status) && (
                <Button
                  danger
                  icon={<StopOutlined />}
                  onClick={() => setCancelOrderOpen(true)}
                  className="!h-9 !px-4 !rounded-xl font-semibold text-xs"
                >
                  Huỷ đơn
                </Button>
              )}

              {/* Huỷ ở chặng nhận cây (POST /orders/:id/handover/cancel) — theo trạng thái phiên nhận cây. */}
              {!order.isOverdue && canCancelHandover(order) && (
                <Button
                  danger
                  icon={<StopOutlined />}
                  onClick={() => setCancelHandoverOpen(true)}
                  className="!h-9 !px-4 !rounded-xl font-semibold text-xs"
                >
                  Không nhận được cây
                </Button>
              )}

              {/* Bàn giao nhận cây — cùng nút và cùng hộp thẩm định với trang danh sách. */}
              {!order.isOverdue && order.status === 'PAID' && (() => {
                // BE: chỉ mở phiên từ giờ hẹn − 3 giờ (deadlines.handoverOpenFrom); sớm hơn → 409 HANDOVER_TOO_EARLY.
                const openFrom = order.deadlines?.handoverOpenFrom;
                const tooEarly = !!openFrom && Date.now() < new Date(openFrom).getTime();
                return (
                  <Button
                    type="primary"
                    icon={<EnvironmentOutlined />}
                    loading={actionLoading === 'START_HANDOVER'}
                    disabled={tooEarly}
                    onClick={handleStartHandover}
                    className="!h-9 !px-4 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none font-semibold text-xs shadow-xs disabled:!bg-[#C4B5FD] disabled:!text-white whitespace-nowrap"
                  >
                    {tooEarly ? `Bắt đầu bàn giao cây · từ ${dayjs(openFrom).format('HH:mm')}` : 'Bắt đầu bàn giao cây'}
                  </Button>
                );
              })()}

              {!order.isOverdue && order.status === 'HANDOVER_IN_PROGRESS' && (
                <Button
                  type="primary"
                  icon={<AuditOutlined />}
                  onClick={() => setHandoverOrderId(order.id)}
                  className="!h-9 !px-4 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none font-semibold text-xs shadow-xs"
                >
                  Thẩm định & Bàn giao cây
                </Button>
              )}

              {!order.isOverdue && order.status === 'HANDOVER_IN_PROGRESS' && !isAddonBlocked(order) && (
                <Button
                  icon={<AppstoreAddOutlined />}
                  onClick={handleOpenAddonModal}
                  className="!h-9 !px-4 !rounded-xl !bg-[#F5F3FF] !border !border-[#DDD6FE] !text-[#6027D2] hover:!bg-[#EDE9FE] font-semibold text-xs"
                >
                  + Đề xuất dịch vụ thêm
                </Button>
              )}

              {order.status === 'IN_CARE' && (
                <>
                  {!isAddonBlocked(order) && (
                    <Button
                      icon={<AppstoreAddOutlined />}
                      onClick={handleOpenAddonModal}
                      className="!h-9 !px-4 !rounded-xl !bg-[#F5F3FF] !border !border-[#DDD6FE] !text-[#6027D2] hover:!bg-[#EDE9FE] font-semibold text-xs"
                    >
                      + Đề xuất dịch vụ thêm
                    </Button>
                  )}
                  <Button
                    icon={<FormOutlined />}
                    onClick={() => router.push(`/provider/reports?orderId=${order.id}`)}
                    className="!h-9 !px-4 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !text-white !border-none font-semibold text-xs shadow-xs"
                  >
                    Nộp báo cáo
                  </Button>
                  {/* Khách vắng chưa chọn giờ / chờ Admin xét → BE chặn return/start (409), khoá sẵn kèm lý do. */}
                  {(() => {
                    const blocked = returnStartBlockedReason(order);
                    return (
                      <>
                        <Button
                          icon={<EnvironmentOutlined />}
                          loading={actionLoading === 'RETURN'}
                          onClick={handleStartReturn}
                          disabled={!!blocked}
                          title={blocked ?? undefined}
                          className="!h-9 !px-4 !rounded-xl !bg-[#F3EFFF] !border !border-[#DDD6FE] !text-[#6027D2] hover:!bg-[#E9D8FD] font-semibold text-xs disabled:!bg-[#F5F4F8] disabled:!text-[#6E6A8A] disabled:!border-[#E4E2EC]"
                        >
                          Bắt đầu trả cây
                        </Button>
                        {blocked && <span className="text-xs text-[#4B4764] self-center">{blocked}</span>}
                      </>
                    );
                  })()}
                </>
              )}

              {order.status === 'RETURN_IN_PROGRESS' && (
                <>
                  <Button
                    type="primary"
                    icon={<AuditOutlined />}
                    onClick={handleOpenReturnModal}
                    className="!h-9 !px-5 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none font-semibold text-xs text-white shadow-xs"
                  >
                    Ghi nhận & Hoàn tất trả cây
                  </Button>
                  <Button
                    icon={<CloseCircleOutlined />}
                    onClick={() => {
                      // Mở hộp "Trả cây" ở thẳng chế độ "Không giao được cây" (cùng 1 hộp với phần ghi nhận).
                      handleOpenReturnModal();
                      setReturnView('cancel');
                    }}
                    className="!h-9 !px-4 !rounded-xl !bg-white !border !border-[#FDE68A] !text-[#B45309] hover:!bg-[#FFFBEB] font-semibold text-xs"
                  >
                    Huỷ phiên trả
                  </Button>
                </>
              )}

              {order.status === 'DISPUTED' && (
                <Button
                  danger
                  type="primary"
                  icon={<ExclamationCircleOutlined />}
                  onClick={handleOpenDisputeModal}
                  className="!h-9 !px-4 !rounded-xl !bg-rose-600 hover:!bg-rose-700 font-semibold text-xs text-white shadow-sm"
                >
                  Hồ sơ tranh chấp
                </Button>
              )}

              {/* Tranh chấp đã kết thúc (đơn đã hoàn tất): vẫn cho xem lại kết quả và số tiền. */}
              {order.status !== 'DISPUTED' && order.dispute && (
                <Button
                  icon={<ExclamationCircleOutlined />}
                  onClick={handleOpenDisputeModal}
                  className="!h-9 !px-4 !rounded-xl !bg-white !border !border-rose-200 !text-rose-600 hover:!bg-rose-50 font-semibold text-xs"
                >
                  Xem kết quả tranh chấp
                </Button>
              )}

              <Button
                icon={<FileDoneOutlined />}
                onClick={() => setPaymentClaimsModalOpen(true)}
                className="!h-9 !px-4 !rounded-xl !bg-[#FAF8FE] hover:!bg-[#F3EFFF] !border !border-[#DDD6FE] !text-[#6027D2] font-semibold text-xs"
              >
                Phiếu báo chuyển tiền
              </Button>
            </div>
          </div>

          {/* "Việc của bạn": BE nextAction (ai làm gì, trước mấy giờ, quá hạn thì sao). BE cũ chưa trả → dải hạn chót cũ. */}
          {order.nextAction ? (
            <NextActionCard na={order.nextAction} />
          ) : (
            <OrderDeadline order={order} className="!rounded-2xl !p-3" />
          )}

          {/* Chặng trả cây: hạn chốt biên bản 24 giờ, khách vắng, chờ Admin xét (BE returnSchedule) */}
          <ReturnSchedulePanel order={order} />

          {/* Khách lấy cây về sớm: số ngày đã chăm, tiền công vườn được tính (BE earlyReturn) */}
          <EarlyReturnInfo order={order} />

          {/* Khách phản ánh báo cáo kỳ: vườn trả lời trong 48 giờ (BE care-report-feedbacks) */}
          <CareFeedbackPanel orderId={order.id} refreshKey={order} />

          {/* Admin chốt khách bỏ cây: vườn giữ cây 14 ngày, bấm khi khách tới lấy (BE abandonment) */}
          <AbandonedOrderInfo order={order} onChanged={() => loadData(true)} />

          {/* Đơn đã huỷ: lý do, ai huỷ, có tính lỗi cho vườn không, tiền đi đâu — tự ẩn với trạng thái khác */}
          <CancelledOrderInfo order={order} />

          {/* Đang kiểm tra cây: mốc được báo "khách vắng nhà" = giờ hẹn + 30 phút (BE trả deadlines.noShowFrom). */}
          {order.handoverStatus === 'IN_PROGRESS' && order.deadlines?.noShowFrom && (
            <div
              className={`p-3 rounded-2xl border flex items-center gap-2.5 text-xs ${
                Date.now() >= new Date(order.deadlines.noShowFrom).getTime()
                  ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                  : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
              }`}
            >
              <ClockCircleOutlined className="text-base shrink-0" />
              <span>
                {Date.now() >= new Date(order.deadlines.noShowFrom).getTime()
                  ? 'Đã quá giờ hẹn 30 phút. Khách không có mặt thì bạn có thể bấm "Không nhận được cây" và chọn khách vắng nhà.'
                  : `Tới ${dayjs(order.deadlines.noShowFrom).format('HH:mm')} (giờ hẹn + 30 phút) mới báo được khách vắng nhà.`}
              </span>
            </div>
          )}

          {/* Alert banner if AWAITING_DEPOSIT */}
          {order.status === 'HANDOVER_AWAITING_CONFIRM' && order.handoverStatus === 'AWAITING_DEPOSIT' && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
              <div className="flex items-center gap-3">
                <DollarOutlined className="text-amber-600 text-xl shrink-0" />
                <div>
                  <h4 className="text-sm font-bold text-amber-950">Khách hàng đã đồng ý biên bản nhận cây</h4>
                  <p className="text-xs text-amber-800 mt-0.5">
                    Khách đã xác nhận bàn giao. Vui lòng nộp tiền bảo lãnh trách nhiệm
                    {order.securityDeposit?.dueAt
                      ? ` trước ${dayjs(order.securityDeposit.dueAt).format('HH:mm DD/MM')}`
                      : ' trong vòng 2 giờ'}{' '}
                    để kích hoạt chu kỳ chăm sóc. Quá hạn hệ thống tự huỷ đơn.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap shrink-0">
                <Button
                  onClick={() => setPaymentClaimsModalOpen(true)}
                  className="!rounded-xl !bg-white !border-amber-300 !text-amber-800 text-xs font-semibold"
                >
                  Đã chuyển? Báo đối soát
                </Button>
                <Button
                  type="primary"
                  onClick={handleOpenDepositModal}
                  className="!rounded-xl !bg-[#D97706] hover:!bg-[#B45309] text-xs font-semibold"
                >
                  Quét VietQR nộp tiền bảo lãnh →
                </Button>
              </div>
            </div>
          )}

          {/* Alert banner if DISPUTED */}
          {order.status === 'DISPUTED' && (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
              <div className="flex items-center gap-3">
                <ExclamationCircleOutlined className="text-rose-600 text-xl shrink-0" />
                <div>
                  <h4 className="text-sm font-bold text-rose-950">Đơn hàng đang có tranh chấp khiếu nại</h4>
                  <p className="text-xs text-rose-800 mt-0.5">
                    Khách hàng đã mở khiếu nại sau khi nhận lại cây. Hai bên có 3 ngày tự thương lượng trước khi Admin phân xử.
                  </p>
                </div>
              </div>
              <Button
                type="primary"
                danger
                onClick={handleOpenDisputeModal}
                className="!rounded-xl !bg-rose-600 hover:!bg-rose-700 text-xs font-semibold shrink-0"
              >
                Mở phòng thương lượng →
              </Button>
            </div>
          )}

          {/* 1. Overview Banner Card */}
          <div className="bg-white rounded-3xl p-6 border border-[#ECE7FA] shadow-xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#F3EFFA]">
              <div>
                <div className="flex items-center gap-3 flex-wrap">
                  <h2 className="text-xl font-black text-[#1E1B2E]">
                    Đơn hàng #{order.orderCode}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(order.orderCode);
                      message.success('Đã sao chép mã đơn: ' + order.orderCode);
                    }}
                    className="text-[#6027D2] hover:text-[#4E1BA8] text-sm p-1 rounded-md hover:bg-[#F3EFFF] transition inline-flex items-center gap-1"
                    title="Sao chép mã đơn"
                  >
                    <CopyOutlined />
                  </button>
                  {getStatusBadge(order.status, order.handoverStatus)}
                  {order.serviceEndAt && !order.abandonment && (
                    <Tag color="purple" className="!rounded-md">Khách lấy cây về sớm</Tag>
                  )}
                  {order.abandonment && <Tag color="error" className="!rounded-md">Khách bỏ cây</Tag>}
                </div>
                <p className="text-xs text-[#8B86A4] mt-1">
                  Khởi tạo lúc: {order.createdAt ? new Date(order.createdAt).toLocaleString('vi-VN') : '--'}
                </p>
              </div>

              <div className="text-left md:text-right">
                <span className="text-[11px] uppercase tracking-wider text-[#8B86A4] font-semibold block">
                  Tổng thanh toán gói
                </span>
                <p className="text-2xl font-black text-[#6027D2]">
                  {Number(order.finalTotal || order.provisionalTotal || 0).toLocaleString('vi-VN')} VNĐ
                </p>
              </div>
            </div>

            {/* Customer & Delivery Information */}
            {(() => {
              const customerParty = order.agreement?.termsSnapshot?.parties?.customer;
              const customerName =
                order.customer?.account?.fullName ||
                customerParty?.fullName ||
                'Khách hàng';
              const customerPhone =
                order.customer?.account?.phone ||
                customerParty?.phone;
              const customerEmail =
                order.customer?.account?.email;
              const customerAddress =
                order.pickupAddress ||
                customerParty?.address ||
                'Chưa cung cấp';

              return (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                  <div className="p-4 rounded-2xl bg-[#FAF8FE] border border-[#ECE7FA] space-y-2">
                    <span className="text-[11px] font-bold text-[#6027D2] uppercase tracking-wider flex items-center gap-1.5">
                      <UserOutlined /> Thông tin khách hàng
                    </span>
                    <div className="flex items-center gap-3">
                      <Avatar
                        size={40}
                        className="bg-[#6027D2] text-white font-bold shrink-0"
                      >
                        {customerName.charAt(0) || 'K'}
                      </Avatar>
                      <div>
                        <h4 className="font-bold text-sm text-[#1E1B2E]">
                          {customerName}
                        </h4>
                        <p className="text-xs text-[#6E6A8A]">
                          {customerPhone && customerPhone !== '[CHƯA CẬP NHẬT]'
                            ? `📞 ${customerPhone}`
                            : 'Chưa có SĐT'}
                          {customerEmail ? ` | ✉️ ${customerEmail}` : ''}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="p-4 rounded-2xl bg-[#FAF8FE] border border-[#ECE7FA] space-y-2">
                    <span className="text-[11px] font-bold text-[#6027D2] uppercase tracking-wider flex items-center gap-1.5">
                      <EnvironmentOutlined /> Địa chỉ tiếp nhận & Hẹn lấy cây
                    </span>
                    <p className="text-xs text-[#1E1B2E] font-medium leading-relaxed">
                      {customerAddress}
                    </p>
                    {order.scheduledPickupAt && (
                      <p className="text-[11.5px] text-[#6E6A8A] flex items-center gap-1">
                        <CalendarOutlined className="text-[#6027D2]" /> Hẹn tiếp nhận:{' '}
                        <strong className="text-[#1E1B2E]">
                          {dayjs(order.scheduledPickupAt).format('HH:mm D/M/YYYY')}
                        </strong>
                      </p>
                    )}
                    {order.customerNote && (
                      <p className="text-xs text-[#DD6B20] bg-[#FFFBEB] p-2 rounded-xl border border-[#FDE68A]">
                        💬 <strong>Ghi chú:</strong> "{order.customerNote}"
                      </p>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* 2. Care Plan & Schedule */}
          <div className="bg-white rounded-3xl p-6 border border-[#ECE7FA] shadow-xs space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-base font-bold text-[#1E1B2E] flex items-center gap-2">
                <CalendarOutlined className="text-[#6027D2]" />
                Kế hoạch & Tiến trình chăm sóc
              </h3>
              {order.isReturnOverdue && (
                <Tag color="error" className="!rounded-md font-semibold text-xs">
                  ⚠️ Đã quá hạn chăm sóc
                </Tag>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#FAF8FE] p-4 rounded-2xl border border-[#ECE7FA] text-xs">
              <div>
                <span className="text-[#8B86A4] block text-[11px] font-medium">Gói dịch vụ</span>
                <span className="font-bold text-[#1E1B2E] text-sm mt-0.5 block">
                  {order.servicePackage?.name || 'Gói tiêu chuẩn'}
                </span>
              </div>
              <div>
                <span className="text-[#8B86A4] block text-[11px] font-medium">Thời hạn chăm sóc</span>
                <span className="font-bold text-[#1E1B2E] text-sm mt-0.5 block">
                  {order.durationDaysSnapshot || order.servicePackage?.durationDays || '--'} ngày
                </span>
              </div>
              <div>
                <span className="text-[#8B86A4] block text-[11px] font-medium">Ngày bắt đầu</span>
                <span className="font-semibold text-[#1E1B2E] text-sm mt-0.5 block">
                  {order.careStartedAt ? new Date(order.careStartedAt).toLocaleDateString('vi-VN') : 'Chưa tiếp nhận'}
                </span>
              </div>
              <div>
                <span className="text-[#8B86A4] block text-[11px] font-medium">Ngày dự kiến xong</span>
                <span className={`font-bold text-sm mt-0.5 block ${order.isReturnOverdue ? 'text-rose-600' : 'text-[#6027D2]'}`}>
                  {order.careDueAt ? new Date(order.careDueAt).toLocaleDateString('vi-VN') : '--'}
                </span>
              </div>
            </div>

            {/* Reports Tracking Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-[#F6F4FC] border border-[#DDD6FE] text-xs">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <FileTextOutlined className="text-[#6027D2]" />
                  <span className="font-bold text-[#1E1B2E]">
                    Báo cáo định kỳ ({order.reportFrequencySnapshot || order.servicePackage?.reportFrequencyDays || '--'} ngày/lần):
                  </span>
                  {/* Mẫu số = totalPeriods: BE đã bỏ các kỳ huỷ do khách lấy sớm */}
                  <span className="font-semibold text-[#6027D2]">
                    {order.careReportSchedule ? `Đã nộp ${order.careReportSchedule.submittedCount} / ${order.careReportSchedule.totalPeriods} kỳ` : 'Theo dõi qua app'}
                  </span>
                  {(order.careReportSchedule?.missedCount ?? 0) > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 font-semibold whitespace-nowrap">
                      Bỏ lỡ {order.careReportSchedule.missedCount} kỳ
                    </span>
                  )}
                </div>
                {order.careReportSchedule?.finalReportRequired ? (
                  <p className="text-[11.5px] text-rose-600 font-semibold">Đã hết hạn chăm: nộp báo cáo kỳ cuối trước khi trả cây.</p>
                ) : order.careReportSchedule?.nextReportDueAt ? (
                  <p className="text-[11.5px] text-[#6E6A8A]">
                    Hạn nộp kỳ tiếp theo:{' '}
                    <strong className="text-[#1E1B2E]">
                      {/* Đơn có gói chi tiết: BE trả mốc 00:00 hôm sau ngày cuối cửa sổ → lùi 1 phút cho ra đúng ngày cuối */}
                      {(order.packageSnapshot
                        ? dayjs(order.careReportSchedule.nextReportDueAt).subtract(1, 'minute')
                        : dayjs(order.careReportSchedule.nextReportDueAt)
                      ).format('HH:mm DD/MM/YYYY')}
                    </strong>
                  </p>
                ) : null}
              </div>

              {order.status === 'IN_CARE' && (
                <Button
                  size="small"
                  icon={<FormOutlined />}
                  onClick={() => router.push(`/provider/reports?orderId=${order.id}`)}
                  className="!h-8 !px-3.5 !rounded-xl !bg-[#6027D2] !text-white hover:!bg-[#4E1BA8] !border-none !font-semibold text-xs shrink-0 shadow-xs"
                >
                  Nộp báo cáo ngay
                </Button>
              )}
            </div>

            {/* Lịch chăm của đơn (GET /orders/:id/care-calendar) — chỉ khi đơn đã nhận cây */}
            {['IN_CARE', 'RETURN_IN_PROGRESS', 'RETURN_AWAITING_CONFIRM', 'COMPLETED', 'DISPUTED'].includes(order.status) && (
              <OrderCarePlan
                orderId={order.id}
                refreshKey={order.updatedAt}
                fault={order.earlyReturn?.reason === 'PROVIDER_FAULT'}
              />
            )}
          </div>

          {/* 3. Financial Breakdown Card */}
          <div className="bg-white rounded-3xl p-6 border border-[#ECE7FA] shadow-xs space-y-3">
            <h3 className="text-base font-bold text-[#1E1B2E] flex items-center gap-2">
              <DollarOutlined className="text-[#6027D2]" />
              Bảng kê chi phí gói & Thanh toán
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 p-4 rounded-2xl bg-[#FAF8FE] border border-[#ECE7FA] text-xs">
              <div>
                <span className="text-[#8B86A4] block text-[11px]">Phí gói chăm sóc:</span>
                <span className="font-bold text-sm text-[#1E1B2E] mt-0.5 block">
                  {Number(order.basePriceSnapshot || 0).toLocaleString('vi-VN')} VNĐ
                </span>
              </div>
              <div>
                <span className="text-[#8B86A4] block text-[11px]">Phí lấy cây & ship:</span>
                <span className="font-bold text-sm text-[#1E1B2E] mt-0.5 block">
                  {Number(order.pickupFeeSnapshot || 0).toLocaleString('vi-VN')} VNĐ
                </span>
              </div>
              <div>
                <span className="text-[#8B86A4] block text-[11px]">Giảm giá voucher:</span>
                <span className="font-bold text-sm text-emerald-600 mt-0.5 block">
                  {Number(order.discountAmountSnapshot || 0) > 0 ? `-${Number(order.discountAmountSnapshot).toLocaleString('vi-VN')} VNĐ` : '0 VNĐ'}
                </span>
              </div>
              <div>
                <span className="text-[#8B86A4] block text-[11px]">Tổng cộng gói:</span>
                <span className="font-extrabold text-base text-[#6027D2] mt-0.5 block">
                  {Number(order.finalTotal || order.provisionalTotal || 0).toLocaleString('vi-VN')} VNĐ
                </span>
              </div>
            </div>

            {/* Tiền về tài khoản nhà vườn khi đơn đã chia tiền — đọc số BE đã chia, trạng thái chuyển từng khoản. */}
            {order.status === 'COMPLETED' && <ProviderPayoutStatus order={order} />}
            {/* Đơn chưa hoàn tất mà đã có khoản trả về vườn (vd vườn nộp dư tiền bảo đảm) → khối rút gọn. */}
            <ProviderEarlyPayouts order={order} />
          </div>

          {/* 4. Add-on Services Section (Dịch vụ phát sinh ngoài gói) */}
          <div className="bg-white rounded-3xl p-6 border border-[#ECE7FA] shadow-xs space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2 pb-3 border-b border-[#F3EFFA]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#F5F3FF] flex items-center justify-center text-[#6027D2]">
                  <AppstoreAddOutlined className="text-base" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-[#1E1B2E]">
                    Dịch vụ thêm ngoài gói
                  </h3>
                  <p className="text-xs text-[#8B86A4]">
                    Tổng cộng: <strong>{addons.length}</strong> đề xuất dịch vụ
                  </p>
                </div>
              </div>

              {order.status === 'HANDOVER_IN_PROGRESS' && !isAddonBlocked(order) && (
                <Button
                  icon={<AppstoreAddOutlined />}
                  onClick={handleOpenAddonModal}
                  className="!h-9 !px-4 !rounded-xl !bg-[#F5F3FF] !border !border-[#DDD6FE] !text-[#6027D2] hover:!bg-[#EDE9FE] font-semibold text-xs"
                >
                  + Đề xuất dịch vụ thêm
                </Button>
              )}

              {order.status === 'IN_CARE' && !isAddonBlocked(order) && (
                <Button
                  type="primary"
                  icon={<AppstoreAddOutlined />}
                  onClick={handleOpenAddonModal}
                  className="!h-9 !px-4 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold text-xs shadow-xs"
                >
                  + Đề xuất dịch vụ thêm
                </Button>
              )}
              {(order.status === 'IN_CARE' || order.status === 'HANDOVER_IN_PROGRESS') && isAddonBlocked(order) && (
                <span className="text-xs text-[#6E6A8A] max-w-xs">{addonBlockedReason(order)}</span>
              )}
            </div>

            {addonsLoading ? (
              <div className="py-8 text-center">
                <Spin size="small" />
                <p className="mt-2 text-xs text-[#8B86A4]">Đang tải danh sách dịch vụ thêm...</p>
              </div>
            ) : addons.length === 0 ? (
              <div className="p-6 rounded-2xl bg-[#FAF8FE] border border-dashed border-[#DDD6FE] text-center space-y-1.5">
                <p className="text-sm font-semibold text-[#4B4764]">
                  Đơn hàng này chưa có dịch vụ phát sinh ngoài gói nào.
                </p>
                {(order.status === 'IN_CARE' || order.status === 'HANDOVER_IN_PROGRESS') && !isAddonBlocked(order) && (
                  <p className="text-xs text-[#8B86A4] max-w-lg mx-auto">
                    Trong quá trình khám nhận cây hoặc chăm sóc nếu phát hiện cây bị nấm bệnh, cần thay chậu, phun thuốc đặc trị... nhà vườn hãy bấm nút <strong>"+ Đề xuất dịch vụ thêm"</strong> để gửi báo giá cho khách duyệt.
                    {order.status === 'HANDOVER_IN_PROGRESS' && ' (Khách sẽ xác nhận và thanh toán sau khi cây vào giai đoạn Đang chăm sóc).'}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {addons.map((ad) => {
                  const statusMap: Record<string, { color: string; label: string }> = {
                    PENDING: { color: 'gold', label: 'Chờ khách duyệt (48h)' },
                    ACCEPTED: { color: 'blue', label: 'Khách đã duyệt - Chờ thanh toán' },
                    PAID: { color: 'purple', label: 'Đã thanh toán - Cần thực hiện' },
                    DONE: { color: 'green', label: 'Đã hoàn thành' },
                    REJECTED: { color: 'red', label: 'Khách từ chối' },
                    EXPIRED: { color: 'default', label: 'Đã hết hạn' },
                    REFUNDED: { color: 'blue', label: 'Đã trả lại khách' },
                  };
                  const st = statusMap[ad.status] || { color: 'default', label: ad.status };

                  return (
                    <div
                      key={ad.id}
                      className="p-5 rounded-2xl border border-[#ECE7FA] bg-[#FAF8FE] space-y-3 transition hover:shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-base text-[#1E1B2E]">{ad.title}</span>
                            <span className="font-mono text-xs text-[#6027D2] font-semibold bg-[#F3EFFF] px-2 py-0.5 rounded-md">
                              #{ad.addonCode}
                            </span>
                            <Tag color={st.color} className="!rounded-md text-xs font-medium">
                              {st.label}
                            </Tag>
                          </div>
                          <p className="text-xs text-[#8B86A4] mt-1">
                            Áp dụng cho:{' '}
                            <strong className="text-[#1E1B2E]">
                              {ad.plant?.name ? `Chậu: ${ad.plant.name}` : 'Toàn bộ đơn hàng'}
                            </strong>
                          </p>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="text-[10px] uppercase text-[#8B86A4] font-semibold block">
                            Khách thanh toán
                          </span>
                          <span className="text-base font-black text-[#4E1BA8]">
                            {Number(ad.amountDue || ad.price).toLocaleString('vi-VN')} VNĐ
                          </span>
                          <span className="text-[11px] text-[#8B86A4] block">
                            (Vườn nhận: {Number(ad.price).toLocaleString('vi-VN')} đ + 6% phí)
                          </span>
                        </div>
                      </div>

                      {/* Reason & Photos */}
                      <div className="p-4 rounded-xl bg-white border border-[#ECE7FA] text-xs space-y-2.5">
                        <p className="text-[#4B4764] leading-relaxed">
                          <strong>Lý do phát sinh:</strong> {ad.reason}
                        </p>
                        {Array.isArray(ad.photoUrls) && ad.photoUrls.length > 0 && (
                          <div>
                            <p className="text-[11px] font-semibold text-[#8B86A4] mb-1.5 flex items-center gap-1">
                              <PictureOutlined /> Ảnh hiện trạng lúc phát sinh:
                            </p>
                            <Image.PreviewGroup>
                              <div className="flex flex-wrap gap-2.5">
                                {ad.photoUrls.map((url, i) => (
                                  <Image
                                    key={i}
                                    src={url}
                                    alt={`Addon evidence ${i + 1}`}
                                    width={72}
                                    height={72}
                                    className="rounded-xl object-cover border border-[#ECE7FA]"
                                  />
                                ))}
                              </div>
                            </Image.PreviewGroup>
                          </div>
                        )}
                        {ad.customerNote && (
                          <div className="text-xs text-[#DD6B20] bg-[#FFFBEB] p-2.5 rounded-xl border border-[#FDE68A]">
                            💬 <strong>Phản hồi từ khách:</strong> "{ad.customerNote}"
                          </div>
                        )}
                      </div>

                      {/* Lý do hết hạn / tự đóng add-on */}
                      {ad.status === 'EXPIRED' && (
                        <div className="p-3.5 rounded-xl bg-gray-50 border border-gray-200 text-xs text-gray-700">
                          <strong>Lý do đóng đề xuất: </strong>
                          {ad.expiredReason === 'ORDER_CANCELLED'
                            ? 'Đơn hàng đã bị huỷ.'
                            : ad.expiredReason === 'PLANT_REJECTED'
                            ? 'Chậu cây tương ứng đã bị từ chối tiếp nhận lúc bàn giao.'
                            : ad.expiredReason === 'ORDER_RETURNING'
                            ? 'Đơn hàng đã chuyển sang giai đoạn trả cây.'
                            : ad.expiredReason === 'NOT_PAID'
                            ? 'Khách chưa thanh toán trong thời hạn quy định.'
                            : 'Hết hạn phản hồi từ khách hàng.'}
                        </div>
                      )}

                      {/* Vườn đã trả lại add-on: khách được hoàn giá + 6% */}
                      {ad.status === 'REFUNDED' && (
                        <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 space-y-1.5">
                          <p className="font-bold">
                            Đã trả lại khách
                            {ad.refundedAt ? ` · ${new Date(ad.refundedAt).toLocaleString('vi-VN')}` : ''}
                          </p>
                          {ad.refundReason && (
                            <p>
                              <strong>Lý do:</strong> {ad.refundReason}
                            </p>
                          )}
                          <p>
                            Khách được hoàn <strong>{Number(ad.amountDue || 0).toLocaleString('vi-VN')} đ</strong>{' '}
                            (giá + phí 6%). Dịch vụ thêm này không tính vào tiền vườn nhận.
                          </p>
                        </div>
                      )}

                      {/* Completed result banner if DONE */}
                      {ad.status === 'DONE' && (
                        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-2">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-1.5 text-emerald-800 font-bold text-sm">
                              <CheckCircleOutlined />
                              <span>Đã hoàn thành dịch vụ phát sinh</span>
                            </div>
                            {ad.donePlantHealth && (
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs text-emerald-800 font-semibold">Tình trạng cây sau khi làm:</span>
                                <PlantHealthTag value={ad.donePlantHealth} />
                              </div>
                            )}
                          </div>
                          {ad.doneNote && (
                            <p className="text-emerald-900 leading-relaxed">
                              <strong>Ghi chú hoàn tất:</strong> {ad.doneNote}
                            </p>
                          )}
                          {Array.isArray(ad.donePhotoUrls) && ad.donePhotoUrls.length > 0 && (
                            <div>
                              <p className="text-[11px] font-semibold text-emerald-800 mb-1.5">
                                Ảnh nghiệm thu sau khi hoàn thành:
                              </p>
                              <Image.PreviewGroup>
                                <div className="flex flex-wrap gap-2.5">
                                  {ad.donePhotoUrls.map((url: string, i: number) => (
                                    <Image
                                      key={i}
                                      src={url}
                                      alt={`Addon completion ${i + 1}`}
                                      width={72}
                                      height={72}
                                      className="rounded-xl object-cover border border-emerald-300"
                                    />
                                  ))}
                                </div>
                              </Image.PreviewGroup>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Actions for Paid addon */}
                      {ad.status === 'PAID' && (
                        <div className="flex items-center justify-between pt-1 flex-wrap gap-2">
                          <span className="text-xs text-[#6E6A8A]">
                            Khách đã thanh toán. Nhà vườn hãy tiến hành xử lý và nộp ảnh nghiệm thu.
                          </span>
                          <div className="flex items-center gap-2">
                            {/* Trả lại chỉ được khi đơn còn đang chăm (BE chặn ở trạng thái khác). */}
                            {order.status === 'IN_CARE' && (
                              <Button
                                danger
                                onClick={() => setRefundAddon(ad)}
                                className="!h-9 !px-4 !rounded-xl !font-semibold text-xs"
                              >
                                Trả lại tiền
                              </Button>
                            )}
                            <Button
                              type="primary"
                              icon={<CheckCircleOutlined />}
                              onClick={() => handleOpenCompleteModal(ad)}
                              className="!h-9 !px-4 !rounded-xl !bg-[#059669] hover:!bg-[#047857] !border-none !font-semibold text-xs text-white shadow-xs"
                            >
                              Báo đã hoàn tất
                            </Button>
                          </div>
                        </div>
                      )}
                      {ad.status === 'ACCEPTED' && (
                        <div className="flex items-center justify-between pt-1 flex-wrap gap-2">
                          <span className="text-xs text-amber-600 font-medium">
                            Khách đã duyệt đề xuất, đang chờ khách thanh toán qua VietQR...
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 5. Plants List with Assessment */}
          <div className="bg-white rounded-3xl p-6 border border-[#ECE7FA] shadow-xs space-y-4">
            <h3 className="text-base font-bold text-[#1E1B2E] flex items-center gap-2">
              <ToolOutlined className="text-[#6027D2]" />
              Danh sách chậu lan gửi chăm sóc (
              {(order.plants || []).filter((p: any) => p.handoverDecision !== 'REJECT').length})
            </h3>

            {/* Cây vườn từ chối lúc nhận: ở lại nhà khách, không tính tiền → không nằm trong danh sách chăm. */}
            {/* Cây gắn cờ khách giữ lại khi xác nhận biên bản: BE ghi REJECT + excludedBy CUSTOMER (c123795). */}
            {(order.plants || []).some((p: any) => p.handoverDecision === 'REJECT' && p.excludedBy !== 'CUSTOMER') && (
              <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#64748B]">
                Đã từ chối nhận (cây ở lại với khách, không tính tiền):{' '}
                <span className="font-semibold text-[#475569]">
                  {(order.plants || [])
                    .filter((p: any) => p.handoverDecision === 'REJECT' && p.excludedBy !== 'CUSTOMER')
                    .map((p: any) => p.name)
                    .join(', ')}
                </span>
              </div>
            )}
            {(order.plants || []).some((p: any) => p.excludedBy === 'CUSTOMER') && (
              <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#64748B]">
                Khách giữ lại (cây gắn cờ rủi ro, không tính tiền):{' '}
                <span className="font-semibold text-[#475569]">
                  {(order.plants || [])
                    .filter((p: any) => p.excludedBy === 'CUSTOMER')
                    .map((p: any) => p.name)
                    .join(', ')}
                </span>
              </div>
            )}

            <div className="space-y-4">
              {(order.plants || [])
                .filter((p: any) => p.handoverDecision !== 'REJECT')
                .map((plant: any, idx: number) => {
                const assessment = order.handover?.assessments?.find((a: any) => a.plantId === plant.id);

                return (
                  <div key={plant.id || idx} className="p-5 rounded-2xl bg-[#FAF8FE] border border-[#ECE7FA] space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h4 className="font-bold text-base text-[#1E1B2E]">
                        Chậu #{idx + 1}: {plant.name}
                      </h4>
                      {plant.tagCode && (
                        <span className="whitespace-nowrap text-xs font-bold tracking-wider px-2 py-0.5 rounded-md border border-[#D9CCF7] bg-white text-[#6027D2]">Thẻ {plant.tagCode}</span>
                      )}
                      {plant.isValueDeclared && plant.declaredValue && (
                        <Tag color="gold" className="!rounded-md font-semibold text-xs">
                          Giá trị khai báo: {Number(plant.declaredValue).toLocaleString('vi-VN')} VNĐ
                        </Tag>
                      )}
                    </div>

                    {plant.speciesName && (
                      <p className="text-xs text-[#6E6A8A]">
                        Giống lan / Tình trạng ban đầu: <span className="text-[#1E1B2E] font-medium">{plant.speciesName}</span>
                      </p>
                    )}

                    {/* Handover Assessment */}
                    {assessment && (
                      <div className="p-3.5 rounded-xl bg-white border border-[#ECE7FA] text-xs space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[#6027D2]">Thẩm định lúc nhận cây:</span>
                          <Tag
                            color={plant.handoverDecision === 'ACCEPT_HIGH_RISK' ? 'orange' : 'green'}
                            className="!rounded-md text-[11px]"
                          >
                            {plant.handoverDecision === 'ACCEPT_HIGH_RISK' ? 'Nhận rủi ro cao' : 'Tiếp nhận an toàn'}
                          </Tag>
                        </div>
                        {/* Phiếu chấm Lá / Thân / Rễ (BE c123795); bản ghi cũ không có → ẩn. */}
                        {(assessment.leafCondition || assessment.stemCondition || assessment.rootCondition) && (
                          <p className="text-[#4B4764]">
                            Lá: <strong>{PART_CONDITION_LABEL[assessment.leafCondition] ?? '--'}</strong> | Thân:{' '}
                            <strong>{PART_CONDITION_LABEL[assessment.stemCondition] ?? '--'}</strong> | Rễ:{' '}
                            <strong>{PART_CONDITION_LABEL[assessment.rootCondition] ?? '--'}</strong>
                          </p>
                        )}
                        {plant.handoverDecision === 'ACCEPT_HIGH_RISK' && (plant.riskParts?.length ?? 0) > 0 && (
                          <p className="text-[#B45309] font-semibold">
                            Bộ phận rủi ro: {plant.riskParts.map((r: string) => RISK_PART_LABEL[r] ?? r).join(', ')}
                          </p>
                        )}
                        {assessment.note && <p className="text-[#6E6A8A] italic">Ghi chú thẩm định: {assessment.note}</p>}
                        {(assessment.photos?.length ?? 0) > 0 && (
                          <div>
                            <p className="text-[11px] font-semibold text-[#8B86A4] mb-1">Ảnh nhà vườn chụp khi nhận cây:</p>
                            <Image.PreviewGroup>
                              <div className="flex flex-wrap gap-2">
                                {assessment.photos.map((ph: any, i: number) => (
                                  <Image
                                    key={ph.photoUrl || i}
                                    src={ph.photoUrl}
                                    alt={ph.caption || 'Ảnh thẩm định'}
                                    width={64}
                                    height={64}
                                    className="rounded-lg object-cover border border-[#ECE7FA]"
                                  />
                                ))}
                              </div>
                            </Image.PreviewGroup>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Biên bản trả cây: lần thẩm định mới nhất của vườn lúc trả (returnHandover.assessments) — xem lại sau khi đã gửi khách. */}
                    {(() => {
                      const ret = order.returnHandover?.assessments?.find((a: any) => a.plantId === plant.id);
                      if (!ret || order.status === 'RETURN_IN_PROGRESS') return null;
                      const check = ret.checklist || {};
                      return (
                        <div className="p-3.5 rounded-xl bg-white border border-[#ECE7FA] text-xs space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-[#6027D2] whitespace-nowrap">Thẩm định lúc trả cây:</span>
                            {order.returnHandover?.confirmedAt ? (
                              <Tag color="green" className="!rounded-md text-[11px] whitespace-nowrap">
                                Khách đã nhận lại · {dayjs(order.returnHandover.confirmedAt).format('HH:mm DD/MM')}
                              </Tag>
                            ) : order.status === 'RETURN_AWAITING_CONFIRM' ? (
                              <Tag color="gold" className="!rounded-md text-[11px] whitespace-nowrap">
                                Chờ khách xác nhận
                              </Tag>
                            ) : null}
                          </div>
                          {(check.leaf || check.root || check.pest !== undefined) && (
                            <p className="text-[#4B4764]">
                              Lá: <strong>{check.leaf ? String(check.leaf) : '--'}</strong> | Rễ:{' '}
                              <strong>{check.root ? String(check.root) : '--'}</strong> | Sâu bệnh:{' '}
                              <strong>{check.pest ? 'Có' : 'Không'}</strong>
                            </p>
                          )}
                          {ret.note && <p className="text-[#6E6A8A] italic">Ghi chú thẩm định: {ret.note}</p>}
                          {(ret.photos?.length ?? 0) > 0 && (
                            <div>
                              <p className="text-[11px] font-semibold text-[#8B86A4] mb-1">Ảnh nhà vườn chụp khi trả cây:</p>
                              <Image.PreviewGroup>
                                <div className="flex flex-wrap gap-2">
                                  {ret.photos.map((ph: any, i: number) => (
                                    <Image
                                      key={`${ph.photoUrl}-${i}`}
                                      src={ph.photoUrl}
                                      alt={ph.caption || 'Ảnh trả cây'}
                                      width={64}
                                      height={64}
                                      className="rounded-lg object-cover border border-[#ECE7FA]"
                                    />
                                  ))}
                                </div>
                              </Image.PreviewGroup>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Plant Photos */}
                    {(() => {
                      const plantPhotos = plant.initialPhotos || plant.photos || [];
                      return plantPhotos.length > 0 ? (
                        <div>
                          <p className="text-[11px] font-semibold text-[#8B86A4] mb-1.5 flex items-center gap-1">
                            <PictureOutlined /> Ảnh chụp ban đầu từ khách hàng:
                          </p>
                          <Image.PreviewGroup>
                            <div className="flex flex-wrap gap-2.5">
                              {plantPhotos.map((photo: any) => (
                                <Image
                                  key={photo.id}
                                  src={photo.photoUrl}
                                  alt={photo.caption || plant.name}
                                  width={80}
                                  height={80}
                                  className="rounded-xl object-cover border border-[#ECE7FA]"
                                />
                              ))}
                            </div>
                          </Image.PreviewGroup>
                        </div>
                      ) : (
                        <p className="text-xs text-[#A0AEC0] italic">Chưa có ảnh chụp gửi kèm.</p>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          </div>
        </main>

        <OrderCancelModal
          order={cancelOrderOpen && order ? { id: order.id, orderCode: order.orderCode, status: order.status } : null}
          onClose={() => setCancelOrderOpen(false)}
          onCancelled={() => loadData()}
        />

        <HandoverCancelModal
          orderId={cancelHandoverOpen && order ? order.id : null}
          onClose={() => setCancelHandoverOpen(false)}
          onCancelled={() => loadData()}
        />

        {/* Thẩm định & bàn giao nhận cây — dùng chung với trang danh sách */}
        <HandoverAssessModal
          orderId={handoverOrderId}
          onClose={() => setHandoverOrderId(null)}
          onChanged={() => loadData(true)}
        />
      </div>

      {/* Modal: Trả lại add-on đã thanh toán */}
      <RefundAddonModal
        orderId={order?.id ?? null}
        addon={refundAddon}
        onClose={() => setRefundAddon(null)}
        onRefunded={async () => {
          setRefundAddon(null);
          if (!order) return;
          try {
            setAddons(await providerApi.listAddons(order.id));
          } catch {
            /* danh sách cũ vẫn hiện; lần tải trang sau sẽ đúng */
          }
        }}
      />

      {/* Modal: Phiếu báo đã chuyển tiền */}
      {order && (
        <PaymentClaimsModal
          open={paymentClaimsModalOpen}
          onClose={() => setPaymentClaimsModalOpen(false)}
          orderId={order.id}
          orderCode={order.orderCode}
        />
      )}

      {/* Modal: Create Addon Proposal */}
      <Modal
        title={
          <div className="flex items-center gap-2 text-base font-bold text-[#1E1B2E]">
            <AppstoreAddOutlined className="text-[#6027D2]" />
            <span>Đề xuất dịch vụ thêm ngoài gói</span>
          </div>
        }
        open={addonModalOpen}
        onCancel={() => {
          if (!addonSubmitting) setAddonModalOpen(false);
        }}
        footer={null}
        width={720}
        centered
      >
        <div className="space-y-4 pt-3">
          <p className="text-xs text-[#6E6A8A]">
            Gửi đề xuất bổ sung dịch vụ (phun thuốc trị nấm, thay giá thể, phân bón vi lượng...). Khách hàng sẽ nhận thông báo trên App để duyệt và thanh toán.
          </p>

          <div>
            <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
              Chậu lan áp dụng
            </label>
            <Select
              className="w-full"
              placeholder="Toàn bộ đơn hàng (hoặc chọn chậu cụ thể)"
              value={addonPlantId}
              onChange={(val) => setAddonPlantId(val)}
              allowClear
              options={[
                { value: '', label: 'Toàn bộ đơn hàng' },
                // Cây bị từ chối lúc nhận đã ở lại nhà khách → không áp add-on được (BE: PLANT_NOT_IN_ORDER).
                ...(order?.plants || [])
                  .filter((p: any) => p.handoverDecision !== 'REJECT')
                  .map((p: any) => ({
                    value: p.id,
                    label: `Chậu: ${p.name || 'Không tên'} (${p.speciesName || 'Lan'})`,
                  })),
              ]}
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
              Tiêu đề dịch vụ phát sinh <span className="text-rose-500">*</span>
            </label>
            <Input
              placeholder="VD: Thay giá thể chống úng rễ, Phun nano bạc trị đốm lá..."
              value={addonTitle}
              onChange={(e) => setAddonTitle(e.target.value)}
              className="!rounded-xl"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
              Lý do đề xuất & Hiện trạng phát hiện <span className="text-rose-500">*</span>
            </label>
            <Input.TextArea
              rows={3}
              placeholder="Mô tả chi tiết nguyên nhân phát sinh dịch vụ, tình trạng của cây hiện tại..."
              value={addonReason}
              onChange={(e) => setAddonReason(e.target.value)}
              className="!rounded-xl"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                Giá dịch vụ nhà vườn nhận (VNĐ) <span className="text-rose-500">*</span>
              </label>
              <Input
                type="number"
                placeholder="VD: 150000"
                value={addonPrice}
                onChange={(e) => setAddonPrice(e.target.value)}
                className="!rounded-xl"
              />
              <span className="text-[11px] text-[#8B86A4] mt-0.5 block">
                Khách sẽ thanh toán thêm 6% phí nền tảng
              </span>
            </div>

            <div className="bg-[#FAF8FE] p-3 rounded-xl border border-[#ECE7FA] text-xs">
              <span className="text-[#8B86A4] block text-[11px]">Dự tính khách thanh toán:</span>
              <p className="text-base font-bold text-[#6027D2] mt-1">
                {addonPrice && !isNaN(Number(addonPrice))
                  ? `${Math.round(Number(addonPrice) * 1.06).toLocaleString('vi-VN')} VNĐ`
                  : '-- VNĐ'}
              </p>
            </div>
          </div>

          {/* Photo Upload */}
          <div>
            <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
              Ảnh minh chứng hiện trạng (tối đa 5 ảnh)
            </label>
            <div className="flex flex-wrap gap-2 mb-2">
              {addonPhotoUrls.map((url, idx) => (
                <div key={idx} className="relative group">
                  <Image
                    src={url}
                    alt={`Photo ${idx}`}
                    width={70}
                    height={70}
                    className="rounded-lg object-cover border border-[#ECE7FA]"
                  />
                  <button
                    type="button"
                    onClick={() => setAddonPhotoUrls((prev) => prev.filter((_, i) => i !== idx))}
                    className="absolute -top-1.5 -right-1.5 bg-rose-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs shadow-sm"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            {addonPhotoUrls.length < 5 && (
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-dashed border-[#DDD6FE] text-[#6027D2] bg-[#FAF8FE] hover:bg-[#F3EFFF] cursor-pointer text-xs font-semibold">
                <UploadOutlined />
                <span>{addonUploading ? 'Đang tải ảnh...' : 'Tải thêm ảnh'}</span>
                <input
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={handleUploadAddonPhoto}
                  disabled={addonUploading}
                />
              </label>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#ECE7FA]">
            <Button onClick={() => setAddonModalOpen(false)} disabled={addonSubmitting}>
              Hủy
            </Button>
            <Button
              type="primary"
              loading={addonSubmitting}
              onClick={handleCreateAddon}
              className="!rounded-xl !bg-[#6027D2]"
            >
              Gửi đề xuất
            </Button>
          </div>
        </div>
      </Modal>

      {/* Modal: Complete Addon */}
      <Modal
        title={
          <div className="flex items-center gap-2 text-base font-bold text-[#1E1B2E]">
            <CheckCircleOutlined className="text-emerald-600" />
            <span>Nghiệm thu hoàn tất: {selectedAddonForComplete?.title}</span>
          </div>
        }
        open={completeModalOpen}
        onCancel={() => {
          if (!completeSubmitting) setCompleteModalOpen(false);
        }}
        footer={null}
        width={680}
        centered
      >
        <div className="space-y-4 pt-3">
          <p className="text-xs text-[#6E6A8A]">
            Tải lên ít nhất 1 ảnh chụp kết quả sau khi đã hoàn thành dịch vụ thêm để khách hàng nghiệm thu.
          </p>

          <div>
            <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
              Mô tả công việc đã làm <span className="text-rose-500">* (tối thiểu 10 ký tự)</span>
            </label>
            <Input.TextArea
              rows={3}
              maxLength={1000}
              showCount
              placeholder="VD: Đã thay xong giá thể thông thoáng, cắt tỉa và khử trùng rễ úng, bổ sung phân kích rễ..."
              value={completeNote}
              onChange={(e) => setCompleteNote(e.target.value)}
              className="!rounded-xl"
            />
          </div>

          {selectedAddonForComplete?.plant && (
            <div className="p-3 rounded-xl bg-purple-50/70 border border-purple-100 space-y-2">
              <label className="block text-xs font-semibold text-[#1E1B2E]">
                Tình trạng cây sau khi hoàn thành <span className="text-rose-500">*</span>
                <span className="text-purple-700 font-normal ml-1">
                  ({selectedAddonForComplete.plant.name || 'Cây trong đề xuất'})
                </span>
              </label>
              <PlantHealthPicker value={completePlantHealth} onChange={setCompletePlantHealth} />
            </div>
          )}

          <div>
            <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
              Ảnh nghiệm thu kết quả <span className="text-rose-500">*</span>
            </label>
            <div className="flex flex-wrap gap-2 mb-2">
              {completePhotoUrls.map((url, idx) => (
                <div key={idx} className="relative group">
                  <Image
                    src={url}
                    alt={`Complete photo ${idx}`}
                    width={70}
                    height={70}
                    className="rounded-lg object-cover border border-[#ECE7FA]"
                  />
                  <button
                    type="button"
                    onClick={() => setCompletePhotoUrls((prev) => prev.filter((_, i) => i !== idx))}
                    className="absolute -top-1.5 -right-1.5 bg-rose-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs shadow-sm"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            {completePhotoUrls.length < 5 && (
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-dashed border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 cursor-pointer text-xs font-semibold">
                <UploadOutlined />
                <span>{completeUploading ? 'Đang tải ảnh...' : 'Tải ảnh nghiệm thu'}</span>
                <input
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={handleUploadCompletePhoto}
                  disabled={completeUploading}
                />
              </label>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#ECE7FA]">
            <Button onClick={() => setCompleteModalOpen(false)} disabled={completeSubmitting}>
              Đóng
            </Button>
            <Button
              type="primary"
              loading={completeSubmitting}
              onClick={handleSubmitCompleteAddon}
              className="!rounded-xl !bg-[#059669]"
            >
              Xác nhận hoàn tất
            </Button>
          </div>
        </div>
      </Modal>

      {/* Modal: View Contract */}
      <Modal
        title={
          <div className="flex items-center gap-2 text-base font-bold text-[#1E1B2E]">
            <FileProtectOutlined className="text-[#6027D2]" />
            <span>Hợp đồng dịch vụ chăm sóc {contractData?.agreementNo ? `- ${contractData.agreementNo}` : ''}</span>
          </div>
        }
        open={contractModalOpen}
        onCancel={() => setContractModalOpen(false)}
        width={840}
        centered
        footer={
          canProviderSign && contractData && !contractLoading ? (
            <div className="flex items-center justify-between gap-3 pt-2 flex-wrap">
              <Checkbox
                checked={confirmSignChecked}
                disabled={!contractRead.reachedEnd}
                onChange={(e) => setConfirmSignChecked(e.target.checked)}
                className="text-xs"
              >
                {contractRead.reachedEnd ? (
                  'Tôi đã đọc và đồng ý toàn bộ điều khoản hợp đồng.'
                ) : (
                  <span className="text-[#B45309]">Lướt hết hợp đồng tới cuối để có thể ký.</span>
                )}
              </Checkbox>
              <div className="flex items-center gap-2">
                <Button onClick={() => setContractModalOpen(false)} className="!rounded-xl">
                  Đóng
                </Button>
                <Button
                  type="primary"
                  icon={<FormOutlined />}
                  loading={signingContract}
                  disabled={!contractRead.reachedEnd || !confirmSignChecked}
                  onClick={handleSignContract}
                  className="!rounded-xl !font-semibold"
                >
                  Ký hợp đồng
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between pt-2">
              <span className="text-xs text-[#8B86A4]">
                Trạng thái: <strong>{contractData?.status || 'Chưa xác định'}</strong>
              </span>
              <Button onClick={() => setContractModalOpen(false)} className="!rounded-xl">
                Đóng
              </Button>
            </div>
          )
        }
      >
        {contractLoading ? (
          <div className="py-12 text-center">
            <Spin size="large" />
            <p className="mt-3 text-xs text-[#8B86A4]">Đang tải hợp đồng...</p>
          </div>
        ) : contractData ? (
          // Cùng nội dung hợp đồng với trang danh sách đơn (ContractDocument); khung cuộn giữ để biết đã lướt hết trước khi ký.
          <div ref={contractRead.ref} onScroll={contractRead.onScroll} className="max-h-[70vh] overflow-y-auto pr-1">
            <ContractDocument contractData={contractData} orderStatus={order?.status} />
          </div>
        ) : null}
      </Modal>

      {/* Modal: Return Handover */}
      <Modal
        title={
          returnView === 'cancel' ? (
            <div className="flex items-center gap-2 text-base font-bold text-[#1E1B2E]">
              <Button
                size="small"
                aria-label="Quay lại ghi nhận trả cây"
                icon={<ArrowLeftOutlined />}
                onClick={() => setReturnView('record')}
                className="!rounded-lg"
              />
              <span>Không giao được cây · Đơn {order.orderCode}</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-base font-bold text-[#1E1B2E]">
              <AuditOutlined className="text-[#6027D2]" />
              <span>Thẩm định hiện trạng & Bàn giao trả cây</span>
            </div>
          )
        }
        open={returnModalOpen}
        onCancel={() => setReturnModalOpen(false)}
        width={800}
        centered
        footer={
          returnView === 'cancel' ? null : (
          <div className="flex flex-col gap-3 pt-2">
          {/* Số tiền vườn dự kiến nhận — ngay trên nút gửi khách xác nhận. */}
          <ReturnPayoutPreview order={order} addons={addons} />
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <Button
              type="link"
              onClick={() => setReturnView('cancel')}
              className="!px-0 !text-[#B45309] !font-bold"
            >
              Không giao được cây?
            </Button>
            <div className="flex items-center gap-2">
              <Button onClick={() => setReturnModalOpen(false)}>Đóng</Button>
              <Button
                type="primary"
                loading={completingReturn}
                onClick={handleCompleteReturn}
                className="!rounded-xl !bg-[#6027D2]"
              >
                Hoàn tất & Gửi khách xác nhận
              </Button>
            </div>
          </div>
          </div>
          )
        }
      >
        {returnView === 'cancel' ? (
          <ReturnCancelPanel
            order={order}
            onClose={() => setReturnModalOpen(false)}
            onCancelled={() => {
              setReturnModalOpen(false);
              loadData(true);
            }}
          />
        ) : (
        <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1 pt-2">
          {returnPlants.map((plant: any, idx: number) => {
            const form = returnPlantForms[plant.id] || {
              leafCondition: '',
              rootCondition: '',
              hasPest: false,
              note: '',
              photoUrls: [],
              saved: false,
            };

            return (
              <div key={plant.id} className="p-4 rounded-2xl bg-[#FAF8FE] border border-[#ECE7FA] space-y-3">
                <div className="flex items-center justify-between">
                  <h5 className="font-bold text-sm text-[#1E1B2E]">
                    Chậu #{idx + 1}: {plant.name}
                  </h5>
                  {form.saved && (
                    <Tag color="success" icon={<CheckCircleOutlined />}>
                      Đã lưu thẩm định
                    </Tag>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                      Tình trạng lá <span className="text-rose-500">*</span>
                    </label>
                    <Input
                      placeholder="VD: Lá xanh tốt, không bị vàng..."
                      value={form.leafCondition}
                      onChange={(e) =>
                        setReturnPlantForms((prev) => ({
                          ...prev,
                          [plant.id]: { ...prev[plant.id], leafCondition: e.target.value, saved: false },
                        }))
                      }
                      className="!rounded-xl"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                      Tình trạng rễ <span className="text-rose-500">*</span>
                    </label>
                    <Input
                      placeholder="VD: Rễ phát triển mạnh, đầu rễ xanh..."
                      value={form.rootCondition}
                      onChange={(e) =>
                        setReturnPlantForms((prev) => ({
                          ...prev,
                          [plant.id]: { ...prev[plant.id], rootCondition: e.target.value, saved: false },
                        }))
                      }
                      className="!rounded-xl"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                    Ảnh tình trạng cây lúc trả <span className="text-rose-500">*</span>{' '}
                    <span className="font-normal text-[#8B86A4]">
                      ({(form.photoUrls || []).length}/{MAX_RETURN_PHOTOS} ảnh)
                    </span>
                  </label>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <Image.PreviewGroup>
                      {(form.photoUrls || []).map((url, photoIdx) => (
                        <div key={`${url}-${photoIdx}`} className="relative group">
                          <Image
                            src={url}
                            alt={`Ảnh trả cây #${photoIdx + 1}`}
                            width={84}
                            height={84}
                            className="rounded-xl object-cover border border-[#ECE7FA]"
                          />
                          <button
                            type="button"
                            title="Xoá ảnh này"
                            onClick={() =>
                              setReturnPlantForms((prev) => ({
                                ...prev,
                                [plant.id]: {
                                  ...prev[plant.id],
                                  photoUrls: (prev[plant.id]?.photoUrls || []).filter((_, i) => i !== photoIdx),
                                  saved: false,
                                },
                              }))
                            }
                            className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-500 text-white text-xs font-bold flex items-center justify-center shadow hover:bg-rose-600 cursor-pointer"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </Image.PreviewGroup>

                    {(form.photoUrls || []).length < MAX_RETURN_PHOTOS && (
                      <label
                        className={`inline-flex flex-col items-center justify-center gap-1 w-[84px] h-[84px] rounded-xl bg-white border border-dashed border-[#C4B5FD] text-[11px] font-semibold text-[#6027D2] text-center px-1 ${
                          uploadingReturnPlantId ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-[#F5F3FF]'
                        }`}
                      >
                        {uploadingReturnPlantId === plant.id ? <Spin size="small" /> : <UploadOutlined className="text-base" />}
                        <span className="whitespace-nowrap">{(form.photoUrls || []).length > 0 ? 'Thêm ảnh' : 'Tải ảnh lên'}</span>
                        <input
                          type="file"
                          multiple
                          // Đang tải ảnh thì khoá: tránh chọn thêm khi lượt trước chưa xong (lệch spinner, ảnh chen thứ tự).
                          disabled={!!uploadingReturnPlantId}
                          accept="image/jpeg,image/png,image/webp"
                          style={{ display: 'none' }}
                          onChange={(e) => {
                            handleUploadReturnPhotos(plant.id, e.target.files);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                    Ghi chú thêm
                  </label>
                  <Input
                    placeholder="Ghi chú thêm về chậu lan khi bàn giao lại cho khách..."
                    value={form.note}
                    onChange={(e) =>
                      setReturnPlantForms((prev) => ({
                        ...prev,
                        [plant.id]: { ...prev[plant.id], note: e.target.value, saved: false },
                      }))
                    }
                    className="!rounded-xl"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <Checkbox
                    checked={form.hasPest}
                    onChange={(e) =>
                      setReturnPlantForms((prev) => ({
                        ...prev,
                        [plant.id]: { ...prev[plant.id], hasPest: e.target.checked, saved: false },
                      }))
                    }
                  >
                    <span className="text-xs text-rose-600 font-medium">Có dấu hiệu sâu bệnh</span>
                  </Checkbox>

                  <Button
                    size="small"
                    type="primary"
                    loading={savingReturnPlantId === plant.id}
                    onClick={() => handleSaveReturnPlant(plant.id)}
                    className="!rounded-xl !bg-[#6027D2] text-xs font-semibold"
                  >
                    Lưu thẩm định chậu này
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        )}
      </Modal>

      {/* Dispute Room Modal */}
      <Modal
        title={
          <div className="flex items-center gap-2">
            <ExclamationCircleOutlined className="text-rose-600 text-lg" />
            <span className="font-bold text-[#1E1B2E]">Hồ sơ tranh chấp — Đơn #{order?.orderCode || '---'}</span>
          </div>
        }
        open={disputeModalOpen}
        onCancel={() => setDisputeModalOpen(false)}
        footer={null}
        width={720}
        centered
      >
        <div className="space-y-4 pt-2 max-h-[75vh] overflow-y-auto pr-1">
          {disputeLoading ? (
            <div className="py-12 text-center">
              <Spin />
              <p className="text-xs text-[#8B86A4] mt-2">Đang tải hồ sơ tranh chấp...</p>
            </div>
          ) : !disputeDetail ? (
            <div className="p-6 rounded-2xl bg-gray-50 border border-gray-100 text-center text-xs text-gray-500">
              Chưa có dữ liệu tranh chấp cho đơn hàng này.
            </div>
          ) : (
            <>
              {/* Status Banner */}
              <div
                className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                  disputeDetail.status === 'NEGOTIATING'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : disputeDetail.status === 'ADMIN_REVIEW'
                    ? 'bg-purple-50 border-purple-200 text-purple-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                <div className="flex items-center justify-between font-bold">
                  <span>
                    Trạng thái:{' '}
                    {disputeDetail.status === 'NEGOTIATING'
                      ? '⚡ Đang trong thời gian 3 ngày tự thương lượng'
                      : disputeDetail.status === 'ADMIN_REVIEW'
                      ? '⚖️ Đang chờ Ban quản trị (Admin) phân xử'
                      : '✓ Tranh chấp đã được giải quyết'}
                  </span>
                  <Tag
                    color={
                      disputeDetail.status === 'NEGOTIATING'
                        ? 'orange'
                        : disputeDetail.status === 'ADMIN_REVIEW'
                        ? 'purple'
                        : 'green'
                    }
                  >
                    {disputeDetail.status === 'NEGOTIATING' ? 'Đang thương lượng' : disputeDetail.status === 'ADMIN_REVIEW' ? 'Chờ admin phân xử' : 'Đã giải quyết'}
                  </Tag>
                </div>
                {disputeDetail.status === 'NEGOTIATING' && disputeDetail.negotiationDueAt && (
                  <p className="text-[11px] text-amber-800">
                    Hạn tự thương lượng: <strong>{new Date(disputeDetail.negotiationDueAt).toLocaleString('vi-VN')}</strong>.
                    Nếu quá hạn không đạt thoả thuận, hệ thống sẽ tự chuyển hồ sơ lên Admin phân xử.
                  </p>
                )}
                {disputeDetail.status === 'ADMIN_REVIEW' && (
                  <p className="text-[11px] text-purple-800">
                    Hồ sơ đã chuyển lên Ban quản trị xem xét. Dự kiến kết quả:{' '}
                    <strong>{disputeDetail.adminDueAt ? new Date(disputeDetail.adminDueAt).toLocaleString('vi-VN') : 'Sớm nhất'}</strong>.
                  </p>
                )}
                {disputeDetail.status === 'RESOLVED' && (
                  <div className="space-y-1 text-[11px] text-emerald-800">
                    <p>
                      Kết quả: <strong>{disputeDetail.outcome === 'AGREED' ? 'Hai bên đã thống nhất đề xuất' : disputeDetail.outcome === 'WITHDRAWN' ? 'Khách hàng đã rút khiếu nại' : 'Admin đã ra quyết định'}</strong>
                      {disputeDetail.customerReceives && (
                        <span> · Khách nhận bồi hoàn: <strong>{Number(disputeDetail.customerReceives).toLocaleString('vi-VN')} VNĐ</strong></span>
                      )}
                    </p>
                    {disputeDetail.declaredForfeitAmount && Number(disputeDetail.declaredForfeitAmount) > 0 && (
                      <p className="text-amber-800 font-medium">
                        🛡️ Nhà vườn được nhận tiền bảo đảm khai giá (do khách khiếu nại sai): <strong className="text-amber-900">+{Number(disputeDetail.declaredForfeitAmount).toLocaleString('vi-VN')} VNĐ</strong>
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Dispute Reason & Details */}
              <div className="p-3.5 rounded-xl bg-gray-50 border border-gray-200 space-y-2 text-xs">
                <div>
                  <span className="text-gray-500 font-medium">Lý do khiếu nại từ khách hàng:</span>
                  <p className="font-bold text-[#1E1B2E] text-sm mt-0.5">{disputeDetail.reason}</p>
                </div>
                {disputeDetail.description && (
                  <div>
                    <span className="text-gray-500 font-medium">Chi tiết phản ánh:</span>
                    <p className="text-[#333] whitespace-pre-wrap mt-0.5 bg-white p-2.5 rounded-lg border border-gray-100">
                      {disputeDetail.description}
                    </p>
                  </div>
                )}
                {disputeDetail.plants && disputeDetail.plants.length > 0 && (
                  <div>
                    <span className="text-gray-500 font-medium">Cây bị khiếu nại:</span>
                    <div className="flex flex-wrap gap-2 mt-1">
                      {disputeDetail.plants.map((p, idx) => (
                        <div key={idx} className="px-2.5 py-1 rounded-lg bg-white border border-gray-200 text-xs flex items-center gap-2">
                          <span className="font-semibold text-rose-700">🌿 {p.name || `Cây #${idx + 1}`}</span>
                          {p.compensationCap && (
                            <span className="text-[11px] text-gray-500">
                              (Trần đền: {Number(p.compensationCap).toLocaleString('vi-VN')} đ)
                            </span>
                          )}
                          {p.verdict && (
                            <Tag color={p.verdict === 'UPHELD' ? 'red' : 'default'} className="!m-0 !text-[10px]">
                              {p.verdict === 'UPHELD' ? 'Chấp nhận lỗi' : 'Bác bỏ'}
                            </Tag>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Caps Info */}
              {disputeDetail.caps && (
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
                    <span className="text-blue-700 font-medium block">Trần hoàn tiền công tối đa:</span>
                    <strong className="text-base font-bold text-blue-900 mt-0.5 block">
                      {Number(disputeDetail.caps.refundCap).toLocaleString('vi-VN')} VNĐ
                    </strong>
                  </div>
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                    <span className="text-rose-700 font-medium block">Trần đền bù giá trị cây tối đa:</span>
                    <strong className="text-base font-bold text-rose-900 mt-0.5 block">
                      {Number(disputeDetail.caps.compensationCap).toLocaleString('vi-VN')} VNĐ
                    </strong>
                  </div>
                </div>
              )}

              {/* Evidence Section */}
              <div className="space-y-3">
                <h5 className="text-xs font-bold uppercase tracking-wider text-[#6E6A8A]">
                  Bằng chứng & Hình ảnh hai bên
                </h5>

                {/* Customer Evidence */}
                <div>
                  <span className="text-xs font-semibold text-rose-700 block mb-1.5">
                    Ảnh bằng chứng từ Khách hàng ({disputeDetail.evidence?.customer?.length || 0}):
                  </span>
                  {disputeDetail.evidence?.customer?.length ? (
                    <div className="flex flex-wrap gap-2">
                      {disputeDetail.evidence.customer.map((ev, i) => (
                        <div key={i} className="space-y-1">
                          <Image
                            src={ev.photoUrl}
                            alt="Ảnh khách"
                            width={72}
                            height={72}
                            className="rounded-lg object-cover border border-rose-200"
                          />
                          {ev.caption && <p className="text-[10px] text-gray-500 max-w-[72px] truncate">{ev.caption}</p>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-gray-400 italic">Chưa có ảnh từ khách.</p>
                  )}
                </div>

                {/* Handover objection if any */}
                {disputeDetail.handoverObjection && (
                  <div className="p-2.5 rounded-lg bg-orange-50 border border-orange-200 text-xs">
                    <span className="font-semibold text-orange-900 block">Ý kiến khách ghi lúc nhận cây:</span>
                    {disputeDetail.handoverObjection.note && (
                      <p className="text-orange-800 italic mt-0.5">&ldquo;{disputeDetail.handoverObjection.note}&rdquo;</p>
                    )}
                    {disputeDetail.handoverObjection.photos?.length > 0 && (
                      <div className="flex flex-wrap gap-2 mt-1.5">
                        {disputeDetail.handoverObjection.photos.map((ph, idx) => (
                          <Image key={idx} src={ph.photoUrl} width={60} height={60} className="rounded-lg object-cover" />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Provider Evidence */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-semibold text-emerald-800">
                      Ảnh bằng chứng từ Nhà vườn ({disputeDetail.evidence?.provider?.length || 0}):
                    </span>
                    {disputeDetail.status !== 'RESOLVED' && (
                      <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6027D2] cursor-pointer hover:underline">
                        <UploadOutlined />
                        <span>{disputeEvidenceUploading ? 'Đang nộp...' : '+ Nộp thêm ảnh bằng chứng'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          disabled={disputeEvidenceUploading}
                          onChange={handleUploadProviderEvidence}
                          style={{ display: "none" }}
                        />
                      </label>
                    )}
                  </div>
                  {disputeDetail.evidence?.provider?.length ? (
                    <div className="flex flex-wrap gap-2">
                      {disputeDetail.evidence.provider.map((ev, i) => (
                        <div key={i} className="space-y-1">
                          <Image
                            src={ev.photoUrl}
                            alt="Ảnh nhà vườn"
                            width={72}
                            height={72}
                            className="rounded-lg object-cover border border-emerald-200"
                          />
                          {ev.caption && <p className="text-[10px] text-gray-500 max-w-[72px] truncate">{ev.caption}</p>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-gray-400 italic">Vườn chưa nộp thêm ảnh bằng chứng.</p>
                  )}
                </div>
              </div>

              {/* Negotiation Offers History */}
              <div className="space-y-3 pt-3 border-t border-gray-100">
                <h5 className="text-xs font-bold uppercase tracking-wider text-[#6E6A8A]">
                  Lịch sử đề xuất thương lượng ({disputeDetail.offers?.length || 0})
                </h5>
                {disputeDetail.offers?.length === 0 ? (
                  <p className="text-xs text-gray-400 italic">Chưa có đề xuất thương lượng nào.</p>
                ) : (
                  <div className="space-y-2.5">
                    {disputeDetail.offers.map((off) => (
                      <div
                        key={off.id}
                        className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                          off.status === 'ACCEPTED'
                            ? 'bg-emerald-50 border-emerald-200'
                            : off.status === 'PENDING'
                            ? 'bg-white border-[#6027D2]/30 shadow-xs'
                            : 'bg-gray-50 border-gray-200 opacity-70'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[#1E1B2E]">
                            {off.proposedBy === 'PROVIDER' ? '🏡 Đề xuất từ Nhà vườn' : '👤 Đề xuất từ Khách hàng'}
                          </span>
                          <Tag
                            color={
                              off.status === 'ACCEPTED'
                                ? 'green'
                                : off.status === 'PENDING'
                                ? 'gold'
                                : 'default'
                            }
                            className="!m-0"
                          >
                            {off.status === 'ACCEPTED'
                              ? 'Đã đồng ý'
                              : off.status === 'PENDING'
                              ? 'Đang chờ duyệt'
                              : 'Đã bị thay thế'}
                          </Tag>
                        </div>
                        <div className="grid grid-cols-3 gap-2 py-1 bg-white/70 p-2 rounded-lg border border-gray-100">
                          <div>
                            <span className="text-[11px] text-gray-500 block">Hoàn tiền công:</span>
                            <strong className="text-gray-900">{Number(off.refundAmount).toLocaleString('vi-VN')} đ</strong>
                          </div>
                          <div>
                            <span className="text-[11px] text-gray-500 block">Tiền bồi thường:</span>
                            <strong className="text-gray-900">{Number(off.compensationAmount).toLocaleString('vi-VN')} đ</strong>
                          </div>
                          <div>
                            <span className="text-[11px] text-[#6027D2] font-semibold block">Khách nhận tổng:</span>
                            <strong className="text-emerald-700">{Number(off.customerReceives).toLocaleString('vi-VN')} đ</strong>
                          </div>
                        </div>
                        {off.message && (
                          <p className="text-gray-600 italic text-[11px]">&ldquo;{off.message}&rdquo;</p>
                        )}
                        {/* Action to Accept Customer Offer */}
                        {off.proposedBy === 'CUSTOMER' && off.status === 'PENDING' && disputeDetail.status === 'NEGOTIATING' && (
                          <div className="flex justify-end pt-1">
                            <Button
                              type="primary"
                              size="small"
                              loading={acceptingOfferId === off.id}
                              onClick={() => handleAcceptOffer(off.id)}
                              className="!rounded-lg !bg-emerald-600 hover:!bg-emerald-700 !font-semibold text-xs"
                            >
                              Đồng ý đề xuất này & Kết thúc tranh chấp
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Form to submit a new offer */}
              {disputeDetail.status === 'NEGOTIATING' && (
                <div className="pt-3 border-t border-gray-100 space-y-3 bg-[#FAF8FE] p-3.5 rounded-xl border border-[#ECE7FA]">
                  <h5 className="text-xs font-bold uppercase tracking-wider text-[#6027D2]">
                    Gửi đề xuất thương lượng mới cho khách hàng
                  </h5>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                        Hoàn lại tiền công (VNĐ)
                      </label>
                      <Input
                        placeholder="VD: 200000"
                        value={disputeOfferRefund}
                        onChange={(e) => setDisputeOfferRefund(e.target.value.replace(/\D/g, ''))}
                        className="!rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                        Tiền đền bù hoa lan (VNĐ)
                      </label>
                      <Input
                        placeholder="VD: 500000"
                        value={disputeOfferCompensation}
                        onChange={(e) => setDisputeOfferCompensation(e.target.value.replace(/\D/g, ''))}
                        className="!rounded-xl"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-[#1E1B2E] block mb-1">
                      Lời nhắn / Thuyết minh đề xuất
                    </label>
                    <Input.TextArea
                      rows={2}
                      maxLength={500}
                      placeholder="VD: Nhà vườn xin lỗi vì sơ suất và xin hỗ trợ đền bù phần giá trị cây kèm hoàn tiền công chăm sóc..."
                      value={disputeOfferMessage}
                      onChange={(e) => setDisputeOfferMessage(e.target.value)}
                      className="!rounded-xl"
                    />
                  </div>
                  <div className="flex justify-end pt-1">
                    <Button
                      type="primary"
                      loading={disputeOfferSubmitting}
                      onClick={handleSubmitOffer}
                      className="!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold text-xs"
                    >
                      Gửi đề xuất thương lượng
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </Modal>

      {/* Modal: VietQR Security Deposit */}
      <Modal
        title={
          <div className="flex items-center gap-2 text-base font-bold text-[#1E1B2E]">
            <DollarOutlined className="text-[#D97706]" />
            <span>Nộp tiền bảo lãnh trách nhiệm (Ký quỹ nhận cây)</span>
          </div>
        }
        open={depositModalOpen}
        onCancel={() => setDepositModalOpen(false)}
        footer={[
          <Button key="close" onClick={() => setDepositModalOpen(false)} className="!rounded-xl">
            Đóng
          </Button>,
          <Button
            key="refresh"
            type="primary"
            onClick={async () => {
              await loadData();
              setDepositModalOpen(false);
            }}
            className="!rounded-xl !bg-[#6027D2]"
          >
            Tôi đã chuyển khoản xong
          </Button>,
        ]}
        width={460}
      >
        <div className="py-2">
          {depositLoading ? (
            <div className="py-12 text-center">
              <Spin size="small" />
              <p className="mt-2 text-xs text-[#8B86A4]">Đang khởi tạo mã VietQR bảo lãnh...</p>
            </div>
          ) : depositQrData ? (
            <div className="space-y-4 text-center">
              <div className="p-4 bg-white rounded-2xl border border-[#ECE7FA] inline-block shadow-xs">
                <img
                  src={depositQrData.qrImageUrl}
                  alt="VietQR nộp tiền bảo lãnh"
                  className="w-56 h-56 mx-auto object-contain rounded-xl"
                />
                <p className="text-[11px] text-[#8B86A4] mt-2">
                  Quét mã QR bằng App ngân hàng bất kỳ để chuyển khoản tự động
                </p>
              </div>

              <div className="p-3.5 rounded-xl bg-[#FAF8FE] border border-[#ECE7FA] text-left text-xs space-y-2">
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-[#6E6A8A]">Số tiền bảo lãnh:</span>
                  <strong className="text-[#6027D2] text-sm">
                    {Number(depositQrData.amount || 0).toLocaleString('vi-VN')} VNĐ
                  </strong>
                </div>
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-[#6E6A8A]">Ngân hàng:</span>
                  <span className="font-semibold text-[#1E1B2E]">{depositQrData.bankBin || 'Hệ thống Napas'}</span>
                </div>
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-[#6E6A8A]">Số tài khoản:</span>
                  <strong className="font-mono text-[#1E1B2E]">{depositQrData.bankAccountNumber}</strong>
                </div>
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-[#6E6A8A]">Chủ tài khoản:</span>
                  <span className="font-semibold text-[#1E1B2E]">{depositQrData.bankAccountName}</span>
                </div>
                <div className="pt-1.5 border-t border-[#ECE7FA]">
                  <span className="text-[#6E6A8A] block mb-0.5">Nội dung chuyển khoản (bắt buộc):</span>
                  <div className="p-2 rounded-lg bg-white border border-[#DDD6FE] font-mono font-bold text-xs text-[#6027D2] select-all">
                    {depositQrData.transferContent}
                  </div>
                </div>
              </div>

              <div className="text-[11px] text-[#92400E] bg-amber-50 p-2.5 rounded-xl border border-amber-200 text-left">
                💡 <strong>Lưu ý:</strong> Khoản tiền bảo lãnh này được hệ thống tạm giữ an toàn trong suốt thời gian chăm sóc và sẽ được hoàn trả lại 100% cho nhà vườn khi hoàn tất bàn giao trả cây.
              </div>
            </div>
          ) : (
            <p className="text-center text-xs text-[#8B86A4] py-6">Chưa có thông tin VietQR.</p>
          )}
        </div>
      </Modal>
    </div>
  );
}
