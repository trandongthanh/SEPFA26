'use client';

import { Suspense, useEffect, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeftOutlined, BankOutlined, FileSearchOutlined, HistoryOutlined, ShopOutlined, UserOutlined } from '@ant-design/icons';
import { App, Button, Spin, Tag } from 'antd';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import { adminApi } from '@/lib/admin.api';
import type { AdminAccountInfo, AdminCustomerItem, AdminProviderItem, AdminServicePackage } from '@/lib/admin.api';
import AdminSidebar from '../../components/AdminSidebar';
import AdminHeader from '../../components/AdminHeader';
import ProviderAccountActions from '../../components/ProviderAccountActions';
import { CUSTOMER_STATUS } from '../../verify/customers/customer-status';

// Trang chi tiết của mục "Người dùng" — chỉ xem + quản lý tài khoản. Duyệt hồ sơ vẫn ở trang /admin/verify/*.
// `?role=provider|customer` cho biết id là hồ sơ nhà vườn hay hồ sơ khách (hai bảng khác nhau).

const ACCOUNT_STATUS: Record<AdminAccountInfo['status'], { color: string; label: string }> = {
  ACTIVE: { color: 'success', label: 'Tài khoản hoạt động' },
  PENDING: { color: 'warning', label: 'Tài khoản chờ kích hoạt' },
  SUSPENDED: { color: 'error', label: 'Tài khoản bị khóa' },
};

const PROVIDER_VERIFY: Record<AdminProviderItem['verificationStatus'], { color: string; label: string }> = {
  PENDING: { color: 'warning', label: 'Hồ sơ chờ duyệt' },
  APPROVED: { color: 'success', label: 'Hồ sơ đã duyệt' },
  REJECTED: { color: 'error', label: 'Hồ sơ bị từ chối' },
};

const PROVIDER_TYPE_LABEL: Record<AdminProviderItem['providerType'], string> = {
  NURSERY: 'Nhà vườn kiểng / Vườn lan',
  EXPERT: 'Chuyên gia',
};

function packageStatus(pkg: AdminServicePackage): { color: string; label: string } {
  if (pkg.approvalStatus === 'REJECTED') return { color: 'error', label: 'Bị từ chối' };
  if (pkg.approvalStatus === 'PENDING') return { color: 'warning', label: 'Chờ duyệt' };
  return pkg.isActive ? { color: 'success', label: 'Đang mở bán' } : { color: 'default', label: 'Tạm ngưng' };
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words.length > 1 ? words[words.length - 2][0] : '';
  return (first + words[words.length - 1][0]).toUpperCase();
}

// useSearchParams cần Suspense (giống các trang khác trong dự án).
export default function AdminUserDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center bg-[#F6F4FC]">
          <Spin size="large" />
        </div>
      }
    >
      <AdminUserDetail />
    </Suspense>
  );
}

function AdminUserDetail() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const id = params.id as string;
  const isProvider = searchParams.get('role') === 'provider';

  const [mounted, setMounted] = useState(false);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const user = useAuthStore((state) => state.user);
  const { message } = App.useApp();

  const [provider, setProvider] = useState<AdminProviderItem | null>(null);
  const [packages, setPackages] = useState<AdminServicePackage[]>([]);
  const [customer, setCustomer] = useState<AdminCustomerItem | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => { setMounted(true); }, []);

  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated || user?.role !== 'ADMIN') router.replace('/auth/login');
  }, [mounted, isAuthenticated, user, router]);

  useEffect(() => {
    if (!mounted || !isAuthenticated || !id) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        if (isProvider) {
          const data = await adminApi.getProviderDetail(id);
          if (cancelled) return;
          setProvider(data.provider);
          setPackages(data.packages);
        } else {
          const data = await adminApi.getCustomerDetail(id);
          if (!cancelled) setCustomer(data);
        }
      } catch {
        if (!cancelled) message.error('Không thể tải thông tin người dùng.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [mounted, isAuthenticated, id, isProvider, message]);

  // Quay lại đúng danh sách Người dùng đang lọc (ô tìm, tab, trạng thái nằm trên URL của trang danh sách).
  const goBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) router.back();
    else router.push('/admin/users');
  };

  if (!mounted) return null;

  const account = isProvider ? provider?.account : customer?.account;
  const name = isProvider
    ? provider?.account?.fullName || provider?.displayName || ''
    : customer?.fullName || customer?.account?.fullName || '';
  const email = isProvider ? provider?.account?.email : customer?.email || customer?.account?.email;
  const phone = isProvider ? provider?.phone || provider?.account?.phone : customer?.phone || customer?.account?.phone;
  const createdAt = isProvider ? provider?.createdAt : customer?.createdAt;
  const reviewPath = isProvider ? `/admin/verify/providers/${id}` : `/admin/verify/customers/${id}`;
  const found = isProvider ? provider !== null : customer !== null;
  const bank = isProvider ? provider : customer;
  const hasBank = Boolean(bank?.bankName && bank?.bankAccount && bank?.bankHolder);

  return (
    <div className="flex h-screen bg-[#F6F4FC]">
      <AdminSidebar />
      <div className="flex-1 flex flex-col overflow-hidden">
        <AdminHeader />
        <main className="flex-1 overflow-y-auto p-4 md:p-6">
          <div className="max-w-[1200px] mx-auto">
            <button
              onClick={goBack}
              className="flex items-center gap-2 text-sm text-[#6E6A8A] hover:text-[#6027D2] transition-colors mb-4"
            >
              <ArrowLeftOutlined />
              <span>
                Người dùng{name ? <> / <b className="text-[#1E1B2E] font-semibold">{name}</b></> : null}
              </span>
            </button>

            {loading ? (
              <div className="flex items-center justify-center py-20">
                <Spin size="large" />
              </div>
            ) : !found ? (
              <div className="text-center py-20 text-[#6E6A8A]">Không tìm thấy người dùng này.</div>
            ) : (
              <>
                {/* Đầu trang: tên, 3 nhãn (vai trò · tài khoản · hồ sơ/eKYC), liên hệ */}
                <div className="bg-white rounded-2xl border border-[#ECE7FA] p-6 mb-6 flex flex-wrap items-center gap-5">
                  <div
                    className={`w-14 h-14 rounded-2xl flex items-center justify-center text-white text-xl font-bold shrink-0 ${
                      isProvider ? 'bg-[#6027D2]' : 'bg-[#1D5FA8]'
                    }`}
                  >
                    {initials(name)}
                  </div>
                  <div className="flex-1 min-w-[220px]">
                    <h2 className="text-xl font-bold text-[#1E1B2E] m-0">{name || 'Chưa có tên'}</h2>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      <Tag color={isProvider ? 'purple' : 'blue'} className="!m-0">
                        {isProvider ? 'Nhà vườn' : 'Khách hàng'}
                      </Tag>
                      {account && (
                        <Tag color={ACCOUNT_STATUS[account.status]?.color} className="!m-0">
                          {ACCOUNT_STATUS[account.status]?.label}
                        </Tag>
                      )}
                      {isProvider && provider && (
                        <Tag color={PROVIDER_VERIFY[provider.verificationStatus].color} className="!m-0">
                          {PROVIDER_VERIFY[provider.verificationStatus].label}
                        </Tag>
                      )}
                      {!isProvider && customer && (
                        <Tag color={CUSTOMER_STATUS[customer.verificationStatus].color} className="!m-0">
                          eKYC: {CUSTOMER_STATUS[customer.verificationStatus].label}
                        </Tag>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-sm text-[#6E6A8A]">
                      {email && <span className="break-all">{email}</span>}
                      {phone && <span>{phone}</span>}
                      {createdAt && <span>Tham gia {dayjs(createdAt).format('DD/MM/YYYY')}</span>}
                    </div>
                  </div>
                  <Button
                    icon={<FileSearchOutlined />}
                    onClick={() => router.push(reviewPath)}
                    className="!rounded-xl !border-[#ECE7FA] !font-semibold"
                  >
                    Mở hồ sơ duyệt
                  </Button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-6 items-start">
                  <div className="space-y-6 min-w-0">
                    {isProvider && provider ? (
                      <Section icon={<ShopOutlined />} title="Hồ sơ nhà vườn">
                        <Rows
                          rows={[
                            ['Tên vườn', provider.displayName],
                            ['Loại', PROVIDER_TYPE_LABEL[provider.providerType]],
                            ['Địa chỉ', provider.address],
                            ['Ngày sinh người đại diện', provider.dateOfBirth],
                            ['Quê quán', provider.placeOfOrigin],
                            ['Kinh nghiệm', provider.experience],
                            ['Chuyên môn', provider.specialties],
                            ['Khu vực phục vụ', provider.serviceAreas],
                            ['Số giấy phép KD', provider.licenseInfo],
                            ['Ghi chú duyệt lần trước', provider.verificationNote],
                          ]}
                        />
                      </Section>
                    ) : customer ? (
                      <Section icon={<UserOutlined />} title="Hồ sơ khách hàng">
                        <Rows
                          rows={[
                            ['Họ tên', name],
                            ['Ngày sinh', customer.dateOfBirth],
                            ['Quê quán', customer.placeOfOrigin],
                            ['Địa chỉ thường trú', customer.address],
                            ['Địa chỉ lấy cây mặc định', customer.defaultPickupAddress],
                            ['Ghi chú eKYC', customer.verificationNote],
                          ]}
                        />
                      </Section>
                    ) : null}

                    <Section icon={<BankOutlined />} title={isProvider ? 'Tài khoản nhận tiền' : 'Tài khoản nhận hoàn tiền'}>
                      {hasBank && bank ? (
                        <Rows
                          rows={[
                            ['Ngân hàng', bank.bankName],
                            ['Số tài khoản', bank.bankAccount],
                            ['Chủ tài khoản', bank.bankHolder],
                          ]}
                        />
                      ) : (
                        <p className="text-sm italic text-[#A098C2] m-0">Chưa khai tài khoản ngân hàng.</p>
                      )}
                    </Section>
                  </div>

                  <div className="space-y-6 min-w-0">
                    <Section icon={<HistoryOutlined />} title="Chỉ số">
                      {isProvider && provider ? (
                        // Chỉ các số BE thật sự cộng: ratingAvg chưa có chức năng nào ghi nên không hiện.
                        <div className="grid grid-cols-2 gap-2.5">
                          <Stat value={provider.cancelledOrderCount ?? 0} label="Đơn đã nhận rồi huỷ" />
                          <Stat value={provider.lateReturnCount ?? 0} label="Lần trả cây trễ" warn={(provider.lateReturnCount ?? 0) > 0} />
                          <Stat value={provider.missedReportCount ?? 0} label="Kỳ báo cáo bỏ lỡ" warn={(provider.missedReportCount ?? 0) > 0} />
                          <Stat value={provider.faultVerdictCount ?? 0} label="Tranh chấp bị phán lỗi" warn={(provider.faultVerdictCount ?? 0) > 0} />
                        </div>
                      ) : customer ? (
                        <Stat value={customer.lostDisputeCount} label="Tranh chấp bị xử thua" />
                      ) : null}
                    </Section>

                    {isProvider && (
                      <Section icon={<ShopOutlined />} title={`Gói dịch vụ (${packages.length})`}>
                        {packages.length === 0 ? (
                          <p className="text-sm italic text-[#A098C2] m-0">Nhà vườn chưa tạo gói nào.</p>
                        ) : (
                          <div className="divide-y divide-[#ECE7FA]">
                            {packages.map((pkg) => {
                              const st = packageStatus(pkg);
                              return (
                                <div key={pkg.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                                  <div className="min-w-0">
                                    <p className="text-sm font-semibold text-[#1E1B2E] m-0 truncate">{pkg.name}</p>
                                    <p className="text-xs text-[#6E6A8A] m-0">
                                      {Number(pkg.basePrice).toLocaleString('vi-VN')}đ mỗi chậu · {pkg.durationDays} ngày · tối đa{' '}
                                      {pkg.maxPlants} chậu
                                    </p>
                                  </div>
                                  <Tag color={st.color} className="!m-0 shrink-0">{st.label}</Tag>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </Section>
                    )}

                    {isProvider && provider && (
                      <ProviderAccountActions
                        providerId={provider.id}
                        displayName={provider.displayName}
                        email={provider.account?.email}
                      />
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-2xl border border-[#ECE7FA] p-6">
      <h3 className="text-base font-semibold text-[#1E1B2E] mb-4 flex items-center gap-2">
        <span className="text-[#6027D2]">{icon}</span> {title}
      </h3>
      {children}
    </div>
  );
}

function Rows({ rows }: { rows: [string, string | null | undefined][] }) {
  return (
    <dl className="grid grid-cols-1 sm:grid-cols-[170px_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm m-0">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-[#6E6A8A]">{label}</dt>
          <dd className="m-0 font-medium text-[#1E1B2E] break-words">
            {value?.trim() ? value : <span className="italic font-normal text-[#A098C2]">Chưa cung cấp</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Stat({ value, label, warn = false }: { value: React.ReactNode; label: string; warn?: boolean }) {
  return (
    <div className="bg-[#F6F4FC] rounded-xl px-3 py-2.5">
      <p className={`text-xl font-bold m-0 tabular-nums ${warn ? 'text-[#C0262D]' : 'text-[#1E1B2E]'}`}>{value}</p>
      <p className="text-xs text-[#6E6A8A] m-0">{label}</p>
    </div>
  );
}
