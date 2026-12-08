'use client';

import React, { useMemo, useState } from 'react';
import { App, Button, Image, Input, Upload } from 'antd';
import { CameraOutlined, DeleteOutlined, LoadingOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import {
  CancelReturnPayload,
  HANDOVER_CANCEL_MAX_PHOTOS,
  HANDOVER_CANCEL_REASON_MAX,
  ReturnCancelReasonCode,
  providerApi,
} from '@/lib/provider.api';
import { distanceToPickupMeters, mapsLink, readGps } from '@/lib/geo';
import { getApiErrorCode } from '@/lib/api';

/**
 * Nội dung "Không giao được cây" trong hộp thoại Trả cây (không phải hộp thoại riêng — trang cha chuyển
 * nội dung tại chỗ, không chồng popup). Vườn huỷ phiên TRẢ cây — POST /orders/:id/return/cancel (RETURN_IN_PROGRESS → IN_CARE). Luật theo BE
 * (handover.service.ts → cancelReturn):
 *   OTHER           → chỉ cần lý do; không tính khách vắng (hẹn lại).
 *   CUSTOMER_ABSENT → 1–5 ảnh, ít nhất 1 ảnh cách điểm lấy cây ≤ 500 m (đơn có toạ độ); tối đa 2 lần;
 *                     lần 2 chỉ từ giờ giao lại khách chọn trở đi (returnSchedule.secondAbsenceWindow.from).
 */

const ABSENCE_MAX_DISTANCE_M = 500;
const MAX_ABSENCES = 2;

export interface OrderForReturnCancel {
  id: string;
  orderCode: string;
  pickupAddress?: string | null;
  pickupGpsLat?: string | number | null;
  pickupGpsLng?: string | number | null;
  customerAbsentCount?: number;
  // Danh sách đơn không có returnSchedule → dùng cột thô redeliveryAt làm mốc báo vắng lần 2.
  redeliveryAt?: string | null;
  returnSchedule?: {
    absentCount?: number;
    secondAbsenceWindow?: { from: string; to: null } | null;
  } | null;
}

interface Photo {
  photoUrl: string;
  gpsLat?: number;
  gpsLng?: number;
}

const fmt = (iso: string) => dayjs(iso).format('DD/MM HH:mm');

interface Props {
  order: OrderForReturnCancel | null;
  onClose: () => void;
  onCancelled: () => void;
}

export default function ReturnCancelPanel({ order, onClose, onCancelled }: Props) {
  const { message } = App.useApp();
  const [choice, setChoice] = useState<ReturnCancelReasonCode | null>(null);
  const [reason, setReason] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const absentCount = order?.returnSchedule?.absentCount ?? order?.customerAbsentCount ?? 0;
  const secondFrom =
    order?.returnSchedule?.secondAbsenceWindow?.from ?? (absentCount === 1 ? order?.redeliveryAt ?? null : null);

  // Lý do "Khách vắng nhà" chưa dùng được lúc này (khớp 409 của BE) → khoá lựa chọn, ghi rõ vì sao.
  const absentBlockedWhy = useMemo(() => {
    if (absentCount >= MAX_ABSENCES) return 'Khách đã vắng đủ 2 lần, đơn đang chờ Admin xét.';
    if (absentCount === 1) {
      if (!secondFrom) return 'Khách chưa chọn giờ giao lại nên chưa báo vắng lần 2 được.';
      if (dayjs().isBefore(dayjs(secondFrom))) return `Báo vắng lần 2 được từ ${fmt(secondFrom)} (giờ giao lại khách chọn).`;
    }
    return null;
  }, [absentCount, secondFrom]);

  const pickup = { gpsLat: order?.pickupGpsLat, gpsLng: order?.pickupGpsLng };
  const hasPickupGps = distanceToPickupMeters({ gpsLat: 0, gpsLng: 0 }, pickup) !== null;
  const distances = photos.map((p) => distanceToPickupMeters(p, pickup));
  const hasNearPhoto = distances.some((d) => d !== null && d <= ABSENCE_MAX_DISTANCE_M);

  const isAbsent = choice === 'CUSTOMER_ABSENT';
  const trimmedReason = reason.trim();
  // Đơn có toạ độ mà chưa ảnh nào ≤ 500 m → BE sẽ trả ABSENCE_GPS_TOO_FAR, chặn luôn ở đây.
  const gpsMissing = isAbsent && photos.length > 0 && hasPickupGps && !hasNearPhoto;
  const canSubmit =
    !!choice &&
    trimmedReason.length > 0 &&
    !uploading &&
    (!isAbsent || (!absentBlockedWhy && photos.length > 0 && !gpsMissing));

  const handleUpload = async (file: File) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      message.error('Chỉ hỗ trợ ảnh JPG, PNG hoặc WEBP.');
      return false;
    }
    if (file.size > 5 * 1024 * 1024) {
      message.error('Ảnh tối đa 5 MB.');
      return false;
    }
    if (photos.length >= HANDOVER_CANCEL_MAX_PHOTOS) {
      message.warning(`Tối đa ${HANDOVER_CANCEL_MAX_PHOTOS} ảnh.`);
      return false;
    }
    setUploading(true);
    try {
      const [uploaded, gps] = await Promise.all([providerApi.uploadDocument(file), readGps()]);
      if (gps.gpsLat === undefined) {
        message.warning('Không lấy được vị trí GPS cho ảnh này. Hãy bật định vị của trình duyệt rồi chụp lại.');
      }
      setPhotos((prev) => [...prev, { photoUrl: uploaded.url, ...gps }].slice(0, HANDOVER_CANCEL_MAX_PHOTOS));
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Tải ảnh thất bại, vui lòng thử lại.');
    } finally {
      setUploading(false);
    }
    return false;
  };

  const handleSubmit = async () => {
    if (!order || !choice || !canSubmit) return;
    const payload: CancelReturnPayload = { reason: trimmedReason, reasonCode: choice };
    if (isAbsent) payload.photos = photos;
    setSubmitting(true);
    try {
      await providerApi.cancelReturn(order.id, payload);
      message.success(
        isAbsent
          ? absentCount + 1 >= MAX_ABSENCES
            ? 'Đã báo khách vắng lần 2. Đơn chuyển Admin xét "khách bỏ cây", vườn tiếp tục giữ cây.'
            : 'Đã báo khách vắng. Khách có 48 giờ để chọn giờ giao lại.'
          : 'Đã huỷ phiên trả cây. Đơn quay về "Đang chăm sóc" để hẹn lại.',
        6,
      );
      onCancelled();
      onClose();
    } catch (err: any) {
      const code = getApiErrorCode(err);
      // Đơn đã rời "đang bàn giao trả" (vườn vừa chốt biên bản ở tab khác…) / đã vắng đủ lần → tải lại đơn.
      if (code === 'INVALID_STATE_TRANSITION' || code === 'ABSENCE_LIMIT_REACHED') {
        message.error(
          code === 'INVALID_STATE_TRANSITION'
            ? 'Đơn không còn ở bước bàn giao trả cây. Trang sẽ tải lại trạng thái mới.'
            : err?.response?.data?.message,
        );
        onCancelled();
        onClose();
      } else {
        // Interceptor (lib/api.ts) đã đổi mã lỗi BE thành câu tiếng Việt.
        message.error(err?.response?.data?.message || 'Huỷ phiên trả cây thất bại.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const optionClass = (active: boolean, disabled: boolean) =>
    `flex gap-3 items-start rounded-xl px-3.5 py-3 text-left w-full transition-colors ${
      disabled
        ? 'border border-[#ECE7FA] bg-[#FAFAFC] cursor-not-allowed opacity-70'
        : active
          ? 'border-2 border-[#6027D2] bg-[#FAF8FF] cursor-pointer'
          : 'border border-[#ECE7FA] hover:border-[#C4B5FD] cursor-pointer'
    }`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 pt-1">
        <p className="text-xs text-[#6E6A8A] m-0">Phiên trả hiện tại sẽ bị huỷ, đơn quay về “Đang chăm sóc”.</p>

        <fieldset className="flex flex-col gap-2.5 m-0 p-0 border-0">
          <legend className="text-[12.5px] font-bold text-[#4B4764] mb-2 p-0">Lý do huỷ</legend>
          <button
            type="button"
            disabled={!!absentBlockedWhy}
            onClick={() => setChoice('CUSTOMER_ABSENT')}
            className={optionClass(choice === 'CUSTOMER_ABSENT', !!absentBlockedWhy)}
            aria-pressed={choice === 'CUSTOMER_ABSENT'}
          >
            <span className="flex flex-col gap-0.5">
              <b className="text-sm text-[#1E1B2E]">Khách vắng nhà</b>
              <span className="text-xs text-[#4B4764] leading-relaxed">
                {absentBlockedWhy ||
                  `Tính 1 lần khách vắng. Cần 1–${HANDOVER_CANCEL_MAX_PHOTOS} ảnh chụp tại nhà khách, ít nhất 1 ảnh có GPS cách địa chỉ khách ≤ ${ABSENCE_MAX_DISTANCE_M} m.`}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => setChoice('OTHER')}
            className={optionClass(choice === 'OTHER', false)}
            aria-pressed={choice === 'OTHER'}
          >
            <span className="flex flex-col gap-0.5">
              <b className="text-sm text-[#1E1B2E]">Lý do khác (hẹn lại)</b>
              <span className="text-xs text-[#4B4764] leading-relaxed">
                Vd: xe hỏng, mưa lớn, khách xin dời. Không tính là khách vắng, không cần ảnh.
              </span>
            </span>
          </button>
        </fieldset>

        {isAbsent && (
          <div className="flex flex-col gap-2">
            <div className="flex justify-between items-baseline gap-2">
              <span className="text-[12.5px] font-bold text-[#4B4764]">
                Ảnh tại nhà khách <span className="text-red-500">*</span>
              </span>
              <span className="text-[11.5px] text-[#6E6A8A]">
                {photos.length}/{HANDOVER_CANCEL_MAX_PHOTOS} ảnh
              </span>
            </div>
            {order?.pickupAddress && (
              <span className="text-xs text-[#4B4764]">Địa chỉ khách: {order.pickupAddress}</span>
            )}
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
              <Image.PreviewGroup>
                {photos.map((photo, index) => {
                  const d = distances[index];
                  const near = d !== null && d <= ABSENCE_MAX_DISTANCE_M;
                  return (
                    <figure key={photo.photoUrl} className="m-0 flex flex-col gap-1">
                      <div className="relative">
                        <Image
                          src={photo.photoUrl}
                          alt={`Ảnh tại nhà khách ${index + 1}`}
                          className="!w-full aspect-square object-cover rounded-[10px]"
                          rootClassName="!block"
                          width="100%"
                        />
                        <button
                          type="button"
                          aria-label={`Xoá ảnh ${index + 1}`}
                          onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== index))}
                          className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-red-600 text-white grid place-items-center text-[11px] shadow"
                        >
                          <DeleteOutlined />
                        </button>
                      </div>
                      <figcaption className="flex flex-col gap-0.5">
                        {photo.gpsLat === undefined || photo.gpsLng === undefined ? (
                          <span className="self-start text-[11px] font-semibold rounded-md px-1.5 py-0.5 text-[#4B4764] bg-[#F2F1F6]">
                            Không lấy được GPS
                          </span>
                        ) : (
                          <>
                            <span
                              className={`self-start text-[11px] font-semibold rounded-md px-1.5 py-0.5 ${
                                d === null
                                  ? 'text-[#065F46] bg-[#D1FAE5]'
                                  : near
                                    ? 'text-[#065F46] bg-[#D1FAE5]'
                                    : 'text-[#93370D] bg-[#FEF0C7]'
                              }`}
                            >
                              {d === null ? 'Có vị trí GPS' : `Cách nhà khách ${d.toLocaleString('vi-VN')} m`}
                            </span>
                            <a
                              href={mapsLink(photo.gpsLat, photo.gpsLng)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[11px] text-[#6027D2] hover:underline"
                            >
                              Xem chỗ chụp trên bản đồ
                            </a>
                          </>
                        )}
                      </figcaption>
                    </figure>
                  );
                })}
              </Image.PreviewGroup>
              {photos.length < HANDOVER_CANCEL_MAX_PHOTOS && (
                <Upload
                  showUploadList={false}
                  accept="image/png,image/jpeg,image/webp"
                  beforeUpload={(file) => handleUpload(file)}
                  disabled={uploading}
                >
                  <button
                    type="button"
                    className="w-full aspect-square rounded-[10px] border-[1.5px] border-dashed border-[#C4B5FD] bg-[#FBF8FF] text-[#6027D2] text-xs font-semibold flex flex-col items-center justify-center gap-1 cursor-pointer"
                  >
                    {uploading ? <LoadingOutlined /> : <CameraOutlined className="text-lg" />}
                    {photos.length ? 'Chụp thêm' : 'Chụp / tải ảnh'}
                  </button>
                </Upload>
              )}
            </div>
            {gpsMissing ? (
              <span className="text-xs font-medium text-[#B42318]">
                Chưa có ảnh nào chụp trong {ABSENCE_MAX_DISTANCE_M} m quanh nhà khách. Hãy bật định vị và chụp ở ngay
                địa chỉ khách.
              </span>
            ) : (
              <span className="text-[11.5px] text-[#6E6A8A]">
                Bật định vị trên trình duyệt để ảnh kèm vị trí. Khoảng cách tính tới địa chỉ khách đã ghim trên đơn.
              </span>
            )}
          </div>
        )}

        {choice && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="return-cancel-note" className="text-[12.5px] font-bold text-[#4B4764]">
              Ghi chú cho khách <span className="text-red-500">*</span>
            </label>
            <Input.TextArea
              id="return-cancel-note"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={HANDOVER_CANCEL_REASON_MAX}
              showCount
              placeholder={
                isAbsent
                  ? 'Ví dụ: Gọi 3 cuộc lúc 14:05, 14:15, 14:28 không nghe máy, bấm chuông không ai ra.'
                  : 'Ví dụ: Xe hỏng giữa đường, xin hẹn lại chiều mai.'
              }
              className="!rounded-xl"
            />
          </div>
        )}

        {isAbsent && !absentBlockedWhy && (
          <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-3 text-xs leading-relaxed text-[#78350F]">
            {absentCount === 0 ? (
              <>
                <b>Đây là lần vắng thứ 1.</b> Khách có 48 giờ để chọn giờ giao lại; trong lúc chờ, nút “Bắt đầu trả
                cây” tạm khoá. Nếu khách không chọn giờ, hoặc vắng lần 2, đơn chuyển Admin xét “khách bỏ cây”.
              </>
            ) : (
              <>
                <b>Đây là lần vắng thứ 2.</b> Đơn sẽ chuyển Admin xét “khách bỏ cây”. Vườn tiếp tục giữ cây cho tới khi
                Admin chốt.
              </>
            )}
          </div>
        )}
      </div>

      {/* Chân hộp (thay footer của Modal: hộp "Trả cây" của trang cha đặt footer={null} ở chế độ này) */}
      <div className="flex justify-end gap-2 border-t border-[#F1EDFA] pt-3">
        <Button onClick={onClose} disabled={submitting} className="!rounded-xl">
          Đóng
        </Button>
        <Button
          type="primary"
          loading={submitting}
          disabled={!canSubmit}
          onClick={handleSubmit}
          className={
            !canSubmit
              ? '!rounded-xl !font-semibold !bg-[#ECEBF1] !text-[#5F5A7A] !border !border-[#DDDAE6] !opacity-100'
              : isAbsent
                ? '!rounded-xl !bg-[#B45309] hover:!bg-[#92400E] !border-none !font-semibold !text-white'
                : '!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold !text-white'
          }
        >
          {isAbsent ? 'Báo khách vắng & huỷ phiên' : 'Huỷ phiên để hẹn lại'}
        </Button>
      </div>
    </div>
  );
}
