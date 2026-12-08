'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Empty, Image, Input, Modal, Segmented, Spin, Tag } from 'antd';
import { CheckCircleOutlined, UploadOutlined } from '@ant-design/icons';
import { providerApi } from '@/lib/provider.api';
import { getApiErrorCode } from '@/lib/api';

/**
 * Hộp thẩm định & bàn giao nhận cây (đơn HANDOVER_IN_PROGRESS) — dùng chung cho trang danh sách và chi tiết đơn.
 *   POST /orders/:id/handover/plants/:plantId/assess  lưu thẩm định từng cây (bắt buộc 1 ảnh vườn tự chụp);
 *   POST /orders/:id/handover/complete                 chốt biên bản → HANDOVER_AWAITING_CONFIRM (chờ khách 2 giờ).
 * `orderId` khác null là mở hộp và tải chi tiết đơn.
 * Bố cục 2 cột: trái là danh sách cây (đã lưu / chưa lưu), phải là phần thẩm định của cây đang chọn.
 * Màn hẹp (< md) danh sách cây thành hàng cuộn ngang phía trên.
 */
type Decision = 'ACCEPT' | 'ACCEPT_HIGH_RISK' | 'ADJUST' | 'REJECT';

interface PlantForm {
  decision: Decision;
  isHighRisk: boolean;
  note: string;
  photoUrl: string;
  caption: string;
  saved?: boolean;
}

interface Props {
  orderId: string | null;
  onClose: () => void;
  /** Đã chốt biên bản, hoặc trạng thái đơn vừa đổi → trang gọi tải lại dữ liệu. */
  onChanged: () => void;
}

const DECISION_OPTIONS: Array<{ value: Decision; label: string }> = [
  { value: 'ACCEPT', label: 'Nhận' },
  { value: 'ACCEPT_HIGH_RISK', label: 'Nhận, rủi ro cao' },
  { value: 'REJECT', label: 'Từ chối' },
];
const DECISION_LABEL: Record<string, string> = {
  ACCEPT: 'Nhận',
  ACCEPT_HIGH_RISK: 'Nhận, rủi ro cao',
  ADJUST: 'Nhận',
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
  const [uploadingPlantId, setUploadingPlantId] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  // Cây đang mở ở cột phải.
  const [selectedId, setSelectedId] = useState<string | null>(null);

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
          forms[p.id] = {
            decision: p.handoverDecision || 'ACCEPT',
            isHighRisk: p.isHighRisk || false,
            note: saved?.note || p.handoverNote || '',
            // Ảnh thẩm định là ảnh VƯỜN tự chụp lúc nhận cây — không lấy sẵn ảnh khách chụp lúc gửi.
            photoUrl: saved?.photos?.[0]?.photoUrl || '',
            caption: 'Ảnh thẩm định hiện trạng tại vườn',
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

  // Tải ảnh thẩm định lên Cloudinary (không hiển thị URL thô cho người dùng)
  const handleUploadPhoto = async (plantId: string, file?: File) => {
    if (!file) return;
    setUploadingPlantId(plantId);
    try {
      const uploaded = await providerApi.uploadDocument(file);
      patchForm(plantId, { photoUrl: uploaded.url, saved: false });
      message.success('Đã tải ảnh thẩm định thành công!');
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể tải ảnh lên.';
      message.error(msg);
    } finally {
      setUploadingPlantId(null);
    }
  };

  // Lưu thẩm định cho 1 cây
  const handleSavePlant = async (plantId: string) => {
    if (!order) return;
    const form = plantForms[plantId];
    if (!form) return;
    if (!form.photoUrl || !form.photoUrl.trim()) {
      message.warning('Vui lòng tải lên ảnh hiện trạng thẩm định.');
      return;
    }
    setSavingPlantId(plantId);
    try {
      await providerApi.assessPlant(order.id, plantId, {
        checklist: { visualCheck: 'PASSED', rootCondition: 'CHECKED' },
        decision: form.decision,
        isHighRisk: form.decision === 'ACCEPT_HIGH_RISK',
        note: form.note || undefined,
        photos: [{ photoUrl: form.photoUrl.trim(), caption: form.caption || 'Ảnh thẩm định hiện trạng tại vườn' }],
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

              <div>
                <div className="text-xs font-semibold text-[#4B4764] mb-1.5">Quyết định</div>
                <Segmented
                  block
                  value={form.decision === 'ADJUST' ? 'ACCEPT' : form.decision}
                  onChange={(v) => patchForm(plant.id, { decision: v as Decision, saved: false })}
                  options={DECISION_OPTIONS}
                />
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

                {/* Ảnh vườn chụp khi nhận (bắt buộc) — chỉ upload & xem trước, không hiện URL thô */}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#4B4764] mb-1.5 h-4 truncate">
                    Ảnh vườn chụp khi nhận <span className="text-[#C2410C]" title="Bắt buộc">*</span>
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
                          {uploadingPlantId === plant.id ? <Spin size="small" /> : <UploadOutlined />}
                          <span>Đổi ảnh</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="hidden"
                            onChange={(e) => handleUploadPhoto(plant.id, e.target.files?.[0])}
                          />
                        </label>
                        <Button size="small" danger type="text" onClick={() => patchForm(plant.id, { photoUrl: '', saved: false })}>
                          Xoá ảnh
                        </Button>
                      </div>
                    </>
                  ) : (
                    <label className="cursor-pointer aspect-[4/3] w-full rounded-xl border-[1.5px] border-dashed border-[#C4B5FD] bg-[#FBF9FF] hover:bg-[#F5F3FF] grid place-items-center text-xs font-semibold text-[#6027D2]">
                      <span className="inline-flex items-center gap-2">
                        {uploadingPlantId === plant.id ? <Spin size="small" /> : <UploadOutlined />}
                        Chụp hoặc tải ảnh
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => handleUploadPhoto(plant.id, e.target.files?.[0])}
                      />
                    </label>
                  )}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-[#4B4764] mb-1.5">Ghi chú hiện trạng (lá, ngọn, rễ, giá thể)</div>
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
