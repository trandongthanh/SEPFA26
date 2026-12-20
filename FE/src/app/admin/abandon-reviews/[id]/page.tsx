'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeftOutlined, PhoneOutlined, ReloadOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, App, Button, Image, Input, Modal, Spin, Tag } from 'antd';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import { AbandonAbsence, AbandonReviewDetail, adminApi } from '@/lib/admin.api';
import AdminSidebar from '../../components/AdminSidebar';
import AdminHeader from '../../components/AdminHeader';
import { formatVnd } from '../../disputes/dispute-ui';
import {
  ABANDON_NOTE_MAX,
  ABANDON_NOTE_MIN,
  ABSENCE_MAX_DISTANCE_M,
  AbsentCountTag,
  EarlyReturnTag,
  fmtDateTime,
  isStaleAbandonError,
  toAbandonError,
  waitedText,
} from '../abandon-ui';

function Section({
  title,
  children,
  extra,
  className = 'bg-white border-[#ECE7FA]',
}: {
  title: string;
  children: React.ReactNode;
  extra?: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-2xl border p-5 space-y-3 ${className}`}>
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <h3 className="text-sm font-bold text-[#1E1B2E] m-0">{title}</h3>
        {extra}
      </div>
      {children}
    </section>
  );
}

// Nhãn GPS dưới mỗi ảnh: trong 500 m → xanh, xa hơn → cam, không có GPS → xám.
function DistanceLabel({ distanceM }: { distanceM: number | null }) {
  if (distanceM === null || distanceM === undefined) {
    return <span className="text-[11px] font-semibold text-[#4B4764] bg-[#F2F1F6] rounded-md px-1.5 py-0.5">Không có GPS</span>;
  }
  const near = distanceM <= ABSENCE_MAX_DISTANCE_M;
  return (
    <span
      className={`text-[11px] font-semibold rounded-md px-1.5 py-0.5 ${
        near ? 'text-[#065F46] bg-[#D1FAE5]' : 'text-[#93370D] bg-[#FEF0C7]'
      }`}
    >
      GPS · cách {Math.round(distanceM).toLocaleString('vi-VN')} m{near ? '' : ' (quá xa)'}
    </span>
  );
}

function AbsenceCard({ index, absence }: { index: number; absence: AbandonAbsence }) {
  return (
    <article className="rounded-xl border border-[#F1EDFA] bg-[#FCFBFF] p-4 space-y-3">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <h4 className="text-sm font-bold text-[#1E1B2E] m-0">Lần vắng {index + 1}</h4>
        <span className="text-xs text-[#6E6A8A]">Vườn báo lúc {fmtDateTime(absence.reportedAt)}</span>
      </div>
      {absence.note && (
        <p className="text-xs text-[#4B4764] bg-white border border-[#F1EDFA] rounded-lg px-3 py-2 m-0 leading-relaxed">
          “{absence.note}”
        </p>
      )}
      {absence.photos.length === 0 ? (
        <p className="text-xs text-[#6E6A8A] m-0">Không có ảnh (dữ liệu cũ).</p>
      ) : (
        <Image.PreviewGroup>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {absence.photos.map((photo, i) => (
              <figure key={`${photo.photoUrl}-${i}`} className="m-0 flex flex-col gap-1.5">
                <Image
                  src={photo.photoUrl}
                  alt={`Ảnh báo vắng lần ${index + 1} – ${i + 1}`}
                  className="!rounded-lg object-cover border border-[#ECE7FA] aspect-[4/3]"
                  rootClassName="!block"
                  width="100%"
                />
                <figcaption>
                  <DistanceLabel distanceM={photo.distanceM} />
                </figcaption>
              </figure>
            ))}
          </div>
        </Image.PreviewGroup>
      )}
    </article>
  );
}

function ContactRow({ label, name, phone }: { label: string; name: string | null; phone: string | null }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="text-xs text-[#6E6A8A]">{label}</div>
        <div className="text-sm font-semibold text-[#1E1B2E] truncate">{name || '—'}</div>
      </div>
      {phone ? (
        <a
          href={`tel:${phone}`}
          className="inline-flex items-center gap-1.5 h-10 px-3 rounded-xl border border-[#DDD6FE] text-[#6027D2] text-xs font-semibold whitespace-nowrap hover:bg-[#FAF8FF]"
        >
          <PhoneOutlined /> {phone}
        </a>
      ) : (
        <span className="text-xs text-[#6E6A8A]">Chưa có SĐT</span>
      )}
    </div>
  );
}

// Các mốc của chặng trả cây — dựng từ dữ liệu BE trả (không có mốc nào thì bỏ qua).
function buildTimeline(r: AbandonReviewDetail) {
  const items: { at: string; title: string; dot: string }[] = [];
  if (r.order.serviceEndAt) {
    items.push({ at: r.order.serviceEndAt, title: 'Khách bấm lấy cây về sớm', dot: '#6027D2' });
  } else if (r.order.careDueAt) {
    items.push({ at: r.order.careDueAt, title: 'Hết hạn chăm, chuyển sang trả cây', dot: '#6027D2' });
  }
  r.absences.forEach((a, i) =>
    items.push({
      at: a.reportedAt,
      title: `Khách vắng lần ${i + 1} – vườn huỷ phiên trả`,
      dot: i === 0 ? '#D97706' : '#C0262D',
    })
  );
  if (r.redeliveryAt) {
    items.push({ at: r.redeliveryAt, title: 'Giờ giao lại khách đã chọn', dot: '#6027D2' });
  }
  if (r.order.abandonReviewAt) {
    items.push({ at: r.order.abandonReviewAt, title: 'Đơn vào danh sách xét bỏ cây', dot: '#6E6A8A' });
  }
  if (r.order.abandonedAt) {
    items.push({ at: r.order.abandonedAt, title: 'Admin chốt khách bỏ cây', dot: '#C0262D' });
  }
  if (r.order.plantsCollectedAt) {
    items.push({ at: r.order.plantsCollectedAt, title: 'Khách đã đến lấy cây', dot: '#059669' });
  }
  return items.sort((a, b) => dayjs(a.at).valueOf() - dayjs(b.at).valueOf());
}

export default function AdminAbandonReviewDetailPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const orderId = params?.id;
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [review, setReview] = useState<AbandonReviewDetail | null>(null);
  const [note, setNote] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated || user?.role !== 'ADMIN') {
      router.replace('/auth/login');
    }
  }, [mounted, isAuthenticated, user, router]);

  const isAdmin = mounted && isAuthenticated && user?.role === 'ADMIN';

  const fetchDetail = useCallback(async () => {
    if (!orderId) return;
    setLoading(true);
    setLoadError(null);
    try {
      setReview(await adminApi.getAbandonReview(orderId));
    } catch (err: any) {
      setLoadError(toAbandonError(err, 'Không thể tải hồ sơ xét bỏ cây.'));
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (isAdmin) fetchDetail();
  }, [isAdmin, fetchDetail]);

  const trimmedNote = note.trim();
  const noteValid = trimmedNote.length >= ABANDON_NOTE_MIN && trimmedNote.length <= ABANDON_NOTE_MAX;

  const handleAbandon = async () => {
    if (!review || !noteValid) return;
    setSubmitting(true);
    try {
      const result = await adminApi.abandonOrder(review.order.id, trimmedNote);
      message.success(
        `Đã chốt đơn #${review.order.orderCode} là khách bỏ cây. Nhà vườn giữ cây đến ${dayjs(result.plantHoldUntil).format('DD/MM/YYYY')}.`,
        6
      );
      setConfirmOpen(false);
      setNote('');
      await fetchDetail();
    } catch (err: any) {
      message.error(toAbandonError(err, 'Chốt bỏ cây thất bại.'));
      if (isStaleAbandonError(err)) {
        setConfirmOpen(false);
        await fetchDetail();
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center">
        <Spin size="large" />
      </div>
    );
  }

  const renderBody = () => {
    if (loading && !review) {
      return (
        <div className="py-24 flex justify-center">
          <Spin size="large" />
        </div>
      );
    }
    if (loadError || !review) {
      return (
        <Alert
          type="error"
          showIcon
          message={loadError || 'Không tìm thấy đơn.'}
          action={<Button onClick={fetchDetail}>Thử lại</Button>}
        />
      );
    }

    const r = review;
    const o = r.order;
    const absentCount = r.returnSchedule?.absentCount ?? r.absences.length;
    const timeline = buildTimeline(r);
    const isAbandoned = !!o.abandonedAt;
    // Vườn giữ cây 14 ngày tính từ lúc chốt → ước tính để hiện trước khi bấm.
    const holdUntilPreview = dayjs().add(14, 'day').format('DD/MM/YYYY');
    const s = r.settlementPreview;
    // BE: chốt bỏ cây chia tiền qua settleOrder → còn phản ánh chờ phán thì 409 CARE_FEEDBACK_PENDING.
    const pendingFeedback = !!s?.pendingFeedback;
    const canSubmit = r.canAbandon && !pendingFeedback;

    const moneyRow = (label: string, value: string) => (
      <div className="flex justify-between gap-3 text-xs">
        <span className="text-[#4B4764]">{label}</span>
        <b className="text-[#1E1B2E] whitespace-nowrap">{formatVnd(value)}</b>
      </div>
    );

    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-[#1E1B2E] m-0">Đơn #{o.orderCode}</h1>
            <AbsentCountTag count={absentCount} />
            {o.isEarlyReturn && <EarlyReturnTag />}
            {isAbandoned ? (
              <Tag color="default" className="!rounded-md !m-0">Đã chốt bỏ cây</Tag>
            ) : canSubmit ? (
              <Tag color="success" className="!rounded-md !m-0">Đủ điều kiện chốt</Tag>
            ) : (
              <Tag color="warning" className="!rounded-md !m-0">Chưa đủ điều kiện chốt</Tag>
            )}
          </div>
          {o.abandonReviewAt && !isAbandoned && (
            <p className="text-xs text-[#6E6A8A] m-0">
              Vào danh sách xét lúc {fmtDateTime(o.abandonReviewAt)} · đã chờ {waitedText(o.abandonReviewAt)}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_400px] gap-5 items-start">
          <div className="space-y-5 min-w-0">
            <Section title="Diễn biến trả cây">
              {timeline.length === 0 ? (
                <p className="text-xs text-[#6E6A8A] m-0">Chưa có mốc nào.</p>
              ) : (
                <ol className="list-none m-0 p-0">
                  {timeline.map((t, i) => (
                    <li key={`${t.title}-${t.at}`} className="flex gap-3">
                      <div className="flex flex-col items-center w-3.5">
                        <span className="w-3 h-3 rounded-full mt-1 flex-none" style={{ background: t.dot }} />
                        {i < timeline.length - 1 && <span className="flex-1 w-0.5 bg-[#ECE7FA] min-h-[18px]" />}
                      </div>
                      <div className="pb-3.5">
                        <div className="text-xs font-semibold text-[#1E1B2E]">{t.title}</div>
                        <div className="text-[11px] text-[#6E6A8A]">{fmtDateTime(t.at)}</div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </Section>

            <Section
              title="Bằng chứng khách vắng"
              extra={
                <span className="text-[11px] text-[#6E6A8A]">
                  Mỗi lần cần ít nhất 1 ảnh có GPS cách địa chỉ khách ≤ {ABSENCE_MAX_DISTANCE_M} m
                </span>
              }
            >
              {r.absences.length === 0 ? (
                <p className="text-xs text-[#6E6A8A] m-0">Chưa có lần báo vắng nào.</p>
              ) : (
                <div className="space-y-3">
                  {r.absences.map((a, i) => (
                    <AbsenceCard key={a.handoverId} index={i} absence={a} />
                  ))}
                </div>
              )}
            </Section>

            <Section title="Thông tin đơn">
              <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-xs m-0">
                <dt className="text-[#6E6A8A]">Số cây</dt>
                <dd className="m-0 font-semibold">{o.plantCount} cây</dd>
                <dt className="text-[#6E6A8A]">Gói chăm</dt>
                <dd className="m-0 font-semibold">
                  {o.durationDays} ngày ·{' '}
                  {o.careStartedAt ? dayjs(o.careStartedAt).format('DD/MM/YYYY') : '—'} →{' '}
                  {o.careDueAt ? dayjs(o.careDueAt).format('DD/MM/YYYY') : '—'}
                </dd>
                <dt className="text-[#6E6A8A]">Địa chỉ trả cây</dt>
                <dd className="m-0">{o.pickupAddress || '—'}</dd>
                <dt className="text-[#6E6A8A]">Lấy cây về sớm</dt>
                <dd className="m-0">{o.serviceEndAt ? `Có · khách bấm lúc ${fmtDateTime(o.serviceEndAt)}` : 'Không'}</dd>
              </dl>
            </Section>
          </div>

          <aside className="space-y-5 min-w-0">
            <Section title={isAbandoned ? 'Liên hệ' : 'Liên hệ trước khi chốt'}>
              <div className="space-y-3">
                <ContactRow label="Khách hàng" name={r.customer.fullName} phone={r.customer.phone} />
                <div className="h-px bg-[#F1EDFA]" />
                <ContactRow label="Nhà vườn" name={r.provider.displayName} phone={r.provider.phone} />
              </div>
            </Section>

            {isAbandoned ? (
              <Section title="Đã chốt khách bỏ cây">
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs m-0">
                  <dt className="text-[#6E6A8A]">Chốt lúc</dt>
                  <dd className="m-0 font-semibold">{fmtDateTime(o.abandonedAt)}</dd>
                  <dt className="text-[#6E6A8A]">Ghi chú</dt>
                  <dd className="m-0 whitespace-pre-line">{o.abandonNote || '—'}</dd>
                  <dt className="text-[#6E6A8A]">Vườn giữ cây đến</dt>
                  <dd className="m-0 font-semibold">{fmtDateTime(o.plantHoldUntil)}</dd>
                  <dt className="text-[#6E6A8A]">Khách lấy cây</dt>
                  <dd className="m-0">
                    {o.plantsCollectedAt ? (
                      <span className="text-[#059669] font-semibold">Đã lấy lúc {fmtDateTime(o.plantsCollectedAt)}</span>
                    ) : (
                      <span className="text-[#B45309] font-semibold">Khách chưa đến lấy</span>
                    )}
                  </dd>
                </dl>
              </Section>
            ) : (
              <>
                <Section title="Tiền chia nếu chốt (hệ thống tính)" className="bg-[#FAF8FF] border-[#DDD6FE]">
                  {s ? (
                    <div className="flex flex-col gap-2">
                      {moneyRow('Khách được hoàn', s.customerReceives)}
                      {moneyRow('Nhà vườn nhận', s.providerReceives)}
                      {moneyRow('Phí nền tảng', s.platformFee)}
                      <div className="h-px bg-[#E4DDF7]" />
                      {moneyRow('Trả lại tiền bảo đảm khai giá cho khách', s.declaredDepositReturned)}
                      {moneyRow('Trả lại tiền bảo đảm cho nhà vườn', s.securityDepositReturned)}
                      <p className="text-[11px] text-[#5F5A7A] m-0 leading-relaxed">
                        Dịch vụ thêm khách đã trả mà vườn chưa làm sẽ được hoàn cho khách (đã cộng vào dòng “Khách được hoàn”).
                        {o.isEarlyReturn && ' Phần công chưa dùng do khách lấy cây về sớm cũng đã được cộng vào.'}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-[#6E6A8A] m-0">
                      Chưa tính được số tiền (sổ của đơn chưa khớp). Vẫn có thể chốt, nhưng nên báo đội kỹ thuật kiểm tra trước.
                    </p>
                  )}
                </Section>

                <Section title="Chốt khách bỏ cây">
                  <ul className="m-0 pl-4 text-xs text-[#4B4764] leading-relaxed space-y-0.5">
                    <li>Đơn chuyển sang <b>Hoàn tất</b> và chia tiền ngay.</li>
                    <li>Nhà vườn giữ cây cho khách <b>14 ngày</b> (đến khoảng {holdUntilPreview}).</li>
                    <li>Khách không mở tranh chấp được nữa.</li>
                    <li>Khách và nhà vườn nhận thông báo.</li>
                  </ul>
                  {!r.canAbandon && (
                    <Alert
                      type="warning"
                      showIcon
                      message="Đơn chưa đủ điều kiện chốt"
                      description="Chỉ chốt được khi khách vắng 2 lần, hoặc vắng 1 lần mà quá 48 giờ chưa chọn giờ giao lại, và đơn vẫn đang chăm."
                    />
                  )}
                  {pendingFeedback && (
                    <div className="flex items-center justify-between gap-2 flex-wrap rounded-lg bg-[#FFFAEB] px-2.5 py-2">
                      <span className="text-[11px] font-semibold text-[#B54708] whitespace-nowrap">Còn phản ánh chờ phán</span>
                      <Link href={`/admin/care-feedbacks/${o.id}?code=${encodeURIComponent(o.orderCode)}`} className="text-[11px] font-bold text-[#6027D2] whitespace-nowrap">
                        Phán trước →
                      </Link>
                    </div>
                  )}
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="abandon-note" className="text-xs font-semibold text-[#1E1B2E]">
                      Ghi chú chốt <span className="text-[#C0262D]">*</span>
                    </label>
                    <Input.TextArea
                      id="abandon-note"
                      rows={4}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={ABANDON_NOTE_MAX}
                      disabled={!canSubmit}
                      placeholder="Vd: Đã gọi khách 3 lần ngày 04/12 không nghe máy, nhắn Zalo không phản hồi."
                      className="!rounded-xl"
                    />
                    <span className="text-[11px] text-[#6E6A8A]">
                      Tối thiểu {ABANDON_NOTE_MIN}, tối đa {ABANDON_NOTE_MAX} ký tự · {trimmedNote.length}/{ABANDON_NOTE_MAX}
                    </span>
                  </div>
                  <Button
                    block
                    danger
                    type="primary"
                    size="large"
                    disabled={!canSubmit || !noteValid}
                    onClick={() => setConfirmOpen(true)}
                    className="!rounded-xl !font-bold"
                  >
                    Chốt khách bỏ cây
                  </Button>
                </Section>
              </>
            )}
          </aside>
        </div>

        <Modal
          title={<span className="font-bold text-[#1E1B2E]">Chốt đơn #{o.orderCode} là khách bỏ cây?</span>}
          width={560}
          open={confirmOpen}
          onCancel={() => !submitting && setConfirmOpen(false)}
          onOk={handleAbandon}
          okText="Xác nhận chốt"
          cancelText="Huỷ"
          confirmLoading={submitting}
          okButtonProps={{ danger: true, className: '!rounded-xl !font-semibold' }}
          cancelButtonProps={{ className: '!rounded-xl', disabled: submitting }}
          centered
        >
          <div className="flex flex-col gap-3 pt-2">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs m-0 bg-[#FAF8FF] border border-[#ECE7FA] rounded-xl p-3.5">
              <dt className="text-[#6E6A8A]">Khách hàng</dt>
              <dd className="m-0 font-semibold">
                {r.customer.fullName || '—'} · vắng {absentCount} lần
              </dd>
              {s && (
                <>
                  <dt className="text-[#6E6A8A]">Nhà vườn nhận</dt>
                  <dd className="m-0 font-semibold">{formatVnd(s.providerReceives)}</dd>
                  <dt className="text-[#6E6A8A]">Khách được hoàn</dt>
                  <dd className="m-0 font-semibold">{formatVnd(s.customerReceives)}</dd>
                </>
              )}
              <dt className="text-[#6E6A8A]">Vườn giữ cây đến</dt>
              <dd className="m-0 font-semibold">khoảng {holdUntilPreview}</dd>
              <dt className="text-[#6E6A8A]">Ghi chú</dt>
              <dd className="m-0 whitespace-pre-line">{trimmedNote}</dd>
            </dl>
            <Alert
              type="error"
              showIcon
              icon={<WarningOutlined />}
              message={
                <span>
                  Đơn chuyển sang hoàn tất và hệ thống chia tiền ngay. <b>Không thể hoàn tác.</b>
                </span>
              }
            />
          </div>
        </Modal>
      </div>
    );
  };

  return (
    <div className="h-screen overflow-hidden bg-[#F8F9FA] flex">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader />
        <main className="flex-1 p-6 space-y-5 overflow-y-auto">
          <div className="flex items-center justify-between gap-3">
            <Button
              type="link"
              icon={<ArrowLeftOutlined />}
              onClick={() => router.push('/admin/abandon-reviews')}
              className="!px-0 !text-[#6027D2] !font-semibold"
            >
              Danh sách chờ xét
            </Button>
            <Button
              icon={<ReloadOutlined />}
              onClick={fetchDetail}
              loading={loading && !!review}
              className="!rounded-xl !border-[#ECE7FA] text-[#6027D2] font-semibold"
            >
              Làm mới
            </Button>
          </div>
          {renderBody()}
        </main>
      </div>
    </div>
  );
}
