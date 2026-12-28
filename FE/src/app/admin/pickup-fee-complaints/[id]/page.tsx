'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeftOutlined, EnvironmentOutlined, ReloadOutlined } from '@ant-design/icons';
import { App, Button, Image, Input, Radio, Spin, Tag } from 'antd';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import {
  CANCEL_CODE_LABEL,
  COMPLAINT_STATUS,
  REJECT_REASON_LABEL,
  pickupFeeComplaintApi,
  type ComplaintPhoto,
  type PickupFeeComplaintDetail,
} from '@/lib/pickup-fee-complaint.api';
import AdminSidebar from '../../components/AdminSidebar';
import AdminHeader from '../../components/AdminHeader';

const MAX_DISTANCE_M = 500; // BE PICKUP_PHOTO_MAX_DISTANCE_M
const NOTE_MAX = 1000;
const vnd = (v: string | number) => `${Number(v || 0).toLocaleString('vi-VN')} VNĐ`;
const at = (iso: string | null | undefined) => (iso ? dayjs(iso).format('HH:mm DD/MM/YYYY') : '—');
const COND: Record<string, { label: string; cls: string }> = {
  GOOD: { label: 'Tốt', cls: 'bg-emerald-50 text-emerald-700' },
  NORMAL: { label: 'Bình thường', cls: 'bg-slate-100 text-slate-700' },
  POOR: { label: 'Xấu', cls: 'bg-red-50 text-red-600' },
};

function Distance({ photo }: { photo: ComplaintPhoto }) {
  if (photo.distanceM == null)
    return <span className="text-[10.5px] font-semibold text-[#6E6A8A] whitespace-nowrap">Không có vị trí</span>;
  const near = photo.distanceM <= MAX_DISTANCE_M;
  return (
    <span className={`text-[10.5px] font-semibold whitespace-nowrap ${near ? 'text-emerald-700' : 'text-red-600'}`}>
      <EnvironmentOutlined /> cách {photo.distanceM.toLocaleString('vi-VN')} m
    </span>
  );
}

function Thumbs({ photos, withDistance }: { photos: ComplaintPhoto[]; withDistance?: boolean }) {
  if (photos.length === 0) return <span className="text-xs text-[#6E6A8A]">Không có ảnh</span>;
  return (
    <div className="flex flex-wrap gap-2">
      {photos.map((p) => (
        <div key={p.photoUrl} className="flex flex-col gap-1 w-[112px]">
          <Image src={p.photoUrl} alt={p.caption || 'Ảnh'} width={112} height={112} className="!w-[112px] !h-[112px] object-cover rounded-lg" />
          {withDistance && <Distance photo={p} />}
        </div>
      ))}
    </div>
  );
}

/** GET /admin/pickup-fee-complaints/:id + POST .../resolve. */
export default function AdminPickupFeeComplaintDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const [mounted, setMounted] = useState(false);
  const [data, setData] = useState<PickupFeeComplaintDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [decision, setDecision] = useState<'UPHELD' | 'REJECTED' | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted && (!isAuthenticated || user?.role !== 'ADMIN')) router.replace('/auth/login');
  }, [mounted, isAuthenticated, user, router]);
  const isAdmin = mounted && isAuthenticated && user?.role === 'ADMIN';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await pickupFeeComplaintApi.get(id));
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không tải được hồ sơ khiếu nại.');
    } finally {
      setLoading(false);
    }
  }, [id, message]);
  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  const submit = async () => {
    if (!data || !decision || !note.trim()) return;
    setSaving(true);
    try {
      const res = await pickupFeeComplaintApi.resolve(data.id, { decision, note: note.trim() });
      message.success(
        res.moneyOutcome === 'MANUAL'
          ? 'Đã phán khách đúng. Phí lấy cây đã chuyển cho vườn từ trước: cần thu lại và hoàn khách bằng tay.'
          : res.moneyOutcome === 'REFUNDED'
            ? 'Đã phán khách đúng. Phí lấy cây chuyển sang lệnh hoàn khách.'
            : 'Đã phán vườn đúng. Lệnh chi phí lấy cây hết bị giữ.',
      );
      load();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không phán được khiếu nại.');
    } finally {
      setSaving(false);
    }
  };

  if (!isAdmin || (loading && !data)) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center">
        <Spin size="large" />
      </div>
    );
  }
  if (!data) return null;
  const o = data.order;
  const status = COMPLAINT_STATUS[data.status];
  const open = data.status === 'OPEN';

  return (
    <div className="h-screen overflow-hidden bg-[#F8F9FA] flex">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader />
        <main className="flex-1 p-6 space-y-5 overflow-y-auto">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 flex-wrap">
              <Link href="/admin/pickup-fee-complaints" className="text-[#6027D2] text-sm font-semibold whitespace-nowrap">
                <ArrowLeftOutlined /> Khiếu nại phí lấy cây
              </Link>
              <h1 className="text-xl font-bold text-[#1E1B2E] m-0 whitespace-nowrap">Đơn #{o.orderCode}</h1>
              <Tag color={status.color} className="!m-0">{status.label}</Tag>
            </div>
            <Button icon={<ReloadOutlined />} onClick={load} className="!rounded-xl !border-[#ECE7FA] text-[#6027D2] font-semibold">
              Làm mới
            </Button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="bg-white rounded-2xl border border-[#ECE7FA] p-4 text-xs flex flex-col gap-1.5">
              <b className="text-sm text-[#1E1B2E]">Đơn huỷ</b>
              <div><span className="text-[#6E6A8A]">Lý do huỷ: </span><b>{CANCEL_CODE_LABEL[o.cancelCode ?? ''] ?? o.cancelCode}</b></div>
              <div><span className="text-[#6E6A8A]">Ghi chú vườn: </span>{o.cancelReason || '—'}</div>
              <div><span className="text-[#6E6A8A]">Giờ hẹn: </span>{at(o.scheduledPickupAt)}</div>
              <div><span className="text-[#6E6A8A]">Vườn mở phiên nhận cây: </span>{at(data.handoverStartedAt)}</div>
              <div><span className="text-[#6E6A8A]">Huỷ lúc: </span>{at(o.cancelledAt)}</div>
              <div><span className="text-[#6E6A8A]">Địa chỉ: </span>{o.pickupAddress}</div>
            </div>
            <div className="bg-white rounded-2xl border border-[#ECE7FA] p-4 text-xs flex flex-col gap-1.5">
              <b className="text-sm text-[#1E1B2E]">Hai bên</b>
              <div><span className="text-[#6E6A8A]">Khách: </span><b>{data.customer.fullName || '—'}</b></div>
              <div>
                <span className="text-[#6E6A8A]">Nhà vườn: </span><b>{data.provider.displayName || '—'}</b>
                <span className="text-[#6E6A8A]"> · đã bỏ {data.provider.cancelledOrderCount} đơn</span>
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-[#ECE7FA] p-4 text-xs flex flex-col gap-1.5">
              <b className="text-sm text-[#1E1B2E]">Phí lấy cây</b>
              <div className="text-lg font-extrabold text-[#1E1B2E]">{vnd(data.payout?.amount ?? 0)}</div>
              <div className="text-[#6E6A8A]">
                {data.payout?.status === 'PAID'
                  ? `Đã chuyển cho vườn lúc ${at(data.payout.paidAt)}`
                  : data.payout?.status === 'CANCELLED'
                    ? 'Đã huỷ lệnh chi, tiền hoàn về khách'
                    : data.payout?.holdReason
                      ? 'Đang giữ, chưa chuyển cho vườn'
                      : 'Chờ chuyển cho vườn'}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-4 flex flex-col gap-2">
            <b className="text-sm text-[#1E1B2E]">Khách khiếu nại · {at(data.createdAt)}</b>
            <p className="text-sm text-[#1E1B2E] m-0">{data.reason}</p>
            <Image.PreviewGroup>
              <Thumbs photos={data.photoUrls.map((u) => ({ photoUrl: u }))} />
            </Image.PreviewGroup>
          </div>

          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-4 flex flex-col gap-3">
            <b className="text-sm text-[#1E1B2E]">So ảnh từng cây</b>
            <Image.PreviewGroup>
              {data.plants.map((p) => {
                const last = p.assessments[0];
                return (
                  <div key={p.plantId} className="grid grid-cols-1 md:grid-cols-[180px_1fr_1fr] gap-3 border-t border-[#ECE7FA] pt-3">
                    <div className="text-xs flex flex-col gap-1">
                      <b className="text-sm text-[#1E1B2E]">{p.name}</b>
                      <span className="text-[#6E6A8A]">{p.speciesName || '—'}</span>
                      {p.handoverDecision === 'REJECT' && (
                        <span className="text-red-600 font-semibold">
                          Từ chối: {REJECT_REASON_LABEL[p.rejectReason ?? ''] ?? 'không ghi lý do'}
                        </span>
                      )}
                      {last && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {(['leafCondition', 'stemCondition', 'rootCondition'] as const).map((k, i) =>
                            last[k] ? (
                              <span key={k} className={`px-1.5 rounded text-[11px] font-semibold whitespace-nowrap ${COND[last[k]!].cls}`}>
                                {['Lá', 'Thân', 'Rễ'][i]} {COND[last[k]!].label}
                              </span>
                            ) : null,
                          )}
                        </div>
                      )}
                      {last?.note && <span className="italic text-[#4B4764]">&ldquo;{last.note}&rdquo;</span>}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11px] font-bold text-[#6E6A8A]">ẢNH KHÁCH LÚC ĐẶT ĐƠN</span>
                      <Thumbs photos={p.customerPhotos} />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11px] font-bold text-[#6E6A8A]">ẢNH VƯỜN KHÁM · {at(last?.assessedAt)}</span>
                      <Thumbs photos={last?.photos ?? []} withDistance />
                    </div>
                  </div>
                );
              })}
              {data.cancelPhotos.length > 0 && (
                <div className="border-t border-[#ECE7FA] pt-3 flex flex-col gap-1.5">
                  <span className="text-[11px] font-bold text-[#6E6A8A]">ẢNH VƯỜN CHỤP LÚC HUỶ</span>
                  <Thumbs photos={data.cancelPhotos} withDistance />
                </div>
              )}
            </Image.PreviewGroup>
          </div>

          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-4 flex flex-col gap-3">
            <b className="text-sm text-[#1E1B2E]">Phán quyết</b>
            {open ? (
              <>
                <Radio.Group value={decision} onChange={(e) => setDecision(e.target.value)} className="flex flex-col gap-2">
                  <Radio value="UPHELD">
                    <b>Khách đúng</b>
                    <span className="text-xs text-[#6E6A8A]"> · phí lấy cây hoàn về khách, vườn bị tính 1 lần bỏ đơn</span>
                  </Radio>
                  <Radio value="REJECTED">
                    <b>Vườn đúng</b>
                    <span className="text-xs text-[#6E6A8A]"> · vườn giữ phí lấy cây</span>
                  </Radio>
                </Radio.Group>
                <Input.TextArea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={NOTE_MAX}
                  showCount
                  autoSize={{ minRows: 3, maxRows: 6 }}
                  placeholder="Lý do phán (khách và vườn đều đọc được)"
                />
                <Button
                  type="primary"
                  loading={saving}
                  disabled={!decision || !note.trim()}
                  onClick={submit}
                  className="!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold self-end"
                >
                  Xác nhận phán quyết
                </Button>
              </>
            ) : (
              <div className="text-sm">
                <b>{status.label}</b> · {at(data.resolvedAt)}
                <p className="m-0 mt-1 text-[#4B4764]">{data.resolutionNote}</p>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
