'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Avatar, Drawer } from 'antd';
import { MenuOutlined } from '@ant-design/icons';
import NotificationBell from '@/features/notifications/NotificationBell';
import { ProviderProfileResponse } from '@/lib/provider.api';
import { useAuthStore } from '@/lib/auth.store';
import ProviderSidebar from './ProviderSidebar';

interface ProviderHeaderProps {
  profile: ProviderProfileResponse | null;
  pendingCount?: number;
}

export default function ProviderHeader({ profile }: ProviderHeaderProps) {
  const user = useAuthStore((state) => state.user);
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);

  // Tự động đóng menu drawer khi người dùng chuyển trang trên điện thoại
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  return (
    <header className="h-16 bg-white border-b border-[#ECE7FA] px-4 lg:px-6 flex items-center justify-between lg:justify-end gap-3 flex-shrink-0 z-10">
      {/* Màn hình nhỏ (< lg): hiện nút mở sidebar dạng drawer + tên thương hiệu gọn */}
      <div className="flex items-center gap-2.5 lg:hidden min-w-0">
        <button
          type="button"
          aria-label="Mở menu điều hướng"
          onClick={() => setMenuOpen(true)}
          className="w-9 h-9 rounded-xl bg-[#F6F4FC] text-[#6027D2] flex items-center justify-center hover:bg-[#ECE7FA] transition-colors shrink-0"
        >
          <MenuOutlined className="text-lg" />
        </button>
        <Link href="/provider/dashboard" className="font-logo-script text-[21px] font-bold leading-none flex items-center truncate">
          <span className="text-[#1E1B2E]">LanCare</span>
          <span className="text-[#6027D2] ml-1">Hub</span>
        </Link>
      </div>

      {/* Right Header Controls */}
      <div className="flex items-center gap-3 sm:gap-4 shrink-0">
        <NotificationBell />

        {/* Profile User Avatar */}
        <div className="flex items-center gap-2 pl-2 border-l border-[#ECE7FA]">
          <Link
            href="/provider/profile"
            title="Hồ sơ nhà vườn"
            className="rounded-full transition-all hover:ring-2 hover:ring-[#DDD6FE]"
          >
            <Avatar size={36} className="!bg-[#6027D2] text-white font-semibold shrink-0 cursor-pointer">
              {profile?.displayName?.charAt(0) || user?.fullName?.charAt(0) || 'P'}
            </Avatar>
          </Link>
        </div>
      </div>

      <Drawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        placement="left"
        width={288}
        closable={false}
        styles={{ body: { padding: 0 } }}
      >
        <ProviderSidebar profile={profile} variant="drawer" />
      </Drawer>
    </header>
  );
}
