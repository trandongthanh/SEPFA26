'use client';

import { useEffect, type ReactNode } from 'react';
import { ConfigProvider, App as AntdApp, unstableSetRender } from 'antd';
import { createRoot, type Root } from 'react-dom/client';
import viVN from 'antd/locale/vi_VN';
import { Colors } from '@/lib/colors';
import { IncomingCallListener } from '@/features/video-call';
import ActiveCallProvider from '@/features/video-call/ActiveCallProvider';

// antd v5 + React 19: `react-dom` không còn render/createRoot nên mọi lời gọi tĩnh
// (message.error, Modal.confirm, notification...) không hiện gì — lỗi BE trả về bị "nuốt" im lặng
// (vd. vườn chưa được duyệt bấm tạo gói không thấy báo lỗi). Cấp hàm render của React 19 cho antd
// — đúng cách của gói @ant-design/v5-patch-for-react-19, không cần cài thêm gói.
if (typeof window !== 'undefined') {
  unstableSetRender((node, container) => {
    const host = container as Element & { _lancareRoot?: Root };
    host._lancareRoot ||= createRoot(host);
    const root = host._lancareRoot;
    root.render(node);
    return async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      root.unmount();
      delete host._lancareRoot;
    };
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    if (event.message?.includes("reading 'startTime'") || event.message?.includes('reportAllChanges')) {
      event.preventDefault();
    }
  });
}

const theme = {
  token: {
    colorPrimary: Colors.primary,
    colorPrimaryHover: '#4e1ba8',
    colorLink: Colors.primary,
    colorText: Colors.textPrimary,
    colorTextSecondary: Colors.textSecondary,
    colorTextPlaceholder: Colors.placeholder,
    colorBgBase: Colors.cardBg,
    borderRadius: 12,
    fontFamily: "'Inter', 'Segoe UI', sans-serif",
    fontSize: 14,
  },
  components: {
    Button: {
      borderRadius: 50,
      controlHeight: 42,
      colorPrimary: Colors.primary,
      colorPrimaryHover: '#4e1ba8',
      primaryShadow: '0 4px 14px rgba(96, 39, 210, 0.25)',
    },
    Input: {
      borderRadius: 12,
      colorBgContainer: Colors.inputBg,
      colorBorder: Colors.inputBorder,
      colorTextPlaceholder: Colors.placeholder,
      colorText: Colors.textPrimary,
      activeBorderColor: Colors.primary,
      hoverBorderColor: Colors.primary,
    },
    Checkbox: {
      colorPrimary: Colors.primary,
    },
  },
};

export default function AntdProvider({ children }: { children: ReactNode }) {
  return (
    <ConfigProvider locale={viVN} theme={theme}>
      <AntdApp>
        {/* Một cuộc gọi video cho cả web: rời màn gọi = thu nhỏ, cuộc gọi vẫn chạy (khung nhỏ góc phải dưới). */}
        <ActiveCallProvider>
          {children}
          <IncomingCallListener />
        </ActiveCallProvider>
      </AntdApp>
    </ConfigProvider>
  );
}
