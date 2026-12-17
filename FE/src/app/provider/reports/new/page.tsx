'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeftOutlined,
  CameraOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  FileTextOutlined,
  SendOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Select,
  Spin,
  Switch,
  message,
} from 'antd';
import { getApiErrorCode } from '@/lib/api';
import { useAuthStore } from '@/lib/auth.store';
import { COMMITTED_METRICS, COMMITTED_METRIC_LABELS, CommittedMetric, MONITORING_COMMITMENT_LABELS, MonitoringCommitment, PackageCarePlan } from '@/lib/care-plan';
import { OrderCareCalendar, ddmm, getOrderCareCalendar } from '@/lib/order-care-calendar';
import {
  CareEvidenceType,
  CareReportSchedule,
  CreateCareReportPayload,
  CreateCareReportPhotoPayload,
  OrderItem,
  OrderPlantSummary,
  OverallHealth,
  PartCondition,
  ProviderProfileResponse,
  SubstrateMoisture,
  providerApi,
} from '@/lib/provider.api';
import ProviderHeader from '../../components/ProviderHeader';
import ProviderSidebar from '../../components/ProviderSidebar';

const EVIDENCE_LABELS: Record<CareEvidenceType, string> = {
  OVERVIEW: 'Ảnh toàn cảnh',
  LEAF: 'Ảnh cận lá',
  STEM: 'Ảnh cận thân',
  ROOT: 'Ảnh cận rễ',
  SUBSTRATE: 'Ảnh giá thể',
};

const EVIDENCE_ORDER: CareEvidenceType[] = ['OVERVIEW', 'LEAF', 'STEM', 'ROOT', 'SUBSTRATE'];
// Mục cam kết ảnh → loại ảnh (BE COMMITMENT_EVIDENCE_TYPE).
const COMMITMENT_EVIDENCE: Partial<Record<MonitoringCommitment, CareEvidenceType>> = { LEAF_PHOTO: 'LEAF', STEM_PHOTO: 'STEM', ROOT_PHOTO: 'ROOT', SUBSTRATE_PHOTO: 'SUBSTRATE' };

/** Câu tiếng Việt cho lỗi nộp báo cáo kỳ của BE (care-reports.service). Mã lạ → null, hiện message gốc. */
// Interceptor api.ts thay message bằng câu chung, mã gốc nằm ở rawCode → đọc mã bằng getApiErrorCode.
function reportErrorText(err: unknown): string | null {
  const code = getApiErrorCode(err);
  const data = (err as { response?: { data?: { details?: { item?: string; plantName?: string | null; source?: string }[] } } })?.response?.data;
  switch (code) {
    case 'REPORT_COMMITMENT_MISSING':
      // source RISK_FLAG = ảnh cận bộ phận ghi trên cờ rủi ro của cây (BE c123795).
      return 'Còn thiếu ảnh bắt buộc: ' + (data?.details ?? []).map((d) => `${MONITORING_COMMITMENT_LABELS[d.item as MonitoringCommitment] ?? d.item ?? ''}${d.plantName ? ` (${d.plantName}${d.source === 'RISK_FLAG' ? ', cây gắn cờ rủi ro' : ''})` : ''}`).join(', ') + '.';
    case 'REPORT_PHOTO_DUPLICATE':
      return 'Có ảnh bị dùng 2 lần trong báo cáo. Mỗi ô cần một ảnh khác nhau.';
    case 'REPORT_PHOTO_REUSED':
      return 'Có ảnh đã nộp ở kỳ trước. Vui lòng chụp ảnh mới cho kỳ này.';
    case 'REPORT_PHOTO_UPLOADED_BEFORE_WINDOW':
      return 'Có ảnh tải lên trước ngày mở kỳ này. Vui lòng chụp và tải lại ảnh mới.';
    case 'REPORT_PHOTO_HOST_NOT_ALLOWED':
    case 'REPORT_PHOTO_NOT_FOUND':
      return 'Có ảnh không tìm thấy trên hệ thống. Vui lòng xoá và tải lại ảnh đó.';
    case 'PHOTO_VERIFICATION_UNAVAILABLE':
      return 'Chưa kiểm tra được ảnh lúc này. Vui lòng nộp lại sau ít phút.';
    case 'REPORT_WINDOW_NOT_OPEN':
      return 'Kỳ báo cáo vừa đóng. Vui lòng tải lại trang.';
    case 'PERIOD_ALREADY_SUBMITTED':
      return 'Kỳ này đã được nộp báo cáo.';
    case 'REPORT_PERIOD_NOT_STARTED':
      return 'Chưa tới ngày nộp báo cáo kỳ này.';
    case 'REPORT_METRIC_REQUIRED':
      return 'Còn thiếu chỉ số đo gói đã cam kết. Vui lòng nhập đủ cho từng cây.';
    case 'REPORT_PLANTS_MISMATCH':
      return 'Danh sách cây không khớp với đơn. Vui lòng tải lại trang.';
    default:
      return null;
  }
}

interface PlantFormDraft {
  plantId: string;
  plantName: string;
  tagCode: string | null;
  speciesName?: string | null;
  substrateMoisture: SubstrateMoisture;
  leafCondition: PartCondition;
  rootCondition: PartCondition;
  stemCondition: PartCondition;
  hasPestDisease: boolean;
  overallHealth: OverallHealth;
  note: string;
  leafLengthCm?: number;
  leafCount?: number;
  newRootLengthCm?: number;
  newShootCount?: number;
  flowerSpikeCount?: number;
  budCount?: number;
  flowerCount?: number;
  photos: Record<CareEvidenceType, string[]>;
  // Bộ phận ghi trên cờ rủi ro lúc nhận: mỗi kỳ bắt buộc ảnh cận bộ phận đó (BE c123795, source RISK_FLAG).
  riskParts: Array<'LEAF' | 'STEM' | 'ROOT'>;
}

// Bộ phận cờ rủi ro → mục ảnh cận cùng loại (BE RISK_PART_COMMITMENT).
const RISK_PART_COMMITMENT: Record<'LEAF' | 'STEM' | 'ROOT', MonitoringCommitment> = {
  LEAF: 'LEAF_PHOTO',
  STEM: 'STEM_PHOTO',
  ROOT: 'ROOT_PHOTO',
};

/** BE CareReportPlantDto.photos: 1–8 ảnh mỗi cây, mỗi loại được nhiều ảnh. */
const MAX_PHOTOS_PER_PLANT = 8;
const photoCount = (d: PlantFormDraft) => Object.values(d.photos).reduce((n, list) => n + list.length, 0);

/** Khoảng gói cam kết dưới ô đo; ngoài khoảng tô đỏ (BE gắn cờ environmentCheck khi đọc báo cáo). */
function EnvHint({ value, min, max, unit }: { value?: number | null; min: number; max: number; unit: string }) {
  const out = value != null && (Number(value) < min || Number(value) > max);
  const fmt = (n: number) => n.toLocaleString('vi-VN');
  return (
    <span className={`text-[11px] ${out ? 'text-rose-600 font-semibold' : 'text-[#8B86A4]'}`}>
      Gói cam kết {fmt(min)}–{fmt(max)} {unit}{out ? ' · ngoài khoảng' : ''}
    </span>
  );
}

function createInitialPlantDraft(plant: OrderPlantSummary): PlantFormDraft {
  return {
    plantId: plant.id,
    plantName: plant.name,
    tagCode: plant.tagCode ?? null,
    riskParts: plant.riskParts ?? [],
    speciesName: plant.speciesName,
    substrateMoisture: 'MEDIUM',
    leafCondition: 'GOOD',
    rootCondition: 'GOOD',
    stemCondition: 'GOOD',
    hasPestDisease: false,
    overallHealth: 'GOOD',
    note: '',
    photos: {
      OVERVIEW: [],
      LEAF: [],
      STEM: [],
      ROOT: [],
      SUBSTRATE: [],
    },
  };
}

function NewReportPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadingOrderDetail, setLoadingOrderDetail] = useState(false);

  const [profile, setProfile] = useState<ProviderProfileResponse | null>(null);
  const [inCareOrders, setInCareOrders] = useState<OrderItem[]>([]);
  const [selectedOrderSchedule, setSelectedOrderSchedule] = useState<CareReportSchedule | null>(null);
  const [plantDrafts, setPlantDrafts] = useState<PlantFormDraft[]>([]);
  // Gói chi tiết của đơn (bản chụp lúc đặt) + lịch kỳ báo cáo — null với đơn cũ.
  const [carePlan, setCarePlan] = useState<PackageCarePlan | null>(null);
  const [calendar, setCalendar] = useState<OrderCareCalendar | null>(null);
  const [showMetricErrors, setShowMetricErrors] = useState(false);
  const committed: CommittedMetric[] = carePlan?.committedMetrics ?? [];
  // Luật giám sát: chỉ đơn có khoá monitoringCommitments trong bản chụp gói (BE hasMonitoringRules).
  const commitments: MonitoringCommitment[] = carePlan?.monitoringCommitments ?? [];
  const openPeriod = calendar?.days.find((d) => d.report?.status === 'OPEN')?.report ?? null;
  const periodCode = openPeriod?.periodCode ?? null;
  const waterRequired = commitments.includes('WATER_QUALITY');
  const [missingKeys, setMissingKeys] = useState<Set<string>>(new Set());
  const [uploadingPhotoKey, setUploadingPhotoKey] = useState<string | null>(null);

  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const [form] = Form.useForm();
  const watered = Form.useWatch('watered', form);
  const airTemperature = Form.useWatch('airTemperature', form);
  const airHumidity = Form.useWatch('airHumidity', form);
  const lightIntensity = Form.useWatch('lightIntensity', form);
  const fertilized = Form.useWatch('fertilized', form);
  const waterPh = Form.useWatch('waterPh', form);
  const waterEc = Form.useWatch('waterEc', form);
  const watchedOrderId = Form.useWatch('serviceOrderId', form) as string | undefined;
  const pickedOrder = inCareOrders.find((o) => o.id === watchedOrderId) ?? null;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated) {
      router.replace('/auth/login');
    }
  }, [mounted, isAuthenticated, router]);

  const loadOrderPlants = async (orderId: string) => {
    if (!orderId) {
      setPlantDrafts([]);
      setSelectedOrderSchedule(null);
      setCarePlan(null);
      setCalendar(null);
      return;
    }
    setLoadingOrderDetail(true);
    try {
      const detail = await providerApi.getOrderDetail(orderId);
      const rawPlants: OrderPlantSummary[] = Array.isArray(detail?.plants) ? detail.plants : [];
      const activePlants = rawPlants.filter((p) => p.handoverDecision !== 'REJECT');
      setPlantDrafts(activePlants.map(createInitialPlantDraft));
      setSelectedOrderSchedule(detail?.careReportSchedule ?? null);
      setCarePlan((detail as any)?.packageSnapshot ?? null);
      setCalendar((detail as any)?.packageSnapshot ? await getOrderCareCalendar(orderId).catch(() => null) : null);
      setShowMetricErrors(false);
    } catch {
      message.error('Không thể tải danh sách cây của đơn hàng.');
      setPlantDrafts([]);
      setSelectedOrderSchedule(null);
    } finally {
      setLoadingOrderDetail(false);
    }
  };

  useEffect(() => {
    if (!mounted || !isAuthenticated) return;
    const init = async () => {
      setLoading(true);
      try {
        // Tải HẾT đơn đang chăm sóc (trước đây chỉ 10 đơn đầu → vườn đông đơn không chọn được đơn cũ).
        const [prof, inCare] = await Promise.all([
          providerApi.getProfile().catch(() => null),
          providerApi.listAllOrders('IN_CARE').catch(() => []),
        ]);
        setProfile(prof);
        setInCareOrders(inCare);
      } finally {
        setLoading(false);
      }
    };
    init();
  }, [mounted, isAuthenticated]);

  useEffect(() => {
    const orderIdParam = searchParams.get('orderId');
    if (orderIdParam && mounted && isAuthenticated) {
      form.setFieldsValue({ serviceOrderId: orderIdParam });
      loadOrderPlants(orderIdParam);
    }
  }, [searchParams, form, mounted, isAuthenticated]);

  const updatePlantDraft = (index: number, patch: Partial<PlantFormDraft>) => {
    setPlantDrafts((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const removePlantPhoto = (index: number, type: CareEvidenceType, at: number) => {
    setPlantDrafts((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...item, photos: { ...item.photos, [type]: item.photos[type].filter((_, i) => i !== at) } } : item
      )
    );
  };

  const handleUploadPlantPhotos = async (index: number, type: CareEvidenceType, fileList?: FileList | null) => {
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;
    const room = MAX_PHOTOS_PER_PLANT - photoCount(plantDrafts[index]);
    if (room <= 0) return;
    const picked = files.slice(0, room);
    if (files.length > room) message.warning(`Mỗi cây tối đa ${MAX_PHOTOS_PER_PLANT} ảnh, chỉ tải ${room} ảnh đầu.`);
    setUploadingPhotoKey(`${index}-${type}`);
    try {
      for (const file of picked) {
        const uploaded = await providerApi.uploadDocument(file);
        setPlantDrafts((prev) =>
          prev.map((item, idx) =>
            idx === index && photoCount(item) < MAX_PHOTOS_PER_PLANT
              ? { ...item, photos: { ...item.photos, [type]: [...item.photos[type], uploaded.url] } }
              : item
          )
        );
      }
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể tải ảnh lên.';
      message.error(msg);
    } finally {
      setUploadingPhotoKey(null);
    }
  };

  const handleCreateReport = async (values: any) => {
    if (plantDrafts.length === 0) {
      message.error('Vui lòng chọn đơn hàng có cây đang chăm sóc.');
      return;
    }

    // Gói cam kết đo số nào thì mỗi cây phải có số đó (0 vẫn hợp lệ) — khớp BE checkCommittedMetrics.
    const missingMetric = plantDrafts.find((d) => committed.some((m) => (d as any)[m] === undefined || (d as any)[m] === null));
    if (missingMetric) {
      setShowMetricErrors(true);
      message.error(`Cây "${missingMetric.plantName}" còn thiếu chỉ số gói đã cam kết đo.`);
      return;
    }

    // Mục gói cam kết (khớp BE findCommitmentGaps): thiếu là BE chặn REPORT_COMMITMENT_MISSING.
    const gaps: string[] = [];
    const keys = new Set<string>();
    for (const c of commitments) {
      const type = COMMITMENT_EVIDENCE[c];
      if (type) {
        for (const d of plantDrafts) if (d.photos[type].length === 0) { gaps.push(`${EVIDENCE_LABELS[type]} (${d.plantName})`); keys.add(`${d.plantId}-${type}`); }
      } else if (values.waterPh == null || values.waterEc == null) {
        gaps.push('pH và EC nước tưới');
      }
    }
    // Cây gắn cờ rủi ro lúc nhận: ảnh cận bộ phận đã ghi, mục gói chưa cam kết (khớp BE dòng RISK_FLAG).
    for (const d of plantDrafts) {
      for (const part of d.riskParts) {
        if (commitments.includes(RISK_PART_COMMITMENT[part])) continue;
        if (d.photos[part].length === 0) {
          gaps.push(`${EVIDENCE_LABELS[part]} (${d.plantName}, cây gắn cờ rủi ro)`);
          keys.add(`${d.plantId}-${part}`);
        }
      }
    }
    if (gaps.length > 0) {
      setMissingKeys(keys);
      message.error(`Còn thiếu ảnh bắt buộc: ${gaps.join(', ')}.`);
      return;
    }
    setMissingKeys(new Set());

    for (const draft of plantDrafts) {
      if (draft.photos.OVERVIEW.length === 0) {
        message.error(`Cây "${draft.plantName}" bắt buộc có Ảnh toàn cảnh.`);
        return;
      }
      if (draft.leafCondition === 'POOR' && draft.photos.LEAF.length === 0) {
        message.error(`Cây "${draft.plantName}" có lá chấm Xấu — bắt buộc tải Ảnh cận lá.`);
        return;
      }
      if (draft.stemCondition === 'POOR' && draft.photos.STEM.length === 0) {
        message.error(`Cây "${draft.plantName}" có thân chấm Xấu — bắt buộc tải Ảnh cận thân.`);
        return;
      }
      if (draft.rootCondition === 'POOR' && draft.photos.ROOT.length === 0) {
        message.error(`Cây "${draft.plantName}" có rễ chấm Xấu — bắt buộc tải Ảnh cận rễ.`);
        return;
      }
      if (
        draft.hasPestDisease &&
        draft.photos.LEAF.length + draft.photos.STEM.length + draft.photos.ROOT.length === 0
      ) {
        message.error(`Cây "${draft.plantName}" có sâu bệnh — cần ít nhất 1 ảnh cận (Lá, Thân hoặc Rễ).`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const payload: CreateCareReportPayload = {
        serviceOrderId: values.serviceOrderId,
        airTemperature: Number(values.airTemperature),
        airHumidity: Number(values.airHumidity),
        lightIntensity: Math.round(Number(values.lightIntensity)),
        watered: Boolean(values.watered),
        waterAmountMl: values.watered ? Math.round(Number(values.waterAmountMl)) : undefined,
        fertilized: Boolean(values.fertilized),
        fertilizerType: values.fertilized ? String(values.fertilizerType || '').trim() : undefined,
        otherCareNote: values.otherCareNote ? String(values.otherCareNote).trim() : undefined,
        waterPh: values.waterPh !== undefined && values.waterPh !== null ? Number(values.waterPh) : undefined,
        waterEc: values.waterEc !== undefined && values.waterEc !== null ? Number(values.waterEc) : undefined,
        plants: plantDrafts.map((draft) => {
          const photos: CreateCareReportPhotoPayload[] = (
            EVIDENCE_ORDER
          ).flatMap((t) =>
            draft.photos[t].map((url, i, list) => ({
              evidenceType: t,
              photoUrl: url,
              caption: `${EVIDENCE_LABELS[t]}${list.length > 1 ? ` ${i + 1}` : ''} - ${draft.plantName}`,
            }))
          );

          return {
            plantId: draft.plantId,
            substrateMoisture: draft.substrateMoisture,
            leafCondition: draft.leafCondition,
            rootCondition: draft.rootCondition,
            stemCondition: draft.stemCondition,
            hasPestDisease: draft.hasPestDisease,
            overallHealth: draft.overallHealth,
            note: draft.note.trim() || undefined,
            leafLengthCm: draft.leafLengthCm,
            leafCount: draft.leafCount,
            newRootLengthCm: draft.newRootLengthCm,
            newShootCount: draft.newShootCount,
            flowerSpikeCount: draft.flowerSpikeCount,
            budCount: draft.budCount,
            flowerCount: draft.flowerCount,
            photos,
          };
        }),
      };

      const created = await providerApi.createCareReport(payload);
      message.success(`Đã nộp báo cáo Kỳ ${created.periodIndex} thành công!`);
      router.push('/provider/reports');
    } catch (err: any) {
      if (err?.response?.status === 429) {
        message.error('Bạn nộp quá nhiều lần trong 1 phút. Vui lòng thử lại sau ít phút.');
        return;
      }
      const known = reportErrorText(err);
      const msg =
        known ||
        err?.response?.data?.message ||
        err?.message ||
        'Không thể gửi báo cáo. Vui lòng kiểm tra lại các thông tin nhập.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (!mounted || !isAuthenticated) return null;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#F6F4FC] font-sans">
      <ProviderSidebar profile={profile} />

      <div className="flex-1 h-screen flex flex-col min-w-0 overflow-hidden">
        <ProviderHeader profile={profile} />

        <main className="flex-1 p-6 overflow-y-auto">
          <div className="max-w-5xl mx-auto flex flex-col gap-6 pb-10">
            {/* Top Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <button
                  type="button"
                  onClick={() => router.push('/provider/reports')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6027D2] hover:underline mb-2"
                >
                  <ArrowLeftOutlined /> Quay lại Nhật ký Báo cáo
                </button>
                <h1 className="text-2xl font-bold text-[#1E1B2E] flex items-center gap-2">
                  <FileTextOutlined className="text-[#6027D2]" />
                  Nộp Báo cáo Chăm sóc Định kỳ
                </h1>
                <p className="text-xs text-[#6E6A8A] mt-1">
                  Ghi nhận thông số môi trường của đơn hàng và tình trạng chi tiết từng chậu cây
                </p>
              </div>
            </div>

            {loading ? (
              <div className="py-20 text-center">
                <Spin size="large" />
              </div>
            ) : (
              <Form
                form={form}
                layout="vertical"
                onFinish={handleCreateReport}
                initialValues={{
                  airTemperature: 27.5,
                  airHumidity: 72,
                  lightIntensity: 18000,
                  watered: true,
                  waterAmountMl: 500,
                  fertilized: false,
                }}
                className="space-y-6"
              >
                {/* Card 1: Chọn đơn hàng */}
                <section className="bg-white rounded-2xl p-6 border border-[#ECE7FA] shadow-sm flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                    <h2 className="text-sm font-bold text-[#1E1B2E] whitespace-nowrap">
                      1. Chọn đơn hàng đang chăm sóc
                    </h2>
                    {pickedOrder && (
                      <a
                        href={`/provider/orders/${pickedOrder.id}`}
                        onClick={(e) => { e.preventDefault(); router.push(`/provider/orders/${pickedOrder.id}`); }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4DAFB] bg-[#F6F2FF] px-3 py-1.5 text-xs font-semibold !text-[#6027D2] hover:bg-[#EDE5FF] whitespace-nowrap transition-colors"
                      >
                        <FileTextOutlined /> Xem chi tiết đơn
                      </a>
                    )}
                  </div>

                  <Form.Item
                    name="serviceOrderId"
                    label={<span className="font-semibold text-xs text-[#4B4764]">Đơn hàng</span>}
                    rules={[{ required: true, message: 'Vui lòng chọn đơn hàng' }]}
                    className="!mb-0"
                  >
                    <Select
                      size="large"
                      placeholder="Chọn đơn hàng đang trong quá trình chăm sóc..."
                      className="!rounded-xl"
                      onChange={(orderId) => loadOrderPlants(orderId)}
                      options={inCareOrders.map((ord) => ({
                        label: `Đơn ${ord.orderCode} - ${ord.customer?.account?.fullName || 'Khách hàng'} (${ord.servicePackage?.name || 'Gói chăm sóc'})`,
                        value: ord.id,
                      }))}
                    />
                  </Form.Item>

                  {selectedOrderSchedule && carePlan && calendar && (() => {
                    // Đơn có gói chi tiết: kỳ = cửa sổ ±1 ngày chứa hôm nay (BE tự xác định khi nộp).
                    const periods = calendar.days.filter((d) => d.report).map((d) => d.report!);
                    const open = periods.find((p) => p.status === 'OPEN');
                    const next = periods.find((p) => p.status === 'UPCOMING');
                    const missed = selectedOrderSchedule.missedCount ?? 0;
                    // Cửa sổ 1 ngày (tần suất ≤ 2 ngày) ghi "vào ngày", nhiều ngày ghi "từ … đến …".
                    const when = (p: { openDate: string | null; closeDate: string | null }) =>
                      p.openDate === p.closeDate ? `vào ngày ${ddmm(p.closeDate)}` : `từ ${ddmm(p.openDate)} đến ${ddmm(p.closeDate)}`;
                    return (
                      <Alert
                        type={open ? 'success' : 'info'}
                        showIcon
                        icon={<ClockCircleOutlined />}
                        message={
                          open
                            ? `Đang nộp được báo cáo kỳ ${open.periodIndex}. Nộp ${when(open)}.`
                            : next
                              ? `Chưa tới ngày nộp báo cáo kỳ ${next.periodIndex}. Nộp ${when(next)}.`
                              : 'Đã hết các kỳ báo cáo của gói.'
                        }
                        description={`Đã nộp ${selectedOrderSchedule.submittedCount} trên ${selectedOrderSchedule.totalPeriods} báo cáo${missed > 0 ? ` · Bỏ lỡ ${missed} kỳ, không nộp bù được` : ''}`}
                      />
                    );
                  })()}
                  {/* Kỳ có mã (đơn trong luật giám sát): hộp mã kỳ + thẻ chậu, và danh sách cần nộp tự đếm theo cây */}
                  {calendar?.reportRequirements && periodCode && (() => {
                    const okPlant = (code: string) => {
                      if (code === 'OVERVIEW_PHOTO') return plantDrafts.filter((d) => d.photos.OVERVIEW.length > 0).length;
                      if (code === 'PLANT_CONDITION') return plantDrafts.length;
                      const type = COMMITMENT_EVIDENCE[code as MonitoringCommitment];
                      if (type) return plantDrafts.filter((d) => d.photos[type].length > 0).length;
                      return plantDrafts.filter((d) => d[code as CommittedMetric] != null).length;
                    };
                    const okReport = (code: string) => code === 'WATER_QUALITY' ? waterPh != null && waterEc != null : airTemperature != null && airHumidity != null && lightIntensity != null;
                    return (
                      <div className="grid grid-cols-1 md:grid-cols-[220px_minmax(0,1fr)] gap-4">
                        <div className="rounded-xl border border-[#DDD6FE] bg-[#F6F4FC] p-4 flex flex-col gap-3">
                          <div>
                            <div className="text-[11px] font-semibold text-[#6E6A8A]">Mã kỳ {openPeriod?.periodIndex}</div>
                            <div className="text-3xl font-bold tracking-[0.2em] text-[#6027D2]">{periodCode}</div>
                          </div>
                          <div className="text-[11px] text-[#4B4764]">Viết mã này cạnh thẻ chậu khi chụp ảnh toàn cảnh</div>
                          <div className="flex flex-wrap gap-1.5">
                            {plantDrafts.map((d) => d.tagCode && (
                              <span key={d.plantId} className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-white border border-[#DDD6FE] text-[#1E1B2E] whitespace-nowrap">{d.tagCode}</span>
                            ))}
                          </div>
                        </div>
                        <div className="rounded-xl border border-[#ECE7FA] p-4">
                          <div className="text-xs font-bold text-[#1E1B2E] mb-2">Kỳ này cần nộp</div>
                          <div className="divide-y divide-[#F1EEF9]">
                            {calendar.reportRequirements.map((r) => {
                              const n = plantDrafts.length;
                              const done = r.scope === 'PLANT' ? okPlant(r.code) : okReport(r.code) ? 1 : 0;
                              const full = r.scope === 'PLANT' ? done >= n : done === 1;
                              return (
                                <div key={r.code} className="flex items-center gap-3 py-1.5 text-xs">
                                  <span className={`w-4 h-4 shrink-0 rounded-full flex items-center justify-center text-[10px] ${full ? 'bg-emerald-500 text-white' : 'border border-[#C9C2E0]'}`}>{full ? '✓' : ''}</span>
                                  <span className="flex-1 min-w-0 truncate text-[#4B4764]" title={r.label}>{r.label}</span>
                                  {r.source === 'PACKAGE' && <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#F3E8FF] text-[#6027D2] whitespace-nowrap"><span className="sm:hidden">Gói</span><span className="hidden sm:inline">Gói cam kết</span></span>}
                                  <span className={`w-12 text-right whitespace-nowrap font-semibold ${full ? 'text-emerald-600' : 'text-[#8B86A4]'}`}>{r.scope === 'PLANT' ? `${done}/${n} cây` : full ? 'Đủ' : 'Chưa'}</span>
                                </div>
                              );
                            })}
                            {/* Cây gắn cờ rủi ro lúc nhận: ảnh cận bộ phận đã ghi, gói chưa cam kết mục đó (BE dòng RISK_FLAG). */}
                            {(['LEAF', 'STEM', 'ROOT'] as const).map((part) => {
                              if (commitments.includes(RISK_PART_COMMITMENT[part])) return null;
                              const flagged = plantDrafts.filter((d) => d.riskParts.includes(part));
                              if (flagged.length === 0) return null;
                              const done = flagged.filter((d) => d.photos[part].length > 0).length;
                              const full = done >= flagged.length;
                              const label = `${EVIDENCE_LABELS[part]}: ${flagged.map((d) => d.plantName).join(', ')}`;
                              return (
                                <div key={`risk-${part}`} className="flex items-center gap-3 py-1.5 text-xs">
                                  <span className={`w-4 h-4 shrink-0 rounded-full flex items-center justify-center text-[10px] ${full ? 'bg-emerald-500 text-white' : 'border border-[#C9C2E0]'}`}>{full ? '✓' : ''}</span>
                                  <span className="flex-1 min-w-0 truncate text-[#4B4764]" title={label}>{label}</span>
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FFF4E0] text-[#A35A00] whitespace-nowrap"><span className="sm:hidden">Rủi ro</span><span className="hidden sm:inline">Cây rủi ro</span></span>
                                  <span className={`w-12 text-right whitespace-nowrap font-semibold ${full ? 'text-emerald-600' : 'text-[#8B86A4]'}`}>{`${done}/${flagged.length} cây`}</span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                  {selectedOrderSchedule && !carePlan && (
                    <Alert
                      type={selectedOrderSchedule.isReportOverdue ? 'warning' : 'info'}
                      showIcon
                      icon={<ClockCircleOutlined />}
                      message={`Tiến độ kỳ báo cáo: Đã nộp ${selectedOrderSchedule.submittedCount}/${selectedOrderSchedule.totalPeriods} kỳ (đang nộp Kỳ ${selectedOrderSchedule.submittedCount + 1})`}
                      description={
                        selectedOrderSchedule.nextReportDueAt
                          ? `Hạn kỳ tiếp theo: ${new Date(selectedOrderSchedule.nextReportDueAt).toLocaleString('vi-VN')}`
                          : 'Đã hoàn tất các kỳ báo cáo của gói.'
                      }
                    />
                  )}
                </section>

                {/* Card 2: Tầng 1 - Môi trường & Chăm sóc chung */}
                <section className="bg-white rounded-2xl p-6 border border-[#ECE7FA] shadow-sm space-y-4">
                  <h2 className="text-sm font-bold text-[#1E1B2E]">
                    2. Thông số môi trường & Chăm sóc chung của đơn
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <Form.Item
                      name="airTemperature"
                      label={<span className="font-semibold text-xs text-[#4B4764]">Nhiệt độ (°C)</span>}
                      rules={[{ required: true, message: 'Nhập nhiệt độ' }]}
                      className="!mb-0"
                      extra={carePlan && <EnvHint value={airTemperature} min={carePlan.careEnvironment.tempMinC} max={carePlan.careEnvironment.tempMaxC} unit="°C" />}
                    >
                      <InputNumber min={-10} max={60} step={0.5} precision={1} className="w-full !rounded-xl" />
                    </Form.Item>

                    <Form.Item
                      name="airHumidity"
                      label={<span className="font-semibold text-xs text-[#4B4764]">Độ ẩm không khí (%)</span>}
                      rules={[{ required: true, message: 'Nhập độ ẩm' }]}
                      className="!mb-0"
                      extra={carePlan && <EnvHint value={airHumidity} min={carePlan.careEnvironment.humidityMinPct} max={carePlan.careEnvironment.humidityMaxPct} unit="%" />}
                    >
                      <InputNumber min={0} max={100} step={1} precision={1} className="w-full !rounded-xl" />
                    </Form.Item>

                    <Form.Item
                      name="lightIntensity"
                      label={<span className="font-semibold text-xs text-[#4B4764]">Ánh sáng (Lux)</span>}
                      rules={[{ required: true, message: 'Nhập cường độ ánh sáng' }]}
                      className="!mb-0"
                      extra={carePlan && <EnvHint value={lightIntensity} min={carePlan.careEnvironment.lightMinLux} max={carePlan.careEnvironment.lightMaxLux} unit="lux" />}
                    >
                      <InputNumber min={0} max={200000} step={500} precision={0} className="w-full !rounded-xl" />
                    </Form.Item>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-4 rounded-xl bg-[#F6F4FC] border border-[#ECE7FA] space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#1E1B2E]">Đã tưới nước trong kỳ</span>
                        <Form.Item name="watered" valuePropName="checked" className="!mb-0">
                          <Switch />
                        </Form.Item>
                      </div>
                      {watered && (
                        <Form.Item
                          name="waterAmountMl"
                          label={<span className="text-xs font-medium text-[#4B4764]">Lượng nước (ml)</span>}
                          rules={[{ required: true, message: 'Nhập lượng nước (ml)' }]}
                          className="!mb-0"
                        >
                          <InputNumber min={1} max={100000} className="w-full !rounded-xl" placeholder="VD: 500" />
                        </Form.Item>
                      )}
                    </div>

                    <div className="p-4 rounded-xl bg-[#F6F4FC] border border-[#ECE7FA] space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#1E1B2E]">Đã bón phân trong kỳ</span>
                        <Form.Item name="fertilized" valuePropName="checked" className="!mb-0">
                          <Switch />
                        </Form.Item>
                      </div>
                      {fertilized && (
                        <Form.Item
                          name="fertilizerType"
                          label={<span className="text-xs font-medium text-[#4B4764]">Loại phân bón & liều lượng</span>}
                          rules={[{ required: true, message: 'Nhập tên/liều lượng phân bón' }]}
                          className="!mb-0"
                        >
                          <Input placeholder="VD: NPK 20-20-20 pha loãng" className="!rounded-xl" />
                        </Form.Item>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Form.Item
                      name="waterPh"
                      label={<span className="font-semibold text-xs text-[#4B4764]">{waterRequired ? 'pH nước tưới' : 'pH nước tưới (tuỳ chọn)'}</span>}
                      rules={waterRequired ? [{ required: true, message: 'Gói cam kết đo pH' }] : []}
                      className="!mb-0"
                    >
                      <InputNumber min={0} max={14} step={0.1} className="w-full !rounded-xl" placeholder="VD: 6.2" />
                    </Form.Item>

                    <Form.Item
                      name="waterEc"
                      label={<span className="font-semibold text-xs text-[#4B4764]">{waterRequired ? 'EC nước tưới mS/cm' : 'EC nước tưới mS/cm (tuỳ chọn)'}</span>}
                      rules={waterRequired ? [{ required: true, message: 'Gói cam kết đo EC' }] : []}
                      className="!mb-0"
                    >
                      <InputNumber min={0} max={20} step={0.05} className="w-full !rounded-xl" placeholder="VD: 0.8" />
                    </Form.Item>
                  </div>

                  <Form.Item
                    name="otherCareNote"
                    label={<span className="font-semibold text-xs text-[#4B4764]">Ghi chú chăm sóc chung (tuỳ chọn)</span>}
                    className="!mb-0"
                  >
                    <Input.TextArea rows={2} placeholder="Cắt tỉa lá già, vệ sinh giá thể..." className="!rounded-xl" />
                  </Form.Item>
                </section>

                {/* Card 3: Tầng 2 - Từng chậu cây */}
                <section className="bg-white rounded-2xl p-6 border border-[#ECE7FA] shadow-sm space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-[#1E1B2E]">
                      3. Đánh giá & Hình ảnh từng chậu cây ({plantDrafts.length})
                    </h2>
                  </div>

                  {loadingOrderDetail ? (
                    <div className="py-10 text-center">
                      <Spin size="small" /> <span className="text-xs text-[#6E6A8A] ml-2">Đang tải cây của đơn...</span>
                    </div>
                  ) : plantDrafts.length === 0 ? (
                    <div className="p-8 rounded-xl bg-[#F6F4FC] border border-dashed border-[#DDD6FE] text-center text-xs text-[#6E6A8A]">
                      Vui lòng chọn một đơn hàng ở mục 1 để hiển thị danh sách chậu cây cần báo cáo.
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {plantDrafts.map((draft, idx) => (
                        <div
                          key={draft.plantId}
                          className="p-5 rounded-2xl bg-[#FAFAFD] border border-[#E9E3FA] space-y-4"
                        >
                          <div className="flex items-center justify-between flex-wrap gap-2 pb-3 border-b border-[#ECE7FA]">
                            <div>
                              <span className="font-bold text-base text-[#1E1B2E]">
                                #{idx + 1}. {draft.plantName}
                              </span>
                              {draft.speciesName && (
                                <span className="text-xs text-[#6E6A8A] ml-2">({draft.speciesName})</span>
                              )}
                              {draft.tagCode && (
                                <span className="ml-2 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-white border border-[#DDD6FE] text-[#6027D2] whitespace-nowrap">Thẻ {draft.tagCode}</span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-[#ECE7FA]">
                              <span className="text-xs font-semibold text-[#4B4764]">Có sâu bệnh?</span>
                              <Switch
                                size="small"
                                checked={draft.hasPestDisease}
                                onChange={(checked) => updatePlantDraft(idx, { hasPestDisease: checked })}
                              />
                            </div>
                          </div>

                          {/* Trạng thái các bộ phận */}
                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                            <div>
                              <label className="block text-xs font-semibold text-[#4B4764] mb-1">Độ ẩm giá thể</label>
                              <Select
                                className="w-full"
                                value={draft.substrateMoisture}
                                onChange={(v) => updatePlantDraft(idx, { substrateMoisture: v })}
                                options={[
                                  { value: 'LOW', label: 'Thấp' },
                                  { value: 'MEDIUM', label: 'Vừa' },
                                  { value: 'HIGH', label: 'Cao' },
                                ]}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-semibold text-[#4B4764] mb-1">Tình trạng lá</label>
                              <Select
                                className="w-full"
                                value={draft.leafCondition}
                                onChange={(v) => updatePlantDraft(idx, { leafCondition: v })}
                                options={[
                                  { value: 'GOOD', label: 'Tốt' },
                                  { value: 'NORMAL', label: 'Bình thường' },
                                  { value: 'POOR', label: 'Xấu (cần ảnh)' },
                                ]}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-semibold text-[#4B4764] mb-1">Tình trạng thân</label>
                              <Select
                                className="w-full"
                                value={draft.stemCondition}
                                onChange={(v) => updatePlantDraft(idx, { stemCondition: v })}
                                options={[
                                  { value: 'GOOD', label: 'Tốt' },
                                  { value: 'NORMAL', label: 'Bình thường' },
                                  { value: 'POOR', label: 'Xấu (cần ảnh)' },
                                ]}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-semibold text-[#4B4764] mb-1">Tình trạng rễ</label>
                              <Select
                                className="w-full"
                                value={draft.rootCondition}
                                onChange={(v) => updatePlantDraft(idx, { rootCondition: v })}
                                options={[
                                  { value: 'GOOD', label: 'Tốt' },
                                  { value: 'NORMAL', label: 'Bình thường' },
                                  { value: 'POOR', label: 'Xấu (cần ảnh)' },
                                ]}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-semibold text-[#4B4764] mb-1">Sức khỏe tổng thể</label>
                              <Select
                                className="w-full"
                                value={draft.overallHealth}
                                onChange={(v) => updatePlantDraft(idx, { overallHealth: v })}
                                options={[
                                  { value: 'GOOD', label: 'Tốt' },
                                  { value: 'AVERAGE', label: 'Trung bình' },
                                  { value: 'POOR', label: 'Kém' },
                                ]}
                              />
                            </div>
                          </div>

                          {/* Chỉ số đo: đủ 7 số của BE; số gói đã cam kết là bắt buộc (BE 400 REPORT_METRIC_REQUIRED) */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            {COMMITTED_METRICS.map((m) => {
                              const required = committed.includes(m);
                              const isLen = m === 'leafLengthCm' || m === 'newRootLengthCm';
                              const example: Record<string, string> = { leafLengthCm: '18.5', leafCount: '6', newRootLengthCm: '3', newShootCount: '1', flowerSpikeCount: '1', budCount: '4', flowerCount: '3' };
                              return (
                                <div key={m}>
                                  <label className="block text-[11px] font-medium text-[#6E6A8A] mb-1 whitespace-nowrap">
                                    {COMMITTED_METRIC_LABELS[m]}
                                    {required && <span className="text-red-500"> *</span>}
                                  </label>
                                  <InputNumber
                                    min={0}
                                    max={isLen ? 200 : 1000}
                                    step={isLen ? 0.5 : 1}
                                    precision={isLen ? 1 : 0}
                                    placeholder={`VD: ${example[m]}`}
                                    status={required && showMetricErrors && (draft as any)[m] == null ? 'error' : undefined}
                                    className="w-full"
                                    value={(draft as any)[m]}
                                    onChange={(v) => updatePlantDraft(idx, { [m]: v ?? undefined } as any)}
                                  />
                                </div>
                              );
                            })}
                          </div>

                          <div>
                            <label className="block text-xs font-semibold text-[#4B4764] mb-1">
                              Ghi chú riêng cho chậu này (tuỳ chọn)
                            </label>
                            <Input
                              placeholder="VD: Lá già phía gốc đã cắt bỏ..."
                              value={draft.note}
                              onChange={(e) => updatePlantDraft(idx, { note: e.target.value })}
                              className="!rounded-xl"
                            />
                          </div>

                          {/* Ảnh minh chứng: 4 ô gọn gàng, input file ẩn hoàn toàn */}
                          <div className="p-4 rounded-xl bg-[#F6F4FC] border border-[#ECE7FA] space-y-3">
                            <div className="flex items-center gap-2 text-xs font-bold text-[#6027D2]">
                              <CameraOutlined />
                              <span>Ảnh minh chứng</span>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                              {EVIDENCE_ORDER.map((type) => {
                                const committedPhoto = commitments.some((c) => COMMITMENT_EVIDENCE[c] === type);
                                const missing = missingKeys.has(`${draft.plantId}-${type}`) && draft.photos[type].length === 0;
                                const isRequired =
                                  type === 'OVERVIEW' ||
                                  committedPhoto ||
                                  draft.riskParts.some((part) => part === type) ||
                                  (type === 'LEAF' && draft.leafCondition === 'POOR') ||
                                  (type === 'STEM' && draft.stemCondition === 'POOR') ||
                                  (type === 'ROOT' && draft.rootCondition === 'POOR');
                                const uploading = uploadingPhotoKey === `${idx}-${type}`;
                                const urls = draft.photos[type];
                                const full = photoCount(draft) >= MAX_PHOTOS_PER_PLANT;

                                return (
                                  <div
                                    key={type}
                                    className={`bg-white rounded-xl border p-3 flex flex-col gap-2.5 ${missing ? 'border-red-400' : 'border-[#ECE7FA]'}`}
                                  >
                                    <span className="text-xs font-bold text-[#1E1B2E] whitespace-nowrap">
                                      {EVIDENCE_LABELS[type]}
                                      {isRequired ? <span className="text-red-500"> *</span> : null}
                                    </span>

                                    {urls.length > 0 ? (
                                      <div className="grid grid-cols-2 gap-1.5">
                                        {urls.map((url, i) => (
                                          <div key={url + i} className="relative">
                                            <img src={url} alt={`${EVIDENCE_LABELS[type]} ${i + 1}`} className="w-full h-20 rounded-lg object-cover border border-[#ECE7FA]" />
                                            <button
                                              type="button"
                                              onClick={() => removePlantPhoto(idx, type, i)}
                                              className="absolute top-1 right-1 w-6 h-6 rounded-full bg-white/90 text-red-500 hover:text-red-700 flex items-center justify-center shadow"
                                              title="Xóa ảnh"
                                              aria-label="Xóa ảnh"
                                            >
                                              <DeleteOutlined />
                                            </button>
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <div className="w-full h-20 rounded-lg bg-[#F8F6FE] border border-dashed border-[#DDD6FE] flex items-center justify-center text-[#8B86A4]">
                                        <CameraOutlined className="text-lg" />
                                      </div>
                                    )}

                                    <label className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap ${full ? 'bg-gray-50 border-gray-200 text-gray-400 cursor-not-allowed' : 'cursor-pointer bg-[#F6F4FC] border-[#DDD6FE] text-[#6027D2] hover:bg-[#EDE9FE]'}`}>
                                      {uploading ? <Spin size="small" /> : <UploadOutlined />}
                                      <span>{full ? 'Đủ 8 ảnh' : 'Thêm ảnh'}</span>
                                      <input
                                        type="file"
                                        multiple
                                        disabled={full || uploading}
                                        accept="image/jpeg,image/png,image/webp"
                                        style={{ display: 'none' }}
                                        onChange={(e) => {
                                          handleUploadPlantPhotos(idx, type, e.target.files);
                                          setMissingKeys((prev) => { const n = new Set(prev); n.delete(`${draft.plantId}-${type}`); return n; });
                                          e.target.value = '';
                                        }}
                                      />
                                    </label>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Submit footer */}
                <div className="flex items-center justify-end gap-3 pt-2">
                  <Button
                    size="large"
                    onClick={() => router.push('/provider/reports')}
                    className="!rounded-xl !px-6"
                  >
                    Hủy bỏ
                  </Button>
                  <Button
                    type="primary"
                    size="large"
                    htmlType="submit"
                    icon={<SendOutlined />}
                    loading={submitting}
                    disabled={plantDrafts.length === 0 || (!!carePlan && !calendar?.days.some((d) => d.report?.status === 'OPEN'))}
                    className="!rounded-xl !px-8 !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold shadow-sm"
                  >
                    Nộp báo cáo
                  </Button>
                </div>
              </Form>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function NewCareReportPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center">
          <Spin size="large" />
        </div>
      }
    >
      <NewReportPageContent />
    </Suspense>
  );
}

