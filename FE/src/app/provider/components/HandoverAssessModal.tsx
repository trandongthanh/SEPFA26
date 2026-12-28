'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Checkbox, Empty, Grid, Image, Input, Modal, Radio, Segmented, Spin, Tag } from 'antd';
import { CheckCircleOutlined, UploadOutlined } from '@ant-design/icons';
import { providerApi, type AssessmentPartKey, type PartCondition } from '@/lib/provider.api';
import { readGps } from '@/lib/geo';
import { getApiErrorCode } from '@/lib/api';

/**
 * Hộp thẩm định & bàn giao nhận cây (đơn HANDOVER_IN_PROGRESS) — dùng chung cho trang danh sách và chi tiết đơn.
 *   POST /orders/:id/handover/plants/:plantId/assess  lưu thẩm định từng cây: chấm Lá / Thân / Rễ (GOOD | NORMAL | POOR),
 *        ảnh toàn cảnh (OVERVIEW) bắt buộc, bộ phận chấm Xấu cần ảnh cận đúng loại (LEAF / STEM / ROOT),
 *        "Nhận, rủi ro cao" phải ghi 1–2 bộ phận rủi ro, mỗi bộ phận đã chấm Xấu (BE handover-assessment.rules.ts);
 *   POST /orders/:id/handover/complete                 chốt biên bản → HANDOVER_AWAITING_CONFIRM (chờ khách 2 giờ).
 * `orderId` khác null là mở hộp và tải chi tiết đơn.
 * Bố cục 2 cột: trái là danh sách cây (đã lưu / chưa lưu), phải là phần thẩm định của cây đang chọn.
 * Màn hẹp (< md) danh sách cây thành hàng cuộn ngang phía trên.
 */
type Decision = 'ACCEPT' | 'ACCEPT_HIGH_RISK' | 'REJECT';

interface PlantForm {
  decision: Decision;
  note: string;
  // Ảnh toàn cảnh vườn chụp lúc nhận (evidenceType OVERVIEW).
  photoUrl: string;
  leaf: PartCondition | '';
  stem: PartCondition | '';
  root: PartCondition | '';
  // Bộ phận ghi trên cờ rủi ro (chỉ khi decision = ACCEPT_HIGH_RISK).
  riskParts: AssessmentPartKey[];
  // Ảnh cận từng bộ phận (LEAF / STEM / ROOT → url).
  partPhotos: Partial<Record<AssessmentPartKey, string>>;
  // Lý do từ chối (chỉ khi decision = REJECT) — BE assess-plant.dto rejectReason.
  rejectReason: RejectReason | '';
  // Vị trí điện thoại lúc chụp ảnh (gửi kèm ảnh để BE tính khoảng cách tới nhà khách).
  gps?: { gpsLat?: number; gpsLng?: number };
  saved?: boolean;
}

const PARTS: Array<{ key: AssessmentPartKey; field: 'leaf' | 'stem' | 'root'; label: string; lower: string }> = [
  { key: 'LEAF', field: 'leaf', label: 'Lá', lower: 'lá' },
  { key: 'STEM', field: 'stem', label: 'Thân', lower: 'thân' },
  { key: 'ROOT', field: 'root', label: 'Rễ', lower: 'rễ' },
];
const PART_LABEL: Record<string, string> = { LEAF: 'Lá', STEM: 'Thân', ROOT: 'Rễ' };
// Cùng thang với báo cáo kỳ (Tốt / Bình thường / Xấu).
const CONDITION_OPTIONS: Array<{ value: PartCondition; label: string }> = [
  { value: 'GOOD', label: 'Tốt' },
  { value: 'NORMAL', label: 'Bình thường' },
  { value: 'POOR', label: 'Xấu' },
];
// BE: cờ rủi ro ghi tối đa 2 bộ phận (MAX_RISK_PARTS).
const MAX_RISK_PARTS = 2;
const isCondition = (v: unknown): v is PartCondition => v === 'GOOD' || v === 'NORMAL' || v === 'POOR';

interface Props {
  orderId: string | null;
  onClose: () => void;
  /** Đã chốt biên bản, hoặc trạng thái đơn vừa đổi → trang gọi tải lại dữ liệu. */
  onChanged: () => void;
}

type RejectReason = 'POOR_CONDITION' | 'WRONG_PLANT' | 'CANNOT_CARE';
// Hai lý do đầu là "do cây": từ chối hết cây với lý do này thì vườn giữ phí lấy cây (BE everyRejectHasEvidence).
const REJECT_REASON_OPTIONS: Array<{ value: RejectReason; label: string }> = [
  { value: 'POOR_CONDITION', label: 'Cây yếu (có bộ phận Xấu)' },
  { value: 'WRONG_PLANT', label: 'Không đúng cây khách đăng' },
  { value: 'CANNOT_CARE', label: 'Vườn không chăm được' },
];
const isRejectReason = (v: unknown): v is RejectReason => v === 'POOR_CONDITION' || v === 'WRONG_PLANT' || v === 'CANNOT_CARE';

const DECISION_OPTIONS: Array<{ value: Decision; label: string }> = [
  { value: 'ACCEPT', label: 'Nhận' },
  { value: 'ACCEPT_HIGH_RISK', label: 'Nhận, rủi ro cao' },
  { value: 'REJECT', label: 'Từ chối' },
];
const DECISION_LABEL: Record<string, string> = {
  ACCEPT: 'Nhận',
  ACCEPT_HIGH_RISK: 'Nhận, rủi ro cao',
  REJECT: 'Từ chối',
};

const confidenceLabel = (value: unknown) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return 'Chưa có';
  return `${Math.round((number <= 1 ? number : number / 100) * 100)}%`;
};

const candidateLabel = (candidate: any) => {
  if (!candidate) return '';
  const name = candidate.name || candidate.scientificName || 'Chưa xác định';
  return `${name} (${confidenceLabel(candidate.confidence)})`;
};

function AiRecognitionPanel({ photos }: { photos: any[] }) {
  const analyzedPhoto = photos.find((photo) => photo?.analysis?.recognition);
  const analysis = analyzedPhoto?.analysis;
  const providers = analysis?.recognition?.providers || {};
  const plantId = providers.plantId;
  const plantNet = providers.plantNet;
  const diseaseSuggestions = Array.isArray(analysis?.disease?.details) ? analysis.disease.details : [];

  if (!analysis?.recognition) {
    return (
      <Alert
        className="mt-3"
        type="info"
        showIcon
        message="Chưa có báo cáo nhận diện AI"
        description="Ảnh vẫn được giữ để provider đối chiếu trực tiếp. Có thể do chưa cấu hình API nhận diện hoặc AI chưa xử lý xong."
      />
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-[#DCD3F7] bg-[#F8F6FF] p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-bold text-[#3E267F]">Báo cáo nhận diện AI</div>
        <Tag color={analysis.recognition.status === 'COMPLETED' ? 'green' : 'gold'} className="!m-0 !text-[11px]">
          {analysis.recognition.status === 'COMPLETED' ? 'Đã đối chiếu' : 'Một phần'}
        </Tag>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
        {plantId && (
          <div className="rounded-lg bg-white border border-[#ECE7FA] p-2">
            <div className="font-semibold text-[#4B4764]">Plant.id</div>
            <div className="text-[#1E1B2E] mt-1">{plantId.bestMatch || 'Chưa xác định'}</div>
            <div className="text-[#6E6A8A] mt-1">Độ tin cậy: {confidenceLabel(plantId.confidence)}</div>
            {plantId.candidates?.length > 1 && (
              <div className="text-[#6E6A8A] mt-1">Ứng viên: {plantId.candidates.slice(0, 3).map(candidateLabel).join(' · ')}</div>
            )}
          </div>
        )}
        {plantNet && (
          <div className="rounded-lg bg-white border border-[#ECE7FA] p-2">
            <div className="font-semibold text-[#4B4764]">PlantNet</div>
            <div className="text-[#1E1B2E] mt-1">{plantNet.bestMatch || 'Chưa xác định'}</div>
            <div className="text-[#6E6A8A] mt-1">Độ tin cậy: {confidenceLabel(plantNet.confidence)}</div>
            {plantNet.candidates?.length > 1 && (
              <div className="text-[#6E6A8A] mt-1">Ứng viên: {plantNet.candidates.slice(0, 3).map(candidateLabel).join(' · ')}</div>
            )}
          </div>
        )}
      </div>
      <div className="text-xs text-[#4B4764]">
        <span className="font-semibold">Bệnh/tình trạng dự đoán: </span>
        {analysis.disease?.healthy === true
          ? 'Chưa phát hiện dấu hiệu bệnh rõ ràng.'
          : diseaseSuggestions.length
            ? diseaseSuggestions.slice(0, 3).map((item: any) => item.name || item.disease?.name || 'Chưa xác định').join(', ')
            : analysis.disease?.healthy === false
              ? 'Có dấu hiệu bất thường, cần kiểm tra trực tiếp.'
              : 'Chưa có kết luận.'}
      </div>
      <div className="text-[11px] text-[#6E6A8A]">Kết quả chỉ có tính tham khảo; provider vẫn quyết định dựa trên ảnh và cây thực tế.</div>
    </div>
  );
}

export default function HandoverAssessModal({ orderId, onClose, onChanged }: Props) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [order, setOrder] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plantForms, setPlantForms] = useState<Record<string, PlantForm>>({});
  const [savingPlantId, setSavingPlantId] = useState<string | null>(null);
  // Ô ảnh đang tải: `${plantId}:OVERVIEW` | `${plantId}:LEAF` ...
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  // Cây đang mở ở cột phải.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Màn hẹp: ô Quyết định xếp dọc để nhãn "Nhận, rủi ro cao" không bị cắt.
  const screens = Grid.useBreakpoint();
  const narrow = screens.sm === false;

  const load = useCallback(
    async (id: string) => {
      setLoading(true);
      setError(null);
      setOrder(null);
      try {
        const detail = await providerApi.getOrderDetail(id);
        setOrder(detail);
        const forms: Record<string, PlantForm> = {};
        // Lần thẩm định đã lưu gần nhất của từng cây (BE trả bản mới nhất mỗi cây trong handover.assessments).
        const savedAssessments: any[] = (detail as any).handover?.assessments ?? [];
        (detail as any).plants?.forEach((p: any) => {
          const saved = savedAssessments.find((a: any) => a.plantId === p.id);
          const savedPhotos: any[] = saved?.photos ?? [];
          // Ảnh toàn cảnh: ảnh OVERVIEW; bản ghi cũ không có loại ảnh → ảnh đầu.
          const overview =
            savedPhotos.find((ph) => ph.evidenceType === 'OVERVIEW') ?? savedPhotos.find((ph) => !ph.evidenceType);
          const partPhotos: PlantForm['partPhotos'] = {};
          for (const ph of savedPhotos) {
            if (ph.evidenceType === 'LEAF' || ph.evidenceType === 'STEM' || ph.evidenceType === 'ROOT') {
              partPhotos[ph.evidenceType as AssessmentPartKey] = ph.photoUrl;
            }
          }
          const decision: Decision =
            p.handoverDecision === 'ACCEPT_HIGH_RISK' || p.handoverDecision === 'REJECT' ? p.handoverDecision : 'ACCEPT';
          forms[p.id] = {
            decision,
            note: saved?.note || p.handoverNote || '',
            // Ảnh thẩm định là ảnh VƯỜN tự chụp lúc nhận cây — không lấy sẵn ảnh khách chụp lúc gửi.
            photoUrl: overview?.photoUrl || '',
            leaf: isCondition(saved?.leafCondition) ? saved.leafCondition : '',
            stem: isCondition(saved?.stemCondition) ? saved.stemCondition : '',
            root: isCondition(saved?.rootCondition) ? saved.rootCondition : '',
            riskParts: decision === 'ACCEPT_HIGH_RISK' ? (saved?.riskParts ?? p.riskParts ?? []) : [],
            partPhotos,
            rejectReason: decision === 'REJECT' && isRejectReason(saved?.rejectReason ?? p.rejectReason) ? (saved?.rejectReason ?? p.rejectReason) : '',
            saved: !!p.handoverDecision,
          };
        });
        setPlantForms(forms);
        // Mở sẵn cây đầu tiên chưa lưu (hết thì cây đầu).
        const plants: any[] = (detail as any).plants ?? [];
        setSelectedId((plants.find((p) => !forms[p.id]?.saved) ?? plants[0])?.id ?? null);
      } catch (err: any) {
        const errMsg = err?.response?.data?.message || err?.message || 'Không thể tải chi tiết đơn hàng để thẩm định.';
        const msgStr = Array.isArray(errMsg) ? errMsg.join(', ') : String(errMsg);
        setError(msgStr);
        message.error(msgStr);
      } finally {
        setLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    if (orderId) load(orderId);
  }, [orderId, load]);

  const patchForm = (plantId: string, patch: Partial<PlantForm>) =>
    setPlantForms((prev) => ({ ...prev, [plantId]: { ...prev[plantId], ...patch } }));

  // Đơn theo luật giám sát (đặt từ 13/12): BE bắt buộc đủ 3 mức chấm — cùng điều kiện hasMonitoringRules của BE.
  // Đơn cũ: 3 mức tuỳ chọn (gửi thì BE vẫn lưu), bộ phận rủi ro BE bỏ qua.
  const newRules = Array.isArray(order?.packageSnapshot?.monitoringCommitments);

  // Tải ảnh lên Cloudinary (không hiển thị URL thô): part = OVERVIEW là ảnh toàn cảnh, còn lại là ảnh cận bộ phận.
  const handleUploadPhoto = async (plantId: string, part: 'OVERVIEW' | AssessmentPartKey, file?: File) => {
    if (!file) return;
    setUploadingKey(`${plantId}:${part}`);
    try {
      // Đo vị trí cùng lúc tải ảnh: BE dùng để xét ảnh có chụp gần nhà khách (≤ 500 m) không.
      const [uploaded, gps] = await Promise.all([providerApi.uploadDocument(file), readGps()]);
      setPlantForms((prev) => {
        const f = { ...prev[plantId], ...(gps.gpsLat !== undefined ? { gps } : {}) };
        const next =
          part === 'OVERVIEW'
            ? { ...f, photoUrl: uploaded.url }
            : { ...f, partPhotos: { ...f.partPhotos, [part]: uploaded.url } };
        return { ...prev, [plantId]: { ...next, saved: false } };
      });
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể tải ảnh lên.';
      message.error(msg);
    } finally {
      setUploadingKey(null);
    }
  };

  const removePartPhoto = (plantId: string, part: AssessmentPartKey) =>
    setPlantForms((prev) => {
      const f = prev[plantId];
      const partPhotos = { ...f.partPhotos };
      delete partPhotos[part];
      return { ...prev, [plantId]: { ...f, partPhotos, saved: false } };
    });

  // Chấm 1 bộ phận; bộ phận hết Xấu thì bỏ khỏi cờ rủi ro (BE: RISK_PART_NOT_POOR).
  const setCondition = (plantId: string, part: (typeof PARTS)[number], value: PartCondition) =>
    setPlantForms((prev) => {
      const f = prev[plantId];
      const riskParts = value === 'POOR' ? f.riskParts : f.riskParts.filter((r) => r !== part.key);
      return { ...prev, [plantId]: { ...f, [part.field]: value, riskParts, saved: false } };
    });

  const toggleRiskPart = (plantId: string, key: AssessmentPartKey, on: boolean) =>
    setPlantForms((prev) => {
      const f = prev[plantId];
      const riskParts = on ? [...f.riskParts, key] : f.riskParts.filter((r) => r !== key);
      return { ...prev, [plantId]: { ...f, riskParts, saved: false } };
    });

  const setDecision = (plantId: string, decision: Decision) =>
    setPlantForms((prev) => {
      const f = prev[plantId];
      // Bộ phận rủi ro chỉ đi cùng "Nhận, rủi ro cao" (BE: RISK_PARTS_NOT_ALLOWED).
      return {
        ...prev,
        [plantId]: {
          ...f,
          decision,
          riskParts: decision === 'ACCEPT_HIGH_RISK' ? f.riskParts : [],
          rejectReason: decision === 'REJECT' ? f.rejectReason : '',
          saved: false,
        },
      };
    });

  // Lưu thẩm định cho 1 cây
  const handleSavePlant = async (plantId: string) => {
    if (!order) return;
    const form = plantForms[plantId];
    if (!form) return;
    if (!form.photoUrl || !form.photoUrl.trim()) {
      message.warning('Vui lòng tải lên ảnh toàn cảnh của cây.');
      return;
    }
    if (newRules && (!form.leaf || !form.stem || !form.root)) {
      message.warning('Vui lòng chấm đủ Lá, Thân và Rễ.');
      return;
    }
    const missingPhoto = PARTS.find((part) => form[part.field] === 'POOR' && !form.partPhotos[part.key]);
    if (missingPhoto) {
      message.warning(`${missingPhoto.label} chấm Xấu cần ảnh cận ${missingPhoto.lower}.`);
      return;
    }
    if (form.decision === 'REJECT' && !form.rejectReason) {
      message.warning('Chọn lý do từ chối cây này.');
      return;
    }
    if (newRules && form.decision === 'ACCEPT_HIGH_RISK' && form.riskParts.length === 0) {
      message.warning('Chọn bộ phận rủi ro (bộ phận đã chấm Xấu).');
      return;
    }
    setSavingPlantId(plantId);
    try {
      const isHighRisk = form.decision === 'ACCEPT_HIGH_RISK';
      await providerApi.assessPlant(order.id, plantId, {
        ...(form.leaf ? { leafCondition: form.leaf } : {}),
        ...(form.stem ? { stemCondition: form.stem } : {}),
        ...(form.root ? { rootCondition: form.root } : {}),
        decision: form.decision,
        isHighRisk,
        ...(isHighRisk && newRules ? { riskParts: form.riskParts } : {}),
        ...(form.decision === 'REJECT' && form.rejectReason ? { rejectReason: form.rejectReason } : {}),
        note: form.note || undefined,
        photos: [
          { photoUrl: form.photoUrl.trim(), caption: 'Ảnh toàn cảnh', evidenceType: 'OVERVIEW' as const, ...form.gps },
          // Chỉ gửi ảnh cận của bộ phận đang chấm Xấu (ảnh của bộ phận đã chấm lại thành Tốt thì bỏ).
          ...PARTS.filter((part) => form[part.field] === 'POOR' && form.partPhotos[part.key]).map((part) => ({
            photoUrl: form.partPhotos[part.key]!,
            caption: `Ảnh cận ${part.lower}`,
            evidenceType: part.key,
            ...form.gps,
          })),
        ],
      });
      message.success('Đã lưu thẩm định cây này.');
      patchForm(plantId, { saved: true });
      // Chuyển sang cây kế tiếp chưa lưu (nếu còn).
      const plants: any[] = order.plants ?? [];
      const next = plants.find((p) => p.id !== plantId && !plantForms[p.id]?.saved);
      if (next) setSelectedId(next.id);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể lưu thẩm định cây.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
      if (err?.response?.data?.rawCode === 'ORDER_DEADLINE_PASSED') onClose();
    } finally {
      setSavingPlantId(null);
    }
  };

  // Hoàn tất thẩm định và bàn giao (HANDOVER_IN_PROGRESS -> HANDOVER_AWAITING_CONFIRM)
  const handleComplete = async () => {
    if (!order) return;
    setCompleting(true);
    try {
      await providerApi.completeHandover(order.id);
      message.success('Đã hoàn tất thẩm định! Đơn hàng đang chờ khách hàng xác nhận bàn giao.');
      onClose();
      onChanged();
    } catch (err: any) {
      const rawMsg = err?.response?.data?.message || err?.message || 'Không thể hoàn tất thẩm định bàn giao.';
      const msgText = Array.isArray(rawMsg) ? rawMsg.join(', ') : String(rawMsg);
      if (getApiErrorCode(err) === 'INVALID_STATE_TRANSITION') {
        message.warning('Trạng thái đơn hàng vừa thay đổi. Đang làm mới dữ liệu...');
        onClose();
        onChanged();
      } else {
        message.error(msgText);
        if (err?.response?.data?.rawCode === 'ORDER_DEADLINE_PASSED') onClose();
      }
    } finally {
      setCompleting(false);
    }
  };

  const plants: any[] = order?.plants ?? [];
  const savedCount = plants.filter((p) => plantForms[p.id]?.saved).length;
  const allSaved = plants.length > 0 && savedCount === plants.length;
  const plant = plants.find((p) => p.id === selectedId) ?? plants[0];
  const form: PlantForm | undefined = plant ? plantForms[plant.id] : undefined;
  const plantIdx = plant ? plants.indexOf(plant) : -1;
  const customerPhotos: any[] = plant?.initialPhotos ?? [];

  return (
    <Modal
      title={
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pr-6">
          <span className="text-base font-bold text-[#1E1B2E]">Thẩm định nhận cây</span>
          {order?.orderCode ? (
            <span className="font-mono text-xs font-medium text-[#6E6A8A]">{order.orderCode}</span>
          ) : null}
        </div>
      }
      open={!!orderId}
      onCancel={onClose}
      width={860}
      centered
      styles={{ body: { padding: 0 } }}
      footer={
        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[#ECE7FA]">
          {plants.length > 0 ? (
            <div className="flex items-center gap-3 sm:max-w-[260px] flex-1">
              <span className="text-xs text-[#6E6A8A] whitespace-nowrap">
                Đã lưu {savedCount}/{plants.length} cây
              </span>
              <div className="h-1.5 flex-1 rounded-full bg-[#ECE7FA] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#6027D2] transition-all"
                  style={{ width: `${(savedCount / plants.length) * 100}%` }}
                />
              </div>
            </div>
          ) : (
            <span />
          )}
          <div className="flex items-center justify-end gap-2">
            <Button onClick={onClose} className="!rounded-xl">
              Đóng
            </Button>
            <Button
              type="primary"
              onClick={handleComplete}
              loading={completing}
              disabled={!order || !allSaved}
              className="!rounded-xl !font-bold"
            >
              Hoàn tất & gửi biên bản
            </Button>
          </div>
        </div>
      }
    >
      {loading ? (
        <div className="py-16 text-center">
          <Spin size="large" />
          <p className="mt-3 text-sm text-[#6E6A8A]">Đang tải danh sách cây cần bàn giao...</p>
        </div>
      ) : !order ? (
        <div className="py-12 text-center space-y-4">
          <Empty
            description={
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#1E1B2E]">
                  {error || 'Không thể tải danh sách cây của đơn hàng.'}
                </p>
                <p className="text-xs text-[#6E6A8A]">Vui lòng kiểm tra lại kết nối mạng hoặc thử tải lại.</p>
              </div>
            }
          />
          {orderId && (
            <Button type="primary" onClick={() => load(orderId)} className="!rounded-xl">
              Thử tải lại
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)] border-t border-[#ECE7FA] md:min-h-[380px]">
          {/* Danh sách cây */}
          <div className="flex md:flex-col gap-2 overflow-x-auto md:overflow-y-auto md:max-h-[64vh] p-3 bg-[#FAF9FD] border-b md:border-b-0 md:border-r border-[#ECE7FA]">
            {plants.map((p) => {
              const f = plantForms[p.id];
              const active = p.id === plant?.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  className={`shrink-0 min-w-[150px] md:min-w-0 text-left rounded-xl px-3 py-2 border transition-colors focus-visible:outline-2 focus-visible:outline-[#6027D2] ${
                    active ? 'bg-white border-[#DCCFF8] shadow-sm' : 'border-transparent hover:bg-white'
                  }`}
                >
                  <span className="block text-[13px] font-semibold text-[#1E1B2E] truncate">{p.name}</span>
                  {f?.saved ? (
                    <span className="flex items-center gap-1 text-[11.5px] text-[#15803D] whitespace-nowrap">
                      <CheckCircleOutlined /> Đã lưu ·{' '}
                      {f.decision === 'REJECT' ? (
                        <span className="text-[#DC2626] font-semibold">{DECISION_LABEL.REJECT}</span>
                      ) : (
                        (DECISION_LABEL[f.decision] ?? 'Nhận')
                      )}
                    </span>
                  ) : (
                    <span className="block text-[11.5px] text-[#6E6A8A]">Chưa lưu</span>
                  )}
                  {f?.decision === 'ACCEPT_HIGH_RISK' && f.riskParts.length > 0 ? (
                    <span className="block text-[11.5px] text-[#B45309] whitespace-nowrap">
                      Rủi ro: {f.riskParts.map((r) => PART_LABEL[r]).join(', ')}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Thẩm định cây đang chọn */}
          {plant && form ? (
            <div className="p-4 sm:p-5 space-y-4 min-w-0 md:max-h-[64vh] md:overflow-y-auto">
              <div className="flex flex-wrap items-center gap-2">
                <h5 className="m-0 text-sm font-bold text-[#1E1B2E]">
                  {plant.name}
                  {plant.speciesName ? <span className="font-normal text-[#6E6A8A]"> ({plant.speciesName})</span> : null}
                </h5>
                {plant.isValueDeclared && plant.declaredValue && (
                  <Tag color="gold" className="!rounded-md !text-[11px] !m-0">
                    Khai giá {Number(plant.declaredValue).toLocaleString('vi-VN')}đ
                  </Tag>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Ảnh khách chụp lúc gửi — chỉ để đối chiếu, không dùng làm ảnh thẩm định của vườn */}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#4B4764] mb-1.5 h-4 truncate">Ảnh khách chụp lúc gửi</div>
                  {customerPhotos.length > 0 ? (
                    <Image.PreviewGroup>
                      <div className="aspect-[4/3] w-full rounded-xl overflow-hidden border border-[#ECE7FA] bg-[#F5F3FF] [&_.ant-image]:!w-full [&_.ant-image]:!h-full">
                        <Image
                          src={customerPhotos[0].photoUrl}
                          alt="Ảnh khách chụp"
                          width="100%"
                          height="100%"
                          className="!w-full !h-full object-cover"
                        />
                      </div>
                      {customerPhotos.length > 1 && (
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                          {customerPhotos.slice(1).map((ph: any, i: number) => (
                            <Image
                              key={ph.id || i}
                              src={ph.photoUrl}
                              alt="Ảnh khách chụp"
                              width={44}
                              height={44}
                              className="rounded-lg object-cover border border-[#ECE7FA]"
                            />
                          ))}
                        </div>
                      )}
                    </Image.PreviewGroup>
                  ) : (
                    <div className="aspect-[4/3] w-full rounded-xl border border-[#ECE7FA] bg-[#FAF9FD] grid place-items-center text-xs text-[#6E6A8A]">
                      Khách không gửi ảnh
                    </div>
                  )}
                  <AiRecognitionPanel photos={customerPhotos} />
                </div>

                {/* Ảnh toàn cảnh vườn chụp khi nhận (bắt buộc, OVERVIEW) — chỉ upload & xem trước, không hiện URL thô */}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#4B4764] mb-1.5 h-4 truncate">
                    Ảnh toàn cảnh <span className="text-[#C2410C]" title="Bắt buộc">*</span>
                  </div>
                  {form.photoUrl ? (
                    <>
                      <div className="aspect-[4/3] w-full rounded-xl overflow-hidden border border-[#ECE7FA] bg-[#F5F3FF] [&_.ant-image]:!w-full [&_.ant-image]:!h-full">
                        <Image
                          src={form.photoUrl}
                          alt="Ảnh thẩm định"
                          width="100%"
                          height="100%"
                          className="!w-full !h-full object-cover"
                          fallback="https://placehold.co/320x240?text=Ảnh+lỗi"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-1.5">
                        <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white border border-[#DDD6FE] text-xs font-semibold text-[#6027D2] hover:bg-[#EDE9FE]">
                          {uploadingKey === `${plant.id}:OVERVIEW` ? <Spin size="small" /> : <UploadOutlined />}
                          <span>Đổi ảnh</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="hidden"
                            onChange={(e) => handleUploadPhoto(plant.id, 'OVERVIEW', e.target.files?.[0])}
                          />
                        </label>
                        <Button size="small" danger type="text" onClick={() => patchForm(plant.id, { photoUrl: '', saved: false })}>
                          Xoá ảnh
                        </Button>
                      </div>
                    </>
                  ) : (
                    <label className="cursor-pointer aspect-[4/3] w-full rounded-xl border-[1.5px] border-dashed border-[#C4B5FD] bg-[#FBF9FF] hover:bg-[#F5F3FF] grid place-items-center text-xs font-semibold text-[#6027D2]">
                      <span className="inline-flex items-center gap-2 whitespace-nowrap">
                        {uploadingKey === `${plant.id}:OVERVIEW` ? <Spin size="small" /> : <UploadOutlined />}
                        Chụp hoặc tải ảnh
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => handleUploadPhoto(plant.id, 'OVERVIEW', e.target.files?.[0])}
                      />
                    </label>
                  )}
                </div>
              </div>

              {/* Phiếu chấm Lá / Thân / Rễ — bộ phận chấm Xấu mới hiện ô ảnh cận (BE: PART_PHOTO_REQUIRED) */}
              <div>
                <div className="text-xs font-semibold text-[#4B4764] mb-1.5">
                  Chấm tình trạng{' '}
                  {newRules ? (
                    <span className="text-[#C2410C]" title="Bắt buộc">
                      *
                    </span>
                  ) : null}
                </div>
                <div className="rounded-xl border border-[#ECE7FA] divide-y divide-[#ECE7FA]">
                  {PARTS.map((part) => {
                    const value = form[part.field];
                    const partUrl = form.partPhotos[part.key];
                    const uploading = uploadingKey === `${plant.id}:${part.key}`;
                    return (
                      <div
                        key={part.key}
                        className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 px-3 py-2 min-h-[48px]"
                      >
                        <span className="w-10 shrink-0 text-[13px] font-semibold text-[#1E1B2E]">{part.label}</span>
                        <Segmented
                          size="small"
                          value={value || ''}
                          onChange={(v) => setCondition(plant.id, part, v as PartCondition)}
                          options={CONDITION_OPTIONS.map((o) => ({
                            value: o.value,
                            label: (
                              <span
                                className={`whitespace-nowrap px-1 ${o.value === 'POOR' && value === 'POOR' ? 'text-[#B42318] font-semibold' : ''}`}
                              >
                                {o.label}
                              </span>
                            ),
                          }))}
                        />
                        <div className="flex-1" />
                        {value === 'POOR' ? (
                          partUrl ? (
                            <div className="relative w-[96px] h-[64px] shrink-0 rounded-lg overflow-hidden border border-[#ECE7FA] [&_.ant-image]:!w-full [&_.ant-image]:!h-full">
                              <Image
                                src={partUrl}
                                alt={`Ảnh cận ${part.lower}`}
                                width="100%"
                                height="100%"
                                className="!w-full !h-full object-cover"
                              />
                              <button
                                type="button"
                                onClick={() => removePartPhoto(plant.id, part.key)}
                                aria-label={`Xoá ảnh cận ${part.lower}`}
                                className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/55 text-white text-[11px] leading-5 text-center hover:bg-black/75"
                              >
                                ×
                              </button>
                            </div>
                          ) : (
                            <label className="w-[96px] h-[64px] shrink-0 cursor-pointer rounded-lg border-[1.5px] border-dashed border-[#F59E0B] bg-[#FFFBEB] hover:bg-[#FEF3C7] grid place-items-center text-[11px] font-semibold text-[#B45309]">
                              <span className="whitespace-nowrap">
                                {uploading ? <Spin size="small" /> : <UploadOutlined />} Ảnh cận {part.lower}
                                <span className="text-[#C2410C]"> *</span>
                              </span>
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp"
                                className="hidden"
                                onChange={(e) => handleUploadPhoto(plant.id, part.key, e.target.files?.[0])}
                              />
                            </label>
                          )
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-[#4B4764] mb-1.5">Quyết định</div>
                <Segmented
                  block
                  vertical={narrow}
                  value={form.decision}
                  onChange={(v) => setDecision(plant.id, v as Decision)}
                  options={DECISION_OPTIONS}
                />
                {/* Cờ rủi ro ghi 1–2 bộ phận, chỉ bộ phận đã chấm Xấu (BE: RISK_PARTS_*). Đơn cũ BE bỏ qua → ẩn. */}
                {form.decision === 'ACCEPT_HIGH_RISK' && newRules && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="text-xs font-semibold text-[#4B4764] whitespace-nowrap">
                      Bộ phận rủi ro <span className="text-[#C2410C]">*</span>
                    </span>
                    {PARTS.map((part) => {
                      const flagged = form.riskParts.includes(part.key);
                      return (
                        <Checkbox
                          key={part.key}
                          checked={flagged}
                          disabled={form[part.field] !== 'POOR' || (!flagged && form.riskParts.length >= MAX_RISK_PARTS)}
                          onChange={(e) => toggleRiskPart(plant.id, part.key, e.target.checked)}
                          className="!text-xs whitespace-nowrap"
                        >
                          {part.label}
                        </Checkbox>
                      );
                    })}
                  </div>
                )}
                {/* Lý do từ chối (BE rejectReason). "Cây yếu" cần ít nhất 1 bộ phận chấm Xấu (REJECT_REASON_NOT_POOR). */}
                {form.decision === 'REJECT' && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="text-xs font-semibold text-[#4B4764] whitespace-nowrap">
                      Lý do từ chối <span className="text-[#C2410C]">*</span>
                    </span>
                    <Radio.Group
                      size="small"
                      optionType="button"
                      value={form.rejectReason || undefined}
                      onChange={(e) => patchForm(plant.id, { rejectReason: e.target.value as RejectReason, saved: false })}
                      options={REJECT_REASON_OPTIONS.map((o) => ({
                        ...o,
                        disabled: o.value === 'POOR_CONDITION' && !PARTS.some((part) => form[part.field] === 'POOR'),
                      }))}
                    />
                    {form.rejectReason === 'CANNOT_CARE' && (
                      <span className="w-full text-[11.5px] text-[#991B1B]">
                        Không phải do cây: từ chối hết thì khách hoàn 100%, vườn bị tính 1 lần bỏ đơn.
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div>
                <div className="text-xs font-semibold text-[#4B4764] mb-1.5">Ghi chú hiện trạng</div>
                <Input.TextArea
                  rows={2}
                  value={form.note}
                  onChange={(e) => patchForm(plant.id, { note: e.target.value, saved: false })}
                  placeholder="Ví dụ: Rễ khoẻ, lá dưới hơi vàng đã xử lý, giá thể ẩm tốt..."
                  className="!rounded-xl text-xs"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[#6E6A8A]">
                  Cây {plantIdx + 1}/{plants.length}
                </span>
                <Button
                  onClick={() => handleSavePlant(plant.id)}
                  loading={savingPlantId === plant.id}
                  disabled={form.saved}
                  icon={form.saved ? <CheckCircleOutlined /> : undefined}
                  className="!rounded-xl !font-semibold !border-[#DCCFF8] !text-[#6027D2] disabled:!text-[#15803D] disabled:!bg-[#F0FDF4] disabled:!border-[#BBF7D0]"
                >
                  {form.saved ? 'Đã lưu' : 'Lưu cây này'}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
