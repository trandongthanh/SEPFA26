'use client';

import React, { useState } from 'react';
import { App, Button, Image, Input, Radio, Tag } from 'antd';
import { getApiErrorMessage } from '@/lib/api';
import {
  careFeedbackApi,
  feedbackParts,
  FEEDBACK_EVIDENCE_LABEL,
  FEEDBACK_NOTE_MIN,
  FEEDBACK_OUTCOME,
  type CareFeedback,
  type CareFeedbackPlant,
  type FeedbackEvidenceType,
} from '@/lib/care-feedback.api';
import type { CareReportItem } from '@/lib/provider.api';
import { FeedbackReplyPhotos, fmtFeedbackTime, hoursLeftText } from '@/components/care-feedback/FeedbackParts';

/**
 * Cây Admin phán được (BE resolve): dòng vườn kháng đang chờ (PENDING_ADMIN), hoặc dòng thành lỗi vì vườn im lặng
 * mà chưa phán (BE tự chặn lật khi đơn đã qua kỳ chăm / khách đã lấy về → CARE_FEEDBACK_SILENCE_LOCKED).
 */
export const judgeablePlants = (fb: CareFeedback): CareFeedbackPlant[] =>
  fb.plants.filter((r) => r.outcome === 'PENDING_ADMIN' || (fb.silent && r.outcome === 'FAULT' && !r.resolvedAt));

/** Hạn Admin gần nhất của phản ánh (dòng vườn kháng có hạn 72 giờ). */
export const nearestAdminDue = (fb: CareFeedback): string | null =>
  fb.plants
    .filter((r) => r.outcome === 'PENDING_ADMIN' && r.adminDueAt)
    .map((r) => r.adminDueAt as string)
    .sort()[0] ?? null;

const Thumb: React.FC<{ url: string; label: string }> = ({ url, label }) => (
  <div className="flex flex-col items-center gap-0.5">
    <Image src={url} alt="" width={64} height={64} className="!rounded-lg object-cover border border-[#ECE7FA]" />
    <span className="text-[10px] text-[#8B86A4]">{label}</span>
  </div>
);

/** Một phản ánh: khách phản ánh (kèm ảnh báo cáo kỳ theo cây) · vườn trả lời · phán từng cây. */
const FeedbackJudge: React.FC<{ fb: CareFeedback; report?: CareReportItem | null; onResolved: () => void }> = ({
  fb,
  report,
  onResolved,
}) => {
  const { message } = App.useApp();
  const [verdict, setVerdict] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const judgeable = judgeablePlants(fb);
  const reportPlants = (report?.plants ?? []).filter((p) => fb.plants.some((r) => r.plantId === p.plant.id));

  const submit = async () => {
    setSaving(true);
    try {
      await careFeedbackApi.adminResolve(fb.id, {
        plants: judgeable.map((r) => ({ plantId: r.plantId, fault: verdict[r.plantId] })),
        note: note.trim(),
      });
      message.success('Đã chốt phán quyết.');
      setVerdict({});
      setNote('');
      onResolved();
    } catch (err) {
      message.error(getApiErrorMessage(err) || 'Không chốt được phán quyết.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-xl border border-[#ECE7FA] p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <b className="text-[#1E1B2E] text-[13px]">Khách phản ánh</b>
            <span className="text-[#8B86A4] whitespace-nowrap">{fmtFeedbackTime(fb.createdAt)}</span>
          </div>
          <p className="m-0 italic text-[#4B4764]">&ldquo;{fb.note || 'Không ghi chú'}&rdquo;</p>
          {reportPlants.length > 0 && (
            <Image.PreviewGroup>
              <span className="text-[#8B86A4]">Ảnh báo cáo kỳ {fb.periodIndex}</span>
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                {reportPlants.map((p) => (
                  <div key={p.plant.id} className="flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-[#4B4764] whitespace-nowrap">{p.plant.name ?? 'Cây'}</span>
                    <div className="flex flex-wrap gap-2">
                      {p.photos.map((ph, i) => (
                        <Thumb
                          key={ph.photoUrl + i}
                          url={ph.photoUrl}
                          label={FEEDBACK_EVIDENCE_LABEL[ph.evidenceType as FeedbackEvidenceType] ?? ph.evidenceType}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Image.PreviewGroup>
          )}
        </div>
        <div className="rounded-xl border border-[#ECE7FA] p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <b className="text-[#1E1B2E] text-[13px]">Vườn trả lời</b>
            <span className="text-[#8B86A4] whitespace-nowrap">
              {fb.repliedAt ? fmtFeedbackTime(fb.repliedAt) : fb.awaitingReply ? `Hạn ${hoursLeftText(fb.replyDueAt)}` : ''}
            </span>
          </div>
          {fb.silent ? (
            <p className="m-0 text-[#B42318] font-semibold">Vườn không trả lời trong 48 giờ.</p>
          ) : fb.awaitingReply ? (
            <p className="m-0 text-[#8B86A4]">Vườn chưa trả lời.</p>
          ) : (
            <p className="m-0 text-[#1E1B2E] whitespace-pre-line">{fb.replyNote}</p>
          )}
          <FeedbackReplyPhotos fb={fb} />
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <b className="text-[#1E1B2E] text-[13px]">Từng cây</b>
        {fb.plants.map((r) => {
          const can = judgeable.includes(r);
          return (
            <div
              key={r.plantId}
              className={`flex items-center justify-between gap-3 flex-wrap rounded-xl border px-3 py-2.5 ${can ? 'border-[#FDE68A] bg-[#FFFDF5]' : 'border-[#ECE7FA]'}`}
            >
              <span className="whitespace-nowrap">
                <b className="text-[#1E1B2E]">{r.plantName ?? 'Cây'}</b> · {feedbackParts(r.parts)}
                {r.appealed && <span className="text-[#B54708]"> · vườn kháng</span>}
                {r.inScope && <span className="text-[#8B86A4]"> · có trong cờ lúc nhận</span>}
              </span>
              {can ? (
                <Radio.Group
                  size="small"
                  optionType="button"
                  buttonStyle="solid"
                  value={verdict[r.plantId]}
                  onChange={(e) => setVerdict((v) => ({ ...v, [r.plantId]: e.target.value }))}
                  options={[
                    { label: 'Vườn lỗi', value: true },
                    { label: 'Không lỗi', value: false },
                  ]}
                />
              ) : (
                <Tag color={FEEDBACK_OUTCOME[r.outcome].color} className="!m-0 !rounded-md !font-semibold">
                  {FEEDBACK_OUTCOME[r.outcome].label}
                </Tag>
              )}
            </div>
          );
        })}
        {Array.from(new Set(fb.plants.map((r) => r.adminNote).filter(Boolean))).map((n) => (
          <p key={n} className="m-0 text-[#4B4764]">
            <b>Ghi chú phán quyết:</b> {n}
          </p>
        ))}
      </div>

      {judgeable.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <b className="text-[#1E1B2E] text-[13px]">
            Ghi chú phán quyết <span className="text-[#C0262D]">*</span>
          </b>
          <Input.TextArea
            rows={2}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: ảnh kỳ 1 rễ còn trắng, kỳ 3 thâm đen — vườn lỗi"
          />
          <div className="flex justify-end">
            <Button
              type="primary"
              loading={saving}
              disabled={note.trim().length < FEEDBACK_NOTE_MIN || judgeable.some((r) => verdict[r.plantId] === undefined)}
              onClick={submit}
              className="!rounded-xl !bg-[#6027D2] !border-none !font-semibold"
            >
              Chốt phán quyết
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

export default FeedbackJudge;
