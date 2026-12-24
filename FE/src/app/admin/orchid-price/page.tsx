'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Form, Input, Modal, Popconfirm, Progress, Space, Spin, Table, Tag, Typography } from 'antd';
import { PlusOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useRouter } from 'next/navigation';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';
import { adminApi, OrchidPriceReportView, OrchidPriceSourceItem } from '@/lib/admin.api';
import { useAuthStore } from '@/lib/auth.store';

const money = (v: number | null | undefined) => v == null ? '—' : `${Math.round(v).toLocaleString('vi-VN')} VND`;
const unitLabel = (unit?: string) => ({ mature_plant: 'Cây trưởng thành', branch: 'Cành / nhánh / thân', seedling: 'Cây con / cây giống', kilogram: 'Theo kg' }[unit || ''] || unit || '—');

export default function OrchidPricePage() {
  const router = useRouter();
  const { message } = App.useApp();
  const user = useAuthStore((s) => s.user);
  const authenticated = useAuthStore((s) => s.isAuthenticated);
  const [reports, setReports] = useState<OrchidPriceReportView[]>([]);
  const [sources, setSources] = useState<OrchidPriceSourceItem[]>([]);
  const [selected, setSelected] = useState<OrchidPriceReportView | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanElapsed, setScanElapsed] = useState(0);
  const [sourceForm] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try { setReports(await adminApi.listOrchidPriceReports()); setSources(await adminApi.listOrchidPriceSources()); }
    catch { message.error('Không tải được dữ liệu bảng giá lan.'); }
    finally { setLoading(false); }
  }, [message]);

  // Chờ store đăng nhập nạp xong (giống các trang admin khác) rồi mới kiểm tra,
  // không thì mở thẳng link sẽ bị đẩy về /auth/login rồi sang trang Duyệt nhà vườn.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  useEffect(() => {
    if (!mounted) return;
    if (!authenticated || user?.role !== 'ADMIN') router.replace('/auth/login'); else void load();
  }, [mounted, authenticated, user, router, load]);

  useEffect(() => {
    if (!scanning) return;
    setScanElapsed(0);
    const timer = window.setInterval(() => setScanElapsed((seconds) => seconds + 1), 1000);
    return () => window.clearInterval(timer);
  }, [scanning]);

  const scan = async () => {
    setScanning(true);
    try {
      const started = await adminApi.startOrchidPriceScan({ discoverSources: true, discoveryLimitPerSpecies: 2 });
      message.info('Đã bắt đầu quét. Hệ thống sẽ cập nhật khi hoàn tất.');
      let finished = false;
      for (let i = 0; i < 180; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const current = await adminApi.getOrchidPriceReport(started.id);
        if (current.status !== 'RUNNING') { finished = true; setSelected(current); await load(); break; }
      }
      if (!finished) { await load(); message.warning('Lần quét vẫn đang chạy trên máy chủ. Bạn có thể tải lại sau ít phút.'); }
    } catch { message.error('Không thể bắt đầu quét AI. Hãy kiểm tra crawler và OPENAI_API_KEY.'); }
    finally { setScanning(false); }
  };

  const decide = (decision: 'APPROVED' | 'REJECTED') => {
    if (!selected) return;
    let note = '';
    Modal.confirm({ title: decision === 'APPROVED' ? 'Duyệt bảng giá?' : 'Từ chối bảng giá?', content: <Input.TextArea placeholder="Ghi chú (không bắt buộc)" onChange={(e) => { note = e.target.value; }} />, onOk: async () => { await adminApi.decideOrchidPriceReport(selected.id, { decision, note }); message.success(decision === 'APPROVED' ? 'Đã duyệt bảng giá.' : 'Đã từ chối bảng giá.'); setSelected(null); await load(); } });
  };

  const addSource = async (values: any) => { await adminApi.createOrchidPriceSource(values); sourceForm.resetFields(); message.success('Đã thêm nguồn quét.'); await load(); };

  if (!authenticated || user?.role !== 'ADMIN') return null;
  const summaries = selected?.report?.summaries || [];
  return <div className="h-screen overflow-hidden flex bg-[#FBFAFF]"><AdminSidebar /><div className="flex-1 flex flex-col min-w-0 overflow-hidden"><AdminHeader /><main className="flex-1 overflow-y-auto p-6 space-y-5"><div className="flex items-center justify-between"><div><Typography.Title level={2}>Bảng giá lan AI</Typography.Title><Typography.Text type="secondary">Quét giá 6 tháng gần nhất, duyệt rồi công khai cho người dùng.</Typography.Text></div><Space><Button icon={<ReloadOutlined />} onClick={load}>Tải lại</Button><Button type="primary" icon={<ThunderboltOutlined />} loading={scanning} onClick={scan}>Quét AI</Button></Space></div>
    {scanning && <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-[#17132bcc] backdrop-blur-sm"><div className="w-[min(92vw,520px)] rounded-3xl bg-white px-8 py-10 text-center shadow-2xl"><Spin size="large" /><Typography.Title level={3} className="!mt-6 !mb-2">AI đang quét dữ liệu giá lan</Typography.Title><Typography.Paragraph type="secondary" className="!mb-5">Hệ thống đang tìm nhiều nguồn cho từng loài, tải nội dung website và kiểm tra ngữ cảnh giá. Vui lòng giữ cửa sổ này mở.</Typography.Paragraph><Progress percent={Math.min(99, Math.round((scanElapsed / 540) * 100))} status="active" format={() => `${scanElapsed}s`} /><Typography.Text type="secondary">Khi hoàn tất, report sẽ tự chuyển sang DRAFT để admin kiểm tra.</Typography.Text></div></div>}
    <Card title="Các lần quét"><Table rowKey="id" loading={loading} dataSource={reports} onRow={(r) => ({ onClick: () => setSelected(r) })} columns={[{ title: 'Ngày quét', dataIndex: 'asOf' }, { title: 'Khoảng dữ liệu', render: (_: any, r: OrchidPriceReportView) => `${r.windowStart || '—'} → ${r.windowEnd || '—'}` }, { title: 'Trạng thái', dataIndex: 'status', render: (s: OrchidPriceReportView['status']) => <Tag color={s === 'APPROVED' ? 'green' : s === 'DRAFT' ? 'blue' : s === 'FAILED' ? 'red' : 'gold'}>{s}</Tag> }, { title: 'Mẫu / nguồn', render: (_: any, r: OrchidPriceReportView) => `${r.extractedCount} / ${r.fetchedSources}` }]} /></Card>
    {selected && <Card title={`Chi tiết bảng giá — ${selected.status}`} extra={<Space>{selected.status === 'DRAFT' && <><Button type="primary" onClick={() => decide('APPROVED')}>Duyệt</Button><Button danger onClick={() => decide('REJECTED')}>Từ chối</Button></>}<Button onClick={() => setSelected(null)}>Đóng</Button></Space>}><Typography.Paragraph>{selected.method || 'Chưa có phương pháp'} · {selected.windowStart || '—'} → {selected.windowEnd || '—'}</Typography.Paragraph><Table rowKey={(r: any) => `${r.species}-${r.unit}`} size="small" pagination={{ pageSize: 15 }} dataSource={summaries} columns={[{ title: 'Loài', dataIndex: 'species' }, { title: 'Đơn vị', render: (_: any, r: any) => unitLabel(r.unit) }, { title: 'Giá tham khảo', render: (_: any, r: any) => <b>{money(r.reference_price_vnd)}</b> }, { title: 'Khoảng giá', render: (_: any, r: any) => `${money(r.lowest_price_vnd)} – ${money(r.highest_price_vnd)}` }, { title: 'Mẫu', dataIndex: 'observation_count' }, { title: 'Độ tin cậy', dataIndex: 'confidence' }]} /></Card>}
    <Card title="Nguồn website dùng để quét"><Form form={sourceForm} layout="inline" onFinish={addSource} className="mb-4"><Form.Item name="name" rules={[{ required: true }]}><Input placeholder="Tên nguồn" /></Form.Item><Form.Item name="url" rules={[{ required: true, type: 'url' }]}><Input placeholder="https://..." /></Form.Item><Form.Item name="sourceType" initialValue="website"><Input placeholder="Loại nguồn" /></Form.Item><Button htmlType="submit" icon={<PlusOutlined />} type="dashed">Thêm nguồn</Button></Form><Table rowKey="id" size="small" pagination={false} dataSource={sources} columns={[{ title: 'Tên', dataIndex: 'name' }, { title: 'URL', render: (_: any, r: OrchidPriceSourceItem) => <a href={r.url} target="_blank" rel="noreferrer">{r.url}</a> }, { title: 'Đang dùng', render: (_: any, r: OrchidPriceSourceItem) => <Tag color={r.enabled ? 'green' : 'default'}>{r.enabled ? 'Có' : 'Không'}</Tag> }, { title: '', render: (_: any, r: OrchidPriceSourceItem) => <Popconfirm title="Xóa nguồn này?" onConfirm={async () => { await adminApi.deleteOrchidPriceSource(r.id); await load(); }}><Button danger type="link">Xóa</Button></Popconfirm> }]} /></Card>
  </main></div></div>;
}
