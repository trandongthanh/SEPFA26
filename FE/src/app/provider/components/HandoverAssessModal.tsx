'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { App, Button, Empty, Image, Input, Modal, Radio, Spin, Tag } from 'antd';
import {
  AuditOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  SafetyCertificateOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { providerApi } from '@/lib/provider.api';
import { getApiErrorCode } from '@/lib/api';

/**
 * Hộp thẩm định & bàn giao nhận cây (đơn HANDOVER_IN_PROGRESS) — dùng chung cho trang danh sách và chi tiết đơn.
 *   POST /orders/:id/handover/plants/:plantId/assess  lưu thẩm định từng cây (bắt buộc 1 ảnh vườn tự chụp);
 *   POST /orders/:id/handover/complete                 chốt biên bản → HANDOVER_AWAITING_CONFIRM (chờ khách 2 giờ).
 * `orderId` khác null là mở hộp và tải chi tiết đơn.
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

export default function HandoverAssessModal({ orderId, onClose, onChanged }: Props) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [order, setOrder] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plantForms, setPlantForms] = useState<Record<string, PlantForm>>({});
  const [savingPlantId, setSavingPlantId] = useState<string | null>(null);
  const [uploadingPlantId, setUploadingPlantId] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);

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
      message.success('Đã lưu kết quả thẩm định chậu cây này!');
      patchForm(plantId, { saved: true });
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

  return (
    <Modal
      title={
        <div className="flex items-center gap-2 text-base font-bold text-[#1E1B2E]">
          <AuditOutlined className="text-[#2563EB]" />
          <span>
            Thẩm định hiện trạng & Bàn giao nhận cây {order?.orderCode ? `- ${order.orderCode}` : ''}
          </span>
        </div>
      }
      open={!!orderId}
      onCancel={onClose}
      width={820}
      centered
      footer={
        <div className="flex items-center justify-between pt-3 border-t border-[#ECE7FA]">
          <span className="text-xs text-[#6E6A8A]">
            * Bấm <strong>"Lưu thẩm định chậu này"</strong> cho từng cây trước khi hoàn tất.
          </span>
          <div className="flex items-center gap-2">
            <Button onClick={onClose} className="!rounded-xl">
              Đóng
            </Button>
            <Button
              type="primary"
              onClick={handleComplete}
              loading={completing}
              disabled={!order || !order.plants?.length}
              className="!rounded-xl !bg-[#2563EB] hover:!bg-[#1D4ED8] !font-bold disabled:!opacity-50"
            >
              Hoàn tất thẩm định & Chốt bàn giao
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
                  {error || 'Không thể tải chi tiết chậu cây của đơn hàng.'}
                </p>
                <p className="text-xs text-[#6E6A8A]">Vui lòng kiểm tra lại kết nối mạng hoặc thử tải lại.</p>
              </div>
            }
          />
          {orderId && (
            <Button type="primary" onClick={() => load(orderId)} className="!rounded-xl !bg-[#2563EB]">
              Thử tải lại
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-5 max-h-[72vh] overflow-y-auto pr-1">
          {/* Guide Banner */}
          <div className="bg-[#EFF6FF] border border-[#BFDBFE] rounded-2xl p-4">
            <div className="flex items-start gap-3">
              <SafetyCertificateOutlined className="text-[#2563EB] text-lg mt-0.5" />
              <div>
                <h4 className="font-bold text-[#1E3A8A] text-sm">Quy trình thẩm định tiếp nhận tại vườn</h4>
                <p className="text-xs text-[#3B82F6] mt-0.5 leading-relaxed">
                  Nhà vườn đối chiếu hiện trạng thực tế của từng chậu cây lúc nhận từ shipper/khách hàng. Mỗi chậu cây{' '}
                  <strong>bắt buộc có ít nhất 1 ảnh chụp thẩm định</strong> làm bằng chứng pháp lý khi trách nhiệm chuyển
                  giao sang nhà vườn.
                </p>
              </div>
            </div>
          </div>

          {/* Plants Assessment List */}
          <div className="space-y-4">
            {order.plants?.map((plant: any, idx: number) => {
              const form: PlantForm = plantForms[plant.id] || {
                decision: 'ACCEPT',
                isHighRisk: false,
                note: '',
                photoUrl: '',
                caption: '',
              };

              return (
                <div
                  key={plant.id}
                  className={`p-4 rounded-2xl border transition-all ${
                    form.saved ? 'bg-[#F0FDF4] border-[#BBF7D0]' : 'bg-white border-[#ECE7FA]'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3 pb-3 border-b border-[#F1F5F9]">
                    <div className="flex items-center gap-2">
                      <span className="w-6 h-6 rounded-full bg-[#2563EB] text-white flex items-center justify-center text-xs font-bold">
                        {idx + 1}
                      </span>
                      <h5 className="font-bold text-sm text-[#1E1B2E]">
                        {plant.name} {plant.speciesName ? `(${plant.speciesName})` : ''}
                      </h5>
                      {plant.isValueDeclared && plant.declaredValue && (
                        <Tag color="gold" className="!rounded-md text-[11px]">
                          Giá trị khai báo: {Number(plant.declaredValue).toLocaleString('vi-VN')} VNĐ
                        </Tag>
                      )}
                    </div>

                    {form.saved ? (
                      <Tag color="success" icon={<CheckCircleOutlined />} className="!rounded-md">
                        Đã lưu thẩm định
                      </Tag>
                    ) : (
                      <Tag color="warning" icon={<ClockCircleOutlined />} className="!rounded-md">
                        Chưa lưu thẩm định
                      </Tag>
                    )}
                  </div>

                  <div className="space-y-3">
                    {/* Decision Radio Group */}
                    <div>
                      <label className="block text-xs font-bold text-[#4B4764] mb-1.5">
                        Quyết định thẩm định tiếp nhận:
                      </label>
                      <Radio.Group
                        value={form.decision}
                        onChange={(e) => patchForm(plant.id, { decision: e.target.value, saved: false })}
                        size="small"
                        className="flex flex-wrap gap-2"
                      >
                        <Radio.Button value="ACCEPT" className="!rounded-lg">
                          <span className="inline-flex items-center gap-1.5">
                            <CheckCircleOutlined className="text-emerald-600" />
                            <span>Đồng ý nhận (Bình thường)</span>
                          </span>
                        </Radio.Button>
                        <Radio.Button value="ACCEPT_HIGH_RISK" className="!rounded-lg">
                          <span className="inline-flex items-center gap-1.5">
                            <WarningOutlined className="text-amber-500" />
                            <span>Nhận (Rủi ro cao)</span>
                          </span>
                        </Radio.Button>
                        <Radio.Button value="REJECT" className="!rounded-lg">
                          <span className="inline-flex items-center gap-1.5">
                            <CloseCircleOutlined className="text-rose-500" />
                            <span>Từ chối chậu này</span>
                          </span>
                        </Radio.Button>
                      </Radio.Group>
                    </div>

                    {/* Ảnh khách chụp lúc gửi — chỉ để đối chiếu, không dùng làm ảnh thẩm định của vườn */}
                    {(plant.initialPhotos?.length ?? 0) > 0 && (
                      <div>
                        <label className="block text-xs font-bold text-[#4B4764] mb-1.5">
                          Ảnh khách chụp lúc gửi (để đối chiếu):
                        </label>
                        <Image.PreviewGroup>
                          <div className="flex flex-wrap gap-2">
                            {plant.initialPhotos.map((ph: any, i: number) => (
                              <Image
                                key={ph.id || i}
                                src={ph.photoUrl}
                                alt="Ảnh khách chụp"
                                width={64}
                                height={64}
                                className="rounded-lg object-cover border border-[#ECE7FA]"
                              />
                            ))}
                          </div>
                        </Image.PreviewGroup>
                      </div>
                    )}

                    {/* Ảnh chụp thẩm định hiện trạng (chỉ upload & xem trước, không hiện URL thô) */}
                    <div>
                      <label className="block text-xs font-bold text-[#4B4764] mb-1.5">
                        Ảnh nhà vườn chụp khi nhận cây (bắt buộc, chụp mới):
                      </label>
                      {form.photoUrl ? (
                        <div className="flex items-center gap-3 flex-wrap">
                          <Image
                            src={form.photoUrl}
                            alt="Ảnh thẩm định"
                            width={84}
                            height={84}
                            className="rounded-xl object-cover border border-[#ECE7FA]"
                            fallback="https://placehold.co/84x84?text=Ảnh+lỗi"
                          />
                          <div className="flex items-center gap-2">
                            <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#DDD6FE] text-xs font-semibold text-[#6027D2] hover:bg-[#EDE9FE]">
                              {uploadingPlantId === plant.id ? <Spin size="small" /> : <UploadOutlined />}
                              <span>Đổi ảnh khác</span>
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp"
                                style={{ display: 'none' }}
                                onChange={(e) => handleUploadPhoto(plant.id, e.target.files?.[0])}
                              />
                            </label>
                            <Button size="small" danger onClick={() => patchForm(plant.id, { photoUrl: '', saved: false })}>
                              Xóa ảnh
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <label className="cursor-pointer inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-dashed border-[#C4B5FD] text-xs font-semibold text-[#6027D2] hover:bg-[#F5F3FF]">
                          {uploadingPlantId === plant.id ? <Spin size="small" /> : <UploadOutlined />}
                          <span>Chọn & tải ảnh hiện trạng lên</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            style={{ display: "none" }}
                            onChange={(e) => handleUploadPhoto(plant.id, e.target.files?.[0])}
                          />
                        </label>
                      )}
                    </div>

                    {/* Note */}
                    <div>
                      <label className="block text-xs font-bold text-[#4B4764] mb-1">
                        Ghi chú thẩm định hiện trạng cây (lá, ngọn, rễ, giá thể):
                      </label>
                      <Input.TextArea
                        rows={2}
                        value={form.note}
                        onChange={(e) => patchForm(plant.id, { note: e.target.value, saved: false })}
                        placeholder="Ví dụ: Rễ khỏe, lá dưới hơi vàng đã xử lý, giá thể ẩm tốt..."
                        className="!rounded-xl text-xs"
                      />
                    </div>

                    <div className="flex justify-end pt-1">
                      <Button
                        type="primary"
                        size="small"
                        onClick={() => handleSavePlant(plant.id)}
                        loading={savingPlantId === plant.id}
                        className="!rounded-xl !bg-[#6027D2] !font-semibold text-xs"
                      >
                        Lưu thẩm định chậu #{idx + 1}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Modal>
  );
}
