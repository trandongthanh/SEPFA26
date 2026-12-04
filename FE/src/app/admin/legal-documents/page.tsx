'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  FileProtectOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import {
  App,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Spin,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import { useAuthStore } from '@/lib/auth.store';
import {
  adminLegalDocumentsApi,
  type LegalDocumentType,
  type LegalDocumentView,
  type LegalHighlightVariant,
  type LegalIconKey,
  type LegalSectionView,
} from '@/lib/legal-documents.api';
import {
  formatLegalUpdatedAt,
  LEGAL_HIGHLIGHT_OPTIONS,
  LEGAL_ICON_OPTIONS,
  renderLegalContent,
  renderLegalIcon,
} from '@/features/legal-documents/renderLegalSection';
import AdminSidebar from '../components/AdminSidebar';
import AdminHeader from '../components/AdminHeader';

export default function AdminLegalDocumentsPage() {
  const router = useRouter();
  const { message, modal } = App.useApp();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [mounted, setMounted] = useState(false);
  const [activeType, setActiveType] = useState<LegalDocumentType>('TERMS');
  const [doc, setDoc] = useState<LegalDocumentView | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingDoc, setSavingDoc] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Form sửa tiêu đề & đoạn mở đầu văn bản
  const [docTitle, setDocTitle] = useState('');
  const [docIntro, setDocIntro] = useState('');

  // Modal thêm / sửa mục điều khoản
  const [sectionModalOpen, setSectionModalOpen] = useState(false);
  const [editingSection, setEditingSection] = useState<LegalSectionView | null>(null);
  const [sectionSubmitting, setSectionSubmitting] = useState(false);
  const [sectionForm] = Form.useForm();

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated) {
      router.replace('/auth/login');
      return;
    }
    if (user?.role && user.role !== 'ADMIN') {
      message.error('Trang này chỉ dành cho Quản trị viên.');
      router.replace('/');
    }
  }, [mounted, isAuthenticated, user, router, message]);

  const fetchDocument = useCallback(
    async (type: LegalDocumentType) => {
      setLoading(true);
      try {
        const res = await adminLegalDocumentsApi.get(type);
        setDoc(res);
        setDocTitle(res.title || '');
        setDocIntro(res.intro || '');
      } catch (err: any) {
        const msg = err?.response?.data?.message || err?.message || 'Không thể tải văn bản pháp lý.';
        message.error(Array.isArray(msg) ? msg.join(', ') : msg);
      } finally {
        setLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    if (mounted && isAuthenticated && user?.role === 'ADMIN') {
      fetchDocument(activeType);
    }
  }, [mounted, isAuthenticated, user?.role, activeType, fetchDocument]);

  const sortedSections = useMemo(
    () => (doc ? [...doc.sections].sort((a, b) => a.sortOrder - b.sortOrder) : []),
    [doc],
  );

  const handleSaveDocumentMeta = async () => {
    if (!docTitle.trim()) {
      message.warning('Tiêu đề văn bản không được để trống.');
      return;
    }
    setSavingDoc(true);
    try {
      const updated = await adminLegalDocumentsApi.updateDocument(activeType, {
        title: docTitle.trim(),
        intro: docIntro.trim() ? docIntro.trim() : null,
      });
      setDoc(updated);
      setDocTitle(updated.title || '');
      setDocIntro(updated.intro || '');
      message.success('Đã lưu tiêu đề và phần mở đầu.');
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Lưu thông tin văn bản thất bại.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setSavingDoc(false);
    }
  };

  const openCreateSection = () => {
    setEditingSection(null);
    sectionForm.resetFields();
    sectionForm.setFieldsValue({
      title: '',
      content: '',
      iconKey: null,
      highlightVariant: 'NONE',
      isActive: true,
    });
    setSectionModalOpen(true);
  };

  const openEditSection = (sec: LegalSectionView) => {
    setEditingSection(sec);
    sectionForm.setFieldsValue({
      title: sec.title,
      content: sec.content,
      iconKey: sec.iconKey ?? null,
      highlightVariant: sec.highlightVariant || 'NONE',
      isActive: sec.isActive,
    });
    setSectionModalOpen(true);
  };

  const handleSubmitSection = async () => {
    try {
      const values = await sectionForm.validateFields();
      setSectionSubmitting(true);
      const payload = {
        title: values.title.trim(),
        content: values.content.trim(),
        iconKey: (values.iconKey || null) as LegalIconKey | null,
        highlightVariant: (values.highlightVariant || 'NONE') as LegalHighlightVariant,
        isActive: values.isActive ?? true,
      };

      if (editingSection) {
        await adminLegalDocumentsApi.updateSection(editingSection.id, payload);
        message.success('Đã cập nhật mục điều khoản.');
      } else {
        await adminLegalDocumentsApi.createSection(activeType, payload);
        message.success('Đã thêm mục điều khoản mới.');
      }
      setSectionModalOpen(false);
      await fetchDocument(activeType);
    } catch (err: any) {
      if (err?.errorFields) return;
      const msg = err?.response?.data?.message || err?.message || 'Không thể lưu mục điều khoản.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setSectionSubmitting(false);
    }
  };

  const handleToggleActive = async (sec: LegalSectionView, checked: boolean) => {
    try {
      await adminLegalDocumentsApi.updateSection(sec.id, { isActive: checked });
      setDoc((prev) =>
        prev
          ? {
              ...prev,
              sections: prev.sections.map((item) =>
                item.id === sec.id ? { ...item, isActive: checked } : item,
              ),
            }
          : prev,
      );
      message.success(checked ? 'Đã bật hiển thị mục.' : 'Đã ẩn mục khỏi trang công khai.');
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể đổi trạng thái hiển thị.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    }
  };

  const handleDeleteSection = async (sec: LegalSectionView) => {
    try {
      await adminLegalDocumentsApi.deleteSection(sec.id);
      message.success('Đã xoá mục điều khoản.');
      await fetchDocument(activeType);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể xoá mục điều khoản.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    }
  };

  const handleMoveSection = async (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= sortedSections.length) return;
    const next = [...sortedSections];
    const [moved] = next.splice(index, 1);
    next.splice(targetIndex, 0, moved);

    setReordering(true);
    try {
      const updated = await adminLegalDocumentsApi.reorderSections(
        activeType,
        next.map((s) => s.id),
      );
      setDoc(updated);
      message.success('Đã cập nhật thứ tự mục.');
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Không thể sắp xếp thứ tự.';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setReordering(false);
    }
  };

  const handleResetDefaults = () => {
    modal.confirm({
      title: 'Khôi phục nội dung mặc định?',
      content: `Toàn bộ các mục hiện tại của "${activeType === 'TERMS' ? 'Điều khoản dịch vụ' : 'Chính sách bảo mật'}" sẽ được đặt lại về bản chuẩn ban đầu.`,
      okText: 'Khôi phục',
      okButtonProps: { danger: true },
      cancelText: 'Huỷ',
      onOk: async () => {
        setResetting(true);
        try {
          const updated = await adminLegalDocumentsApi.resetDefaults(activeType);
          setDoc(updated);
          setDocTitle(updated.title || '');
          setDocIntro(updated.intro || '');
          message.success('Đã khôi phục nội dung mặc định.');
        } catch (err: any) {
          const msg = err?.response?.data?.message || err?.message || 'Khôi phục mặc định thất bại.';
          message.error(Array.isArray(msg) ? msg.join(', ') : msg);
        } finally {
          setResetting(false);
        }
      },
    });
  };

  if (!mounted) return null;

  return (
    <div className="h-screen overflow-hidden bg-[#F6F4FC] flex">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader searchPlaceholder="Quản lý điều khoản & chính sách..." />

        <main className="flex-1 overflow-y-auto">
          <div className="p-4 lg:p-6 max-w-5xl w-full mx-auto space-y-5">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-[#1E1B2E] flex items-center gap-2">
                <FileProtectOutlined className="text-[#6027D2]" />
                Quản lý Điều khoản & Chính sách
              </h1>
              <p className="text-xs text-[#6E6A8A] mt-0.5">
                Chỉnh sửa nội dung công khai hiển thị trên Web và Ứng dụng di động.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                icon={<EyeOutlined />}
                onClick={() =>
                  window.open(activeType === 'TERMS' ? '/auth/terms' : '/auth/privacy', '_blank')
                }
                className="!rounded-xl"
              >
                Xem trang công khai
              </Button>
              <Button
                icon={<UndoOutlined />}
                danger
                loading={resetting}
                onClick={handleResetDefaults}
                className="!rounded-xl"
              >
                Khôi phục mặc định
              </Button>
              <Button
                icon={<ReloadOutlined />}
                onClick={() => fetchDocument(activeType)}
                className="!rounded-xl"
              >
                Tải lại
              </Button>
            </div>
          </div>

          {/* Document switcher */}
          <div className="bg-white rounded-2xl border border-[#ECE7FA] p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <Segmented
              value={activeType}
              onChange={(val) => setActiveType(val as LegalDocumentType)}
              options={[
                { label: 'Điều khoản dịch vụ (TERMS)', value: 'TERMS' },
                { label: 'Chính sách bảo mật (PRIVACY)', value: 'PRIVACY' },
              ]}
              size="large"
              className="!bg-[#F6F4FC] !p-1"
            />
            {doc && (
              <span className="text-xs text-[#6E6A8A]">
                {formatLegalUpdatedAt(doc.updatedAt)} • {sortedSections.length} mục
              </span>
            )}
          </div>

          {loading ? (
            <div className="bg-white rounded-2xl border border-[#ECE7FA] py-16 flex flex-col items-center justify-center gap-2">
              <Spin size="large" />
              <p className="text-xs text-[#6E6A8A]">Đang tải nội dung văn bản...</p>
            </div>
          ) : (
            <>
              {/* Tiêu đề & Phần mở đầu */}
              <div className="bg-white rounded-2xl border border-[#ECE7FA] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-[#1E1B2E]">Tiêu đề & Đoạn mở đầu</h2>
                  <Button
                    type="primary"
                    icon={<SaveOutlined />}
                    loading={savingDoc}
                    onClick={handleSaveDocumentMeta}
                    className="!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8]"
                  >
                    Lưu phần đầu
                  </Button>
                </div>
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#4A4660] mb-1">
                      Tiêu đề văn bản
                    </label>
                    <Input
                      value={docTitle}
                      onChange={(e) => setDocTitle(e.target.value)}
                      maxLength={200}
                      placeholder="VD: Điều khoản dịch vụ"
                      className="!rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#4A4660] mb-1">
                      Đoạn mở đầu (để trống nếu muốn ẩn)
                    </label>
                    <Input.TextArea
                      value={docIntro}
                      onChange={(e) => setDocIntro(e.target.value)}
                      rows={3}
                      maxLength={5000}
                      placeholder="Đoạn giới thiệu đầu trang..."
                      className="!rounded-xl"
                    />
                  </div>
                </div>
              </div>

              {/* Danh sách các mục điều khoản */}
              <div className="bg-white rounded-2xl border border-[#ECE7FA] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-[#1E1B2E]">
                      Các mục nội dung ({sortedSections.length})
                    </h2>
                    <p className="text-xs text-[#6E6A8A]">
                      Dùng mũi tên lên/xuống để đổi thứ tự hiển thị. Mục tắt hiển thị sẽ ẩn khỏi người dùng.
                    </p>
                  </div>
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={openCreateSection}
                    className="!rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8]"
                  >
                    Thêm mục mới
                  </Button>
                </div>

                {sortedSections.length === 0 ? (
                  <Empty description="Chưa có mục nội dung nào" />
                ) : (
                  <div className="space-y-3">
                    {sortedSections.map((sec, idx) => (
                      <div
                        key={sec.id}
                        className={`rounded-2xl border p-4 transition-all ${
                          sec.isActive
                            ? 'border-[#ECE7FA] bg-white'
                            : 'border-dashed border-gray-300 bg-gray-50/70 opacity-75'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[#F6F4FC] text-[#6027D2] text-xs font-bold shrink-0">
                                {idx + 1}
                              </span>
                              {sec.iconKey && (
                                <span className="text-base leading-none">
                                  {renderLegalIcon(sec.iconKey)}
                                </span>
                              )}
                              <h3 className="text-sm font-bold text-[#1E1B2E] break-words">
                                {sec.title}
                              </h3>
                              {sec.highlightVariant === 'WARNING' && (
                                <Tag color="gold" className="!m-0 !text-[11px]">
                                  Cảnh báo
                                </Tag>
                              )}
                              {sec.highlightVariant === 'INFO' && (
                                <Tag color="purple" className="!m-0 !text-[11px]">
                                  Nổi bật
                                </Tag>
                              )}
                              {!sec.isActive && (
                                <Tag color="default" className="!m-0 !text-[11px]">
                                  Đang ẩn
                                </Tag>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <Tooltip title={sec.isActive ? 'Đang hiện công khai' : 'Đang ẩn'}>
                              <Switch
                                size="small"
                                checked={sec.isActive}
                                onChange={(checked) => handleToggleActive(sec, checked)}
                              />
                            </Tooltip>
                            <Tooltip title="Đưa lên">
                              <Button
                                size="small"
                                icon={<ArrowUpOutlined />}
                                disabled={idx === 0 || reordering}
                                onClick={() => handleMoveSection(idx, -1)}
                              />
                            </Tooltip>
                            <Tooltip title="Đưa xuống">
                              <Button
                                size="small"
                                icon={<ArrowDownOutlined />}
                                disabled={idx === sortedSections.length - 1 || reordering}
                                onClick={() => handleMoveSection(idx, 1)}
                              />
                            </Tooltip>
                            <Tooltip title="Chỉnh sửa">
                              <Button
                                size="small"
                                icon={<EditOutlined />}
                                onClick={() => openEditSection(sec)}
                              />
                            </Tooltip>
                            <Popconfirm
                              title="Xoá mục này?"
                              description="Mục sẽ bị xoá khỏi văn bản hiện tại."
                              okText="Xoá"
                              okButtonProps={{ danger: true }}
                              cancelText="Huỷ"
                              onConfirm={() => handleDeleteSection(sec)}
                            >
                              <Button size="small" danger icon={<DeleteOutlined />} />
                            </Popconfirm>
                          </div>
                        </div>

                        <div className="mt-3 text-xs text-[#4A4660] leading-relaxed">
                          {renderLegalContent(sec.content, sec.highlightVariant)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
          </div>
        </main>
      </div>

      {/* Modal thêm / sửa mục */}
      <Modal
        title={editingSection ? 'Chỉnh sửa mục điều khoản' : 'Thêm mục điều khoản mới'}
        open={sectionModalOpen}
        onCancel={() => {
          if (!sectionSubmitting) setSectionModalOpen(false);
        }}
        onOk={handleSubmitSection}
        confirmLoading={sectionSubmitting}
        okText={editingSection ? 'Lưu thay đổi' : 'Thêm mục'}
        cancelText="Huỷ"
        width={640}
        destroyOnHidden
      >
        <Form form={sectionForm} layout="vertical" className="mt-3">
          <Form.Item
            name="title"
            label="Tiêu đề mục"
            rules={[{ required: true, message: 'Vui lòng nhập tiêu đề mục' }]}
          >
            <Input maxLength={255} placeholder="VD: 13. Quy định bổ sung về đóng gói cây" />
          </Form.Item>

          <Form.Item
            name="content"
            label="Nội dung (xuống dòng 2 lần để tách đoạn, bắt đầu bằng '- ' để tạo gạch đầu dòng)"
            rules={[{ required: true, message: 'Vui lòng nhập nội dung' }]}
          >
            <Input.TextArea
              rows={7}
              maxLength={20000}
              placeholder="- Dòng gạch đầu dòng 1&#10;- Dòng gạch đầu dòng 2"
            />
          </Form.Item>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Form.Item name="iconKey" label="Biểu tượng (không bắt buộc)">
              <Select
                allowClear
                placeholder="Không dùng biểu tượng"
                options={LEGAL_ICON_OPTIONS.map((opt) => ({
                  value: opt.value,
                  label: (
                    <span className="inline-flex items-center gap-2">
                      {renderLegalIcon(opt.value)}
                      <span>{opt.label}</span>
                    </span>
                  ),
                }))}
              />
            </Form.Item>

            <Form.Item name="highlightVariant" label="Kiểu khung hiển thị">
              <Select options={LEGAL_HIGHLIGHT_OPTIONS} />
            </Form.Item>
          </div>

          <Form.Item name="isActive" label="Hiển thị công khai" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

