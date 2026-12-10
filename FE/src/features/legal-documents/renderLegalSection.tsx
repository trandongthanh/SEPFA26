'use client';

import React from 'react';
import {
  AuditOutlined,
  CameraOutlined,
  CreditCardOutlined,
  DatabaseOutlined,
  FileProtectOutlined,
  InfoCircleOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  ShareAltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import type { DocumentSection } from '@/features/auth/components/LegalDocumentLayout';
import type {
  LegalHighlightVariant,
  LegalIconKey,
  LegalSectionView,
} from '@/lib/legal-documents.api';

export const LEGAL_ICON_OPTIONS: Array<{ value: LegalIconKey; label: string }> = [
  { value: 'safety-certificate', label: 'Chứng nhận an toàn' },
  { value: 'camera', label: 'Hình ảnh / Camera' },
  { value: 'warning', label: 'Cảnh báo' },
  { value: 'credit-card', label: 'Thanh toán' },
  { value: 'audit', label: 'Kiểm duyệt / Pháp lý' },
  { value: 'safety', label: 'Bảo vệ' },
  { value: 'database', label: 'Dữ liệu' },
  { value: 'share', label: 'Chia sẻ' },
  { value: 'lock', label: 'Bảo mật / Khoá' },
  { value: 'file-protect', label: 'Văn bản bảo vệ' },
  { value: 'info', label: 'Thông tin' },
];

export const LEGAL_HIGHLIGHT_OPTIONS: Array<{ value: LegalHighlightVariant; label: string }> = [
  { value: 'NONE', label: 'Bình thường' },
  { value: 'INFO', label: 'Khung nổi bật (Tím)' },
  { value: 'WARNING', label: 'Khung cảnh báo (Vàng)' },
];

export function renderLegalIcon(iconKey?: LegalIconKey | null): React.ReactNode {
  switch (iconKey) {
    case 'safety-certificate':
      return <SafetyCertificateOutlined className="text-[#6027D2]" />;
    case 'camera':
      return <CameraOutlined className="text-emerald-600" />;
    case 'warning':
      return <WarningOutlined className="text-amber-500" />;
    case 'credit-card':
      return <CreditCardOutlined className="text-[#6027D2]" />;
    case 'audit':
      return <AuditOutlined className="text-[#6027D2]" />;
    case 'safety':
      return <SafetyOutlined className="text-[#6027D2]" />;
    case 'database':
      return <DatabaseOutlined className="text-[#6027D2]" />;
    case 'share':
      return <ShareAltOutlined className="text-[#6027D2]" />;
    case 'lock':
      return <LockOutlined className="text-[#6027D2]" />;
    case 'file-protect':
      return <FileProtectOutlined className="text-[#6027D2]" />;
    case 'info':
      return <InfoCircleOutlined className="text-[#6027D2]" />;
    default:
      return undefined;
  }
}

export function renderLegalContent(
  content: string,
  highlightVariant: LegalHighlightVariant = 'NONE',
): React.ReactNode {
  const blocks = content
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const renderedBlocks = (
    <div className="space-y-2.5">
      {blocks.map((block, idx) => {
        const lines = block
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const isBulletList = lines.length > 0 && lines.every((l) => /^[-•*]\s+/.test(l));

        if (isBulletList) {
          return (
            <ul key={idx} className="list-disc pl-5 space-y-1.5">
              {lines.map((line, lineIdx) => (
                <li key={lineIdx}>{line.replace(/^[-•*]\s+/, '')}</li>
              ))}
            </ul>
          );
        }

        // Hỗ trợ đoạn có dòng tiêu đề + các dòng gạch đầu dòng ngay bên dưới
        const bulletStart = lines.findIndex((l) => /^[-•*]\s+/.test(l));
        if (bulletStart > 0) {
          const lead = lines.slice(0, bulletStart);
          const bullets = lines.slice(bulletStart);
          return (
            <div key={idx} className="space-y-1.5">
              {lead.map((line, i) => (
                <p key={i} className="font-semibold text-[#1E1B2E]">
                  {line}
                </p>
              ))}
              <ul className="list-disc pl-5 space-y-1">
                {bullets.map((line, i) => (
                  <li key={i}>{line.replace(/^[-•*]\s+/, '')}</li>
                ))}
              </ul>
            </div>
          );
        }

        return (
          <p key={idx} className="whitespace-pre-line">
            {block}
          </p>
        );
      })}
    </div>
  );

  if (highlightVariant === 'WARNING') {
    return (
      <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200/80 text-amber-900">
        {renderedBlocks}
      </div>
    );
  }

  if (highlightVariant === 'INFO') {
    return (
      <div className="p-4 rounded-xl bg-[#F6F4FC] border border-[#ECE7FA] text-[#3B3654]">
        {renderedBlocks}
      </div>
    );
  }

  return renderedBlocks;
}

export function mapLegalSectionsToLayout(sections: LegalSectionView[]): DocumentSection[] {
  return [...sections]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((sec) => ({
      id: sec.id,
      title: sec.title,
      icon: renderLegalIcon(sec.iconKey),
      rawText: sec.content,
      content: renderLegalContent(sec.content, sec.highlightVariant),
    }));
}

export function formatLegalUpdatedAt(iso?: string | null): string {
  if (!iso) return 'Cập nhật gần đây';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Cập nhật gần đây';
  return `Cập nhật lần cuối: ${d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })}`;
}

