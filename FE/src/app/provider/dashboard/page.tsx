'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AppstoreOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  ContainerOutlined,
  EnvironmentOutlined,
  FileTextOutlined,
  RightOutlined,
  SyncOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Avatar, Button, Spin, Tag, message } from 'antd';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import {
  CareReportItem,
  OrderItem,
  ProviderProfileResponse,
  ServicePackageItem,
  providerApi,
} from '@/lib/provider.api';
import ProviderHeader from '../components/ProviderHeader';
import ProviderSidebar from '../components/ProviderSidebar';
import { getApiErrorCode } from '@/lib/api';

export default function ProviderDashboardPage() {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  // Auth State
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const user = useAuthStore((state) => state.user);

  // Real BE DB States
  const [profile, setProfile] = useState<ProviderProfileResponse | null>(null);
  const [pendingOrders, setPendingOrders] = useState<OrderItem[]>([]);
  const [inCareOrders, setInCareOrders] = useState<OrderItem[]>([]);
  const [myPackages, setMyPackages] = useState<ServicePackageItem[]>([]);
  const [careReports, setCareReports] = useState<CareReportItem[]>([]);
  const [careReportTotal, setCareReportTotal] = useState(0);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Guard: Redirect to Login if unauthenticated
  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated) {
      router.replace('/auth/login');
    }
  }, [mounted, isAuthenticated, router]);

  // Load Real Data from BE Database APIs
  const fetchData = async () => {
    setLoading(true);
    try {
      const profData = await providerApi.getProfile();
      setProfile(profData);
    } catch {
      setProfile(null);
    }

    try {
      const ordersRes = await providerApi.listOrders('PENDING_PROVIDER');
      if (ordersRes && Array.isArray(ordersRes.items)) {
        setPendingOrders(ordersRes.items);
      } else {
        setPendingOrders([]);
      }
    } catch {
      setPendingOrders([]);
    }

    try {
      const inCareRes = await providerApi.listOrders('IN_CARE');
      if (inCareRes && Array.isArray(inCareRes.items)) {
        setInCareOrders(inCareRes.items);
      } else {
        setInCareOrders([]);
      }
    } catch {
      setInCareOrders([]);
    }

    try {
      const packagesRes = await providerApi.listMyPackages();
      if (Array.isArray(packagesRes)) {
        setMyPackages(packagesRes);
      } else {
        setMyPackages([]);
      }
    } catch {
      setMyPackages([]);
    }

    try {
      // Chỉ cần vài báo cáo mới nhất để hiện; tổng số lấy từ total của BE.
      const reportsRes = await providerApi.listCareReports({ limit: 3 });
      setCareReports(reportsRes.data);
      setCareReportTotal(reportsRes.total);
    } catch {
      setCareReports([]);
      setCareReportTotal(0);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (mounted && isAuthenticated) {
      fetchData();
    }
  }, [mounted, isAuthenticated]);

  // Handler: Accept / Reject Booking Request
  const handleRespondOrder = async (orderId: string, action: 'ACCEPT' | 'REJECT') => {
    setActionLoading(orderId);
    try {
      await providerApi.respondNegotiation(orderId, action);
      message.success(
        action === 'ACCEPT'
          ? 'Đã chấp nhận yêu cầu đặt lịch đơn hàng!'
          : 'Đã từ chối yêu cầu đặt lịch.'
      );
      fetchData();
    } catch (err: any) {
      const rawMsg =
        err?.response?.data?.message || err?.message || 'Có lỗi xảy ra khi xử lý đơn hàng.';
      const msgText = Array.isArray(rawMsg) ? rawMsg.join(', ') : String(rawMsg);
      // Mã lỗi khác (vd PROVIDER_IDENTITY_INCOMPLETE) đã được lib/api.ts dịch sẵn sang tiếng Việt.
      if (getApiErrorCode(err) === 'INVALID_STATE_TRANSITION') {
        message.warning('Trạng thái đơn hàng vừa thay đổi. Đang làm mới dữ liệu...');
        fetchData();
      } else {
        message.error(msgText);
      }
    } finally {
      setActionLoading(null);
    }
  };

  if (!mounted || !isAuthenticated) return null;

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-[#F6F4FC] font-sans">
      <ProviderSidebar profile={profile} />

      <div className="flex-1 h-full flex flex-col min-w-0 overflow-hidden">
        <ProviderHeader profile={profile} pendingCount={pendingOrders.length} />

        {/* DASHBOARD BODY */}
        <main className="flex-1 p-3.5 sm:p-6 overflow-y-auto overflow-x-hidden">
          {/* WELCOME BANNER */}
          <div className="w-full rounded-2xl p-4 sm:p-6 mb-5 sm:mb-6 bg-gradient-to-br from-[#F9F6FF] via-white to-[#F3ECFF] border border-[#ECE7FA] shadow-xs relative overflow-hidden flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-h-[140px]">
            {/* Ảnh nền hoa lan chỉ phủ đẹp ở góc phải trên màn rộng, mờ dịu không che chữ trên điện thoại */}
            <div
              className="absolute inset-0 bg-cover bg-right bg-no-repeat opacity-20 sm:opacity-100 pointer-events-none"
              style={{ backgroundImage: "url('/WelcomeBanner.png')" }}
            />
            <div className="absolute inset-0 bg-gradient-to-r from-white/95 via-white/80 to-white/40 sm:from-white/90 sm:via-white/60 sm:to-transparent pointer-events-none" />

            <div className="relative z-10 min-w-0">
              <h2 className="text-xl sm:text-2xl font-bold text-[#1E1B2E] leading-snug break-words">
                Xin chào, {profile?.displayName || user?.fullName || 'Provider'}
              </h2>
              <p className="text-xs sm:text-sm text-[#4B4764] mt-1 font-medium leading-relaxed">
                Chúc bạn có một ngày quản lý nhà vườn và chăm sóc lan thật hiệu quả!
              </p>
              <div
                onClick={() => router.push('/provider/profile')}
                className="inline-flex items-center gap-2 px-3 sm:px-3.5 py-1.5 rounded-full bg-white/95 border border-[#ECE7FA] text-xs font-semibold text-[#6027D2] shadow-xs mt-3 backdrop-blur-xs cursor-pointer hover:bg-white hover:border-[#6027D2] transition-colors max-w-full"
                title="Bấm để xem hoặc cập nhật hồ sơ nhà vườn"
              >
                <CheckCircleOutlined className="text-sm text-[#6027D2] shrink-0" />
                <span className="truncate">
                  Trạng thái hồ sơ:{' '}
                  {profile?.verificationStatus === 'APPROVED'
                    ? 'Đã duyệt'
                    : profile?.verificationStatus === 'REJECTED'
                    ? 'Bị từ chối (Bấm để sửa)'
                    : profile?.verificationStatus === 'PENDING'
                    ? 'Đang chờ Admin duyệt'
                    : 'Chưa hoàn thiện hồ sơ (Bấm nộp ngay)'}
                </span>
                <RightOutlined className="text-[10px] ml-0.5 text-[#6027D2] shrink-0" />
              </div>
            </div>

            <div className="relative z-10 self-start sm:self-auto shrink-0 flex items-center gap-2 px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-xl bg-white/95 border border-[#ECE7FA] text-xs font-semibold text-[#6027D2] shadow-xs backdrop-blur-xs whitespace-nowrap">
              <CalendarOutlined className="text-base text-[#6027D2]" />
              <span>Hôm nay, {dayjs().format('DD/MM/YYYY')}</span>
            </div>
          </div>

          {loading ? (
            <div className="py-20 text-center">
              <Spin size="large" />
              <p className="mt-3 text-sm text-[#6E6A8A]">Đang tải dữ liệu Bảng điều khiển...</p>
            </div>
          ) : (
            <div className="space-y-5 sm:space-y-6">
              {/* 4 STATISTIC CARDS */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                <div
                  onClick={() => router.push('/provider/packages')}
                  className="bg-white rounded-2xl p-4 sm:p-5 border border-[#ECE7FA] hover:border-[#6027D2] shadow-[0_4px_16px_rgba(96,39,210,0.04)] cursor-pointer transition-all min-w-0"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="w-9 h-9 rounded-full bg-[#F3E8FF] text-[#6027D2] flex items-center justify-center text-base">
                      <EnvironmentOutlined />
                    </div>
                  </div>
                  <p className="text-xs text-[#6E6A8A] font-medium">Gói dịch vụ của tôi</p>
                  <h3 className="text-2xl font-bold text-[#1E1B2E] mt-1 leading-none">
                    {myPackages.length}
                  </h3>
                  <p className="text-xs text-[#8B86A4] mt-1 font-normal">gói đang hoạt động</p>
                </div>

                <div
                  onClick={() => router.push('/provider/orders?tab=IN_CARE')}
                  className="bg-white rounded-2xl p-4 sm:p-5 border border-[#ECE7FA] hover:border-[#6027D2] shadow-[0_4px_16px_rgba(96,39,210,0.04)] cursor-pointer transition-all min-w-0"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="w-9 h-9 rounded-full bg-[#F3E8FF] text-[#6027D2] flex items-center justify-center text-base">
                      <SyncOutlined />
                    </div>
                  </div>
                  <p className="text-xs text-[#6E6A8A] font-medium">Đang chăm sóc</p>
                  <h3 className="text-2xl font-bold text-[#1E1B2E] mt-1 leading-none">
                    {inCareOrders.length}
                  </h3>
                  <p className="text-xs text-[#8B86A4] mt-1 font-normal">đơn dịch vụ</p>
                </div>

                <div
                  onClick={() => router.push('/provider/orders?tab=PENDING_PROVIDER')}
                  className="bg-white rounded-2xl p-4 sm:p-5 border border-[#ECE7FA] hover:border-[#6027D2] shadow-[0_4px_16px_rgba(96,39,210,0.04)] cursor-pointer transition-all min-w-0"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="w-9 h-9 rounded-full bg-[#FEF3C7] text-[#D97706] flex items-center justify-center text-base">
                      <ClockCircleOutlined />
                    </div>
                  </div>
                  <p className="text-xs text-[#6E6A8A] font-medium">Chờ duyệt</p>
                  <h3 className="text-2xl font-bold text-[#1E1B2E] mt-1 leading-none">
                    {pendingOrders.length}
                  </h3>
                  <p className="text-xs text-[#8B86A4] mt-1 font-normal">yêu cầu đặt lịch</p>
                </div>

                <div
                  onClick={() => router.push('/provider/reports')}
                  className="bg-white rounded-2xl p-4 sm:p-5 border border-[#ECE7FA] hover:border-[#6027D2] shadow-[0_4px_16px_rgba(96,39,210,0.04)] cursor-pointer transition-all min-w-0"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="w-9 h-9 rounded-full bg-[#E0F2FE] text-[#0284C7] flex items-center justify-center text-base">
                      <FileTextOutlined />
                    </div>
                  </div>
                  <p className="text-xs text-[#6E6A8A] font-medium">Báo cáo đã nộp</p>
                  <h3 className="text-2xl font-bold text-[#1E1B2E] mt-1 leading-none">
                    {careReportTotal}
                  </h3>
                  <p className="text-xs text-[#8B86A4] mt-1 font-normal">báo cáo nhật ký</p>
                </div>
              </div>

              {/* MAIN SECTIONS GRID */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
                {/* Section 1: Yêu cầu đặt lịch chờ duyệt */}
                <div className="bg-white rounded-2xl p-4 sm:p-6 border border-[#ECE7FA] shadow-[0_4px_16px_rgba(96,39,210,0.04)] flex flex-col justify-between min-w-0">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-4 sm:mb-5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-[#F3E8FF] text-[#6027D2] flex items-center justify-center text-sm shrink-0">
                          <CalendarOutlined />
                        </div>
                        <h3 className="font-bold text-[#1E1B2E] text-sm sm:text-base leading-snug">
                          Yêu cầu đặt lịch gần đây
                        </h3>
                      </div>
                      <button
                        onClick={() => router.push('/provider/orders?tab=PENDING_PROVIDER')}
                        className="text-xs font-semibold text-[#6E6A8A] hover:text-[#6027D2] flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap"
                      >
                        Xem tất cả <RightOutlined className="text-[10px]" />
                      </button>
                    </div>

                    {pendingOrders.length === 0 ? (
                      <div className="py-12 text-center flex flex-col items-center justify-center">
                        <div className="w-16 h-16 rounded-full bg-[#F3E8FF] text-[#6027D2] flex items-center justify-center text-3xl mb-3">
                          <CalendarOutlined />
                        </div>
                        <h4 className="font-bold text-[#1E1B2E] text-sm">Chưa có yêu cầu đặt lịch mới</h4>
                        <p className="text-xs text-[#6E6A8A] mt-1">
                          Khi có khách hàng đăng ký gửi chăm sóc, thông tin sẽ xuất hiện ở đây.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {pendingOrders.map((req) => (
                          <div
                            key={req.id}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl border border-[#ECE7FA] hover:border-[#6027D2] transition-colors"
                          >
                            <div className="flex items-center gap-3">
                              <Avatar size={40} icon={<UserOutlined />} className="!bg-[#6027D2]" />
                              <div>
                                <h4 className="font-bold text-[#1E1B2E] text-sm">
                                  {req.customer?.account?.fullName || 'Khách hàng đặt đơn'}
                                </h4>
                                <p className="text-xs text-[#6E6A8A] mt-0.5">
                                  Mã đơn: <strong className="text-[#1E1B2E]">{req.orderCode}</strong>
                                </p>
                                <p className="text-xs text-[#6027D2] font-medium mt-0.5">
                                  Gói: {req.servicePackage?.name || 'Gói dịch vụ chăm sóc'}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 justify-end">
                              <Button
                                onClick={() => handleRespondOrder(req.id, 'REJECT')}
                                loading={actionLoading === req.id}
                                className="!h-9 !px-4 !rounded-xl !bg-[#F6F4FC] !border-none !text-[#4B4764] hover:!bg-[#ECE7FA] !font-medium text-xs"
                              >
                                Từ chối
                              </Button>
                              <Button
                                type="primary"
                                onClick={() => handleRespondOrder(req.id, 'ACCEPT')}
                                loading={actionLoading === req.id}
                                className="!h-9 !px-5 !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold text-xs shadow-sm"
                              >
                                Chấp nhận
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Section 2: Đơn đang trong quá trình chăm sóc */}
                <div className="bg-white rounded-2xl p-4 sm:p-6 border border-[#ECE7FA] shadow-[0_4px_16px_rgba(96,39,210,0.04)] flex flex-col justify-between min-w-0">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-4 sm:mb-5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-[#F3E8FF] text-[#6027D2] flex items-center justify-center text-sm shrink-0">
                          <CheckCircleOutlined />
                        </div>
                        <h3 className="font-bold text-[#1E1B2E] text-sm sm:text-base leading-snug">
                          Đơn đang trong quá trình chăm sóc
                        </h3>
                      </div>
                      <button
                        onClick={() => router.push('/provider/orders?tab=IN_CARE')}
                        className="text-xs font-semibold text-[#6E6A8A] hover:text-[#6027D2] flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap"
                      >
                        Xem tất cả <RightOutlined className="text-[10px]" />
                      </button>
                    </div>

                    {inCareOrders.length === 0 ? (
                      <div className="py-12 text-center flex flex-col items-center justify-center">
                        <div className="w-16 h-16 rounded-2xl bg-[#F6F4FC] border border-[#ECE7FA] text-[#8B86A4] flex items-center justify-center text-3xl mb-3">
                          <ContainerOutlined />
                        </div>
                        <p className="text-xs text-[#6E6A8A]">
                          Chưa có đơn hàng nào đang trong quá trình chăm sóc
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3 sm:space-y-4">
                        {inCareOrders.map((order) => (
                          <div
                            key={order.id}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 sm:p-4 rounded-xl border border-[#ECE7FA] hover:border-[#6027D2] transition-colors"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-sm text-[#1E1B2E] break-all">
                                  {order.orderCode}
                                </span>
                                <Tag color="purple" className="!m-0">Đang chăm sóc</Tag>
                              </div>
                              <p className="text-xs text-[#6E6A8A] mt-1 truncate">
                                Khách hàng: {order.customer?.account?.fullName || 'Khách hàng'}
                              </p>
                            </div>
                            <Button
                              type="default"
                              size="small"
                              onClick={() => router.push(`/provider/reports?orderId=${order.id}`)}
                              className="!rounded-lg !text-xs !border-[#6027D2] !text-[#6027D2] self-start sm:self-auto shrink-0"
                            >
                              Nộp báo cáo
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Section 3: Gói dịch vụ của nhà vườn */}
                <div className="bg-white rounded-2xl p-4 sm:p-6 border border-[#ECE7FA] shadow-[0_4px_16px_rgba(96,39,210,0.04)] flex flex-col justify-between min-w-0">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-4 sm:mb-5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-[#F6F4FC] text-[#6E6A8A] flex items-center justify-center text-sm shrink-0">
                          <AppstoreOutlined />
                        </div>
                        <h3 className="font-bold text-[#1E1B2E] text-sm sm:text-base leading-snug">
                          Gói dịch vụ của nhà vườn
                        </h3>
                      </div>
                      <button
                        onClick={() => router.push('/provider/packages')}
                        className="text-xs font-semibold text-[#6E6A8A] hover:text-[#6027D2] flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap"
                      >
                        Quản lý <RightOutlined className="text-[10px]" />
                      </button>
                    </div>

                    {myPackages.length === 0 ? (
                      <div className="py-12 text-center flex flex-col items-center justify-center">
                        <div className="w-16 h-16 rounded-2xl bg-[#F6F4FC] border border-[#ECE7FA] text-[#8B86A4] flex items-center justify-center text-3xl mb-3">
                          <AppstoreOutlined />
                        </div>
                        <p className="text-xs text-[#6E6A8A]">
                          Bạn chưa đăng ký gói dịch vụ nào
                        </p>
                        <Button
                          type="primary"
                          size="small"
                          onClick={() => router.push('/provider/packages?create=true')}
                          className="mt-3 !rounded-lg !bg-[#6027D2] !text-xs"
                        >
                          Tạo gói ngay
                        </Button>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {myPackages.slice(0, 3).map((pkg) => (
                          <div
                            key={pkg.id}
                            className="p-3.5 rounded-xl border border-[#ECE7FA] flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1">
                              <h4 className="font-bold text-sm text-[#1E1B2E] truncate">{pkg.name}</h4>
                              {pkg.description && (
                                <p className="text-xs text-[#6E6A8A] line-clamp-1 mt-0.5">
                                  {pkg.description}
                                </p>
                              )}
                            </div>
                            <span className="text-xs font-bold text-[#6027D2] shrink-0 whitespace-nowrap">
                              {Number(pkg.basePrice || pkg.pricePerMonth || 0).toLocaleString('vi-VN')}đ
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Section 4: Báo cáo chăm sóc gần đây */}
                <div className="bg-white rounded-2xl p-4 sm:p-6 border border-[#ECE7FA] shadow-[0_4px_16px_rgba(96,39,210,0.04)] flex flex-col justify-between min-w-0">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-4 sm:mb-5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-[#F6F4FC] text-[#6E6A8A] flex items-center justify-center text-sm shrink-0">
                          <FileTextOutlined />
                        </div>
                        <h3 className="font-bold text-[#1E1B2E] text-sm sm:text-base leading-snug">
                          Báo cáo chăm sóc gần đây
                        </h3>
                      </div>
                      <button
                        onClick={() => router.push('/provider/reports')}
                        className="text-xs font-semibold text-[#6E6A8A] hover:text-[#6027D2] flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap"
                      >
                        Xem tất cả <RightOutlined className="text-[10px]" />
                      </button>
                    </div>

                    {careReports.length === 0 ? (
                      <div className="py-12 text-center flex flex-col items-center justify-center">
                        <div className="w-16 h-16 rounded-2xl bg-[#F6F4FC] border border-[#ECE7FA] text-[#8B86A4] flex items-center justify-center text-3xl mb-3">
                          <FileTextOutlined />
                        </div>
                        <p className="text-xs text-[#6E6A8A]">
                          Chưa có nhật ký báo cáo chăm sóc nào
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {careReports.slice(0, 3).map((rpt, idx) => (
                          <div
                            key={rpt.id || idx}
                            className="p-3.5 rounded-xl border border-[#ECE7FA] flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-[#1E1B2E] break-words">
                                {`Kỳ ${rpt.periodIndex ?? idx + 1} · ${rpt.plants?.length ?? 0} chậu cây (${rpt.airTemperature}°C, ${rpt.airHumidity}%)`}
                              </p>
                              {(rpt.submittedAt || rpt.periodStart) && (
                                <p className="text-[11px] text-[#6E6A8A] mt-0.5">
                                  Ngày nộp: {new Date(rpt.submittedAt || rpt.periodStart).toLocaleDateString('vi-VN')}
                                  {rpt.isLate ? ' (Trễ hạn)' : ''}
                                </p>
                              )}
                            </div>
                            <CheckCircleOutlined className="text-[#6027D2] text-base shrink-0" />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
