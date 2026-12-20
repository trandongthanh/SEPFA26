'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Button, Checkbox, Input, Modal, Spin, message } from 'antd';
import { CameraOutlined, DeleteOutlined, ExclamationCircleOutlined } from '@ant-design/icons';
import { getApiErrorCode, getApiErrorMessage } from '@/lib/api';
import { providerApi } from '@/lib/provider.api';
import {
  careFeedbackApi,
  feedbackParts,
  replyPhotoCaption,
  FEEDBACK_NOTE_MIN,
  FEEDBACK_REPLY_MAX_PHOTOS,
  type CareFeedback,
  type FeedbackEvidenceType,
} from '@/lib/care-feedback.api';
import { FeedbackPlantRows, FeedbackReplyPhotos, fmtFeedbackTime, hoursLeftText } from '@/components/care-feedback/FeedbackParts';

/**
 * Khách phản ánh báo cáo kỳ (BE 76b5603) — khối trên trang chi tiết đơn của vườn.
 * Vườn trả lời 1 lần trong 48 giờ: giải trình ≥ 10 ký tự + 1–5 ảnh MỚI (tải sau lúc khách gửi), tick cây muốn kháng.
 * Cây có trong cờ rủi ro lúc nhận → BE tự tính "không trừ", không có ô kháng.
 */

const SLOT_LABEL: Record<FeedbackEvidenceType, string> = {
  OVERVIEW: 'Toàn cảnh',
  LEAF: 'Cận lá',
  STEM: 'Cận thân',
  ROOT: 'Cận rễ',
  SUBSTRATE: 'Giá thể',
};

function replyErrorText(err: unknown): string | null {
  switch (getApiErrorCode(err)) {
    case 'REPORT_PHOTO_DUPLICATE':
      return 'Có ảnh bị dùng 2 lần. Mỗi ô cần một ảnh khác nhau.';
    case 'REPORT_PHOTO_REUSED':
      return 'Có ảnh đã nộp trước đây. Vui lòng chụp ảnh mới.';
    case 'REPORT_PHOTO_UPLOADED_BEFORE_WINDOW':
      return 'Có ảnh tải lên trước lúc khách phản ánh. Vui lòng chụp và tải lại ảnh mới.';
    case 'REPORT_PHOTO_HOST_NOT_ALLOWED':
    case 'REPORT_PHOTO_NOT_FOUND':
      return 'Có ảnh không tìm thấy trên hệ thống. Vui lòng xoá và tải lại ảnh đó.';
    case 'PHOTO_VERIFICATION_UNAVAILABLE':
      return 'Chưa kiểm tra được ảnh lúc này. Vui lòng gửi lại sau ít phút.';
    default:
      return null;
  }
}

interface DraftPhoto {
  plantId: string;
  evidenceType: FeedbackEvidenceType;
  photoUrl: string;
  caption: string;
}

const ReplyModal: React.FC<{ fb: CareFeedback | null; onClose: () => void; onDone: () => void }> = ({ fb, onClose, onDone }) => {
  const [appeal, setAppeal] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<DraftPhoto[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAppeal([]);
    setNote('');
    setPhotos([]);
  }, [fb?.id]);

  if (!fb) return null;
  const full = photos.length >= FEEDBACK_REPLY_MAX_PHOTOS;

  const upload = async (plantId: string, plantName: string, type: FeedbackEvidenceType, file?: File) => {
    if (!file || full) return;
    setUploading(`${plantId}-${type}`);
    try {
      const res = await providerApi.uploadDocument(file);
      setPhotos((prev) =>
        prev.length >= FEEDBACK_REPLY_MAX_PHOTOS
          ? prev
          : [...prev, { plantId, evidenceType: type, photoUrl: res.url, caption: replyPhotoCaption(plantName, type) }]
      );
    } catch (err) {
      message.error(getApiErrorMessage(err) || 'Không thể tải ảnh lên.');
    } finally {
      setUploading(null);
    }
  };

  const submit = async () => {
    setSaving(true);
    try {
      await careFeedbackApi.reply(fb.id, {
        note: note.trim(),
        photos: photos.map(({ evidenceType, photoUrl, caption }) => ({ evidenceType, photoUrl, caption })),
        appealPlantIds: appeal.length > 0 ? appeal : undefined,
      });
      message.success('Đã gửi trả lời phản ánh.');
      onDone();
    } catch (err) {
      message.error(replyErrorText(err) ?? getApiErrorMessage(err) ?? 'Không gửi được trả lời.');
    } finally {
      setSaving(false);
    }
  };

  const canSend = note.trim().length >= FEEDBACK_NOTE_MIN && photos.length >= 1 && !uploading;

  return (
    <Modal
      open
      onCancel={onClose}
      width={640}
      title={<span className="text-base">Trả lời phản ánh kỳ {fb.periodIndex}</span>}
      footer={[
        <Button key="c" onClick={onClose} className="!rounded-xl">
          Để sau
        </Button>,
        <Button
          key="s"
          type="primary"
          loading={saving}
          disabled={!canSend}
          onClick={submit}
          className="!rounded-xl !bg-[#6027D2] !border-none !font-semibold"
        >
          Gửi trả lời
        </Button>,
      ]}
    >
      <div className="flex flex-col gap-4 text-xs">
        <div className="rounded-xl bg-[#FAF8FE] border border-[#ECE7FA] p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="font-bold text-[#1E1B2E] whitespace-nowrap">Khách phản ánh lúc {fmtFeedbackTime(fb.createdAt)}</span>
            <span className="font-semibold text-[#B54708] whitespace-nowrap">Hạn trả lời {hoursLeftText(fb.replyDueAt)}</span>
          </div>
          {fb.note && <p className="italic text-[#4B4764] m-0">&ldquo;{fb.note}&rdquo;</p>}
        </div>

        <div className="flex flex-col gap-2">
          <span className="font-bold text-[#1E1B2E] text-[13px]">
            Từng cây · ảnh mới chụp <span className="text-[#C0262D]">*</span>{' '}
            <span className="font-normal text-[#8B86A4]">(cả phản ánh tối đa {FEEDBACK_REPLY_MAX_PHOTOS} ảnh)</span>
          </span>
          {fb.plants.map((r) => {
            const name = r.plantName ?? 'Cây';
            const mine = photos.filter((p) => p.plantId === r.plantId);
            const slots: FeedbackEvidenceType[] = [...r.parts, 'OVERVIEW'];
            return (
              <div key={r.plantId} className="rounded-xl border border-[#ECE7FA] px-3 py-2.5 flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="whitespace-nowrap">
                    <b className="text-[#1E1B2E]">{name}</b> · {feedbackParts(r.parts)}
                  </span>
                  {r.inScope ? (
                    <span className="text-[#067647] font-semibold whitespace-nowrap">Có trong cờ lúc nhận · không trừ</span>
                  ) : (
                    <Checkbox
                      checked={appeal.includes(r.plantId)}
                      onChange={(e) =>
                        setAppeal((a) => (e.target.checked ? [...a, r.plantId] : a.filter((x) => x !== r.plantId)))
                      }
                    >
                      Kháng lên Admin
                    </Checkbox>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {mine.map((p) => (
                    <div key={p.photoUrl} className="relative flex flex-col items-center gap-0.5">
                      <img src={p.photoUrl} alt="" className="w-16 h-16 rounded-lg object-cover border border-[#ECE7FA]" />
                      <span className="text-[10px] text-[#8B86A4]">{SLOT_LABEL[p.evidenceType]}</span>
                      <button
                        type="button"
                        aria-label="Xoá ảnh"
                        onClick={() => setPhotos((prev) => prev.filter((x) => x !== p))}
                        className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-white/90 text-red-500 flex items-center justify-center shadow text-[10px]"
                      >
                        <DeleteOutlined />
                      </button>
                    </div>
                  ))}
                  {!full &&
                    slots.map((type) => {
                      const busy = uploading === `${r.plantId}-${type}`;
                      return (
                        <label
                          key={type}
                          className="w-16 h-16 rounded-lg border-2 border-dashed border-[#DDD6FE] flex flex-col items-center justify-center text-[#6027D2] gap-0.5 cursor-pointer hover:bg-[#F6F4FC]"
                        >
                          {busy ? <Spin size="small" /> : <CameraOutlined />}
                          <span className="text-[10px] whitespace-nowrap">{SLOT_LABEL[type]}</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            style={{ display: 'none' }}
                            disabled={!!uploading}
                            onChange={(e) => {
                              upload(r.plantId, name, type, e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      );
                    })}
                </div>
              </div>
            );
          })}
          <span className="text-[#8B86A4]">Cây không kháng và không có trong cờ sẽ tính là lỗi vườn.</span>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="font-bold text-[#1E1B2E] text-[13px]">
            Giải trình <span className="text-[#C0262D]">*</span>
          </span>
          <Input.TextArea
            rows={3}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: rễ thâm do mưa nhiều, vườn đã thay dớn mới"
          />
        </div>
      </div>
    </Modal>
  );
};

/** Khối phản ánh trên trang chi tiết đơn của vườn (GET /orders/:id/care-report-feedbacks). Không có phản ánh → ẩn. */
const CareFeedbackPanel: React.FC<{ orderId: string; refreshKey?: unknown }> = ({ orderId, refreshKey }) => {
  const [list, setList] = useState<CareFeedback[]>([]);
  const [open, setOpen] = useState<CareFeedback | null>(null);

  const load = useCallback(() => {
    careFeedbackApi
      .listForOrder(orderId)
      .then(setList)
      .catch(() => setList([]));
  }, [orderId]);

  useEffect(load, [load, refreshKey]);

  if (list.length === 0) return null;
  return (
    <>
      {list.map((fb) => (
        <div
          key={fb.id}
          className={`p-4 rounded-2xl border flex flex-col gap-3 ${fb.awaitingReply ? 'bg-[#FFFBFA] border-[#FECDCA]' : 'bg-white border-[#ECE7FA]'}`}
        >
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <ExclamationCircleOutlined className={fb.awaitingReply ? 'text-[#B42318] text-base' : 'text-[#6027D2] text-base'} />
              <span className={`font-bold text-sm whitespace-nowrap ${fb.awaitingReply ? 'text-[#B42318]' : 'text-[#1E1B2E]'}`}>
                Khách phản ánh báo cáo kỳ {fb.periodIndex}
              </span>
              {fb.awaitingReply && (
                <span className="text-xs font-semibold text-[#B54708] whitespace-nowrap">· trả lời {hoursLeftText(fb.replyDueAt)}</span>
              )}
              {fb.silent && <span className="text-xs font-semibold text-[#B42318] whitespace-nowrap">· không trả lời trong 48 giờ</span>}
            </div>
            {fb.awaitingReply && (
              <Button
                size="small"
                type="primary"
                onClick={() => setOpen(fb)}
                className="!h-8 !px-4 !rounded-xl !bg-[#B42318] !border-none !font-semibold text-xs"
              >
                Trả lời
              </Button>
            )}
          </div>
          {fb.note && <p className="text-xs italic text-[#4B4764] m-0">&ldquo;{fb.note}&rdquo;</p>}
          <FeedbackPlantRows fb={fb} />
          {fb.repliedAt && (
            <div className="border-t border-[#ECE7FA] pt-2.5 flex flex-col gap-2 text-xs">
              <span className="font-semibold text-[#4B4764]">Bạn đã trả lời · {fmtFeedbackTime(fb.repliedAt)}</span>
              <p className="m-0 text-[#1E1B2E] whitespace-pre-line">{fb.replyNote}</p>
              <FeedbackReplyPhotos fb={fb} />
            </div>
          )}
          {fb.plants.some((r) => r.adminNote) && (
            <div className="border-t border-[#ECE7FA] pt-2.5 flex flex-col gap-1 text-xs">
              <span className="font-semibold text-[#4B4764]">Admin phán</span>
              {Array.from(new Set(fb.plants.map((r) => r.adminNote).filter(Boolean))).map((n) => (
                <p key={n} className="m-0 text-[#1E1B2E] whitespace-pre-line">{n}</p>
              ))}
            </div>
          )}
        </div>
      ))}
      <ReplyModal
        fb={open}
        onClose={() => setOpen(null)}
        onDone={() => {
          setOpen(null);
          load();
        }}
      />
    </>
  );
};

export default CareFeedbackPanel;
