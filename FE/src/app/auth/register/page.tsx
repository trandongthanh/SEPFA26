'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Form, Input, Button, Checkbox, App, Modal } from 'antd';
import {
  UserOutlined,
  MailOutlined,
  PhoneOutlined,
  LockOutlined,
  ArrowRightOutlined,
  CheckCircleFilled,
} from '@ant-design/icons';
import { authApi } from '@/lib/api';
import { useAuthStore } from '@/lib/auth.store';
import { useAgreementStore } from '@/stores/agreement.store';
import { GoogleAuthButton } from '@/features/auth/components/GoogleAuthButton';
import type { CheckboxChangeEvent } from 'antd/es/checkbox';

interface RegisterFormValues {
  fullName: string;
  email: string;
  phone: string;
  password: string;
  confirmPassword?: string;
  agree?: boolean;
}

export default function RegisterPage() {
  const router = useRouter();
  const [form] = Form.useForm<RegisterFormValues>();
  const [loading, setLoading] = useState(false);
  const { message } = App.useApp();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  // OTP Verification States
  const [otpModalOpen, setOtpModalOpen] = useState(false);
  const [otpValue, setOtpValue] = useState('');
  const [otpLoading, setOtpLoading] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [pendingValues, setPendingValues] = useState<RegisterFormValues | null>(null);

  useEffect(() => {
    let timer: any;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  // Agreement store
  const termsAgreed = useAgreementStore((state) => state.termsAgreed);
  const privacyAgreed = useAgreementStore((state) => state.privacyAgreed);
  const registerDraft = useAgreementStore((state) => state.registerDraft);
  const setRegisterDraft = useAgreementStore((state) => state.setRegisterDraft);
  const setBothAgreed = useAgreementStore((state) => state.setBothAgreed);
  const resetAgreements = useAgreementStore((state) => state.resetAgreements);

  const bothAgreed = termsAgreed && privacyAgreed;

  // Khôi phục bản nháp nếu người dùng vừa quay lại từ trang điều khoản/chính sách
  useEffect(() => {
    if (registerDraft) {
      form.setFieldsValue(registerDraft);
    }
  }, [registerDraft, form]);

  // Đồng bộ trạng thái ô tick đồng ý với store
  useEffect(() => {
    form.setFieldValue('agree', bothAgreed);
  }, [bothAgreed, form]);

  // Guard: đã đăng nhập → về trang gốc (tự chuyển theo vai trò). Trước đây trỏ /coming-soon (404).
  useEffect(() => {
    if (isAuthenticated) router.replace('/');
  }, [isAuthenticated, router]);

  const navigateToTerms = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setRegisterDraft(form.getFieldsValue());
    router.push('/auth/terms');
  };

  const navigateToPrivacy = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setRegisterDraft(form.getFieldsValue());
    router.push('/auth/privacy');
  };

  const handleAgreeCheckboxChange = (e: CheckboxChangeEvent) => {
    const checked = e?.target ? Boolean(e.target.checked) : Boolean(e);
    setBothAgreed(checked);
  };

  const onFinish = async (values: RegisterFormValues) => {
    if (!bothAgreed) {
      message.error('Vui lòng đọc và đồng ý cả Điều khoản dịch vụ và Chính sách bảo mật trước khi tiếp tục!');
      return;
    }

    try {
      setLoading(true);
      const res = await authApi.sendRegisterOtp({
        fullName: values.fullName.trim(),
        email: values.email.trim(),
      });
      setPendingValues(values);
      setOtpValue('');
      setCountdown(res.cooldownSeconds || 60);
      setOtpModalOpen(true);
      message.success('Mã OTP xác thực đã được gửi tới email của bạn.');
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { message?: string | string[] }; status?: number } };
      const rawMsg = axiosErr.response?.data?.message;
      let errorMsg = Array.isArray(rawMsg) ? rawMsg.join(', ') : rawMsg;

      if (rawMsg === 'EMAIL_EXISTS') {
        errorMsg = 'Email này đã được sử dụng. Vui lòng chọn email khác hoặc đăng nhập.';
      } else if (rawMsg === 'OTP_COOLDOWN') {
        errorMsg = 'Mã OTP vừa được gửi. Vui lòng kiểm tra email của bạn.';
      } else if (!errorMsg) {
        errorMsg = 'Không thể gửi mã xác nhận OTP, vui lòng thử lại sau.';
      }

      message.error(errorMsg);
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (countdown > 0 || !pendingValues) return;
    try {
      setOtpLoading(true);
      const res = await authApi.sendRegisterOtp({
        fullName: pendingValues.fullName.trim(),
        email: pendingValues.email.trim(),
      });
      setCountdown(res.cooldownSeconds || 60);
      message.success('Đã gửi lại mã OTP mới tới email của bạn.');
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Không thể gửi lại mã OTP lúc này.');
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyOtpAndRegister = async () => {
    if (!pendingValues) return;
    if (!otpValue.trim() || otpValue.trim().length !== 6) {
      message.warning('Vui lòng nhập đủ 6 chữ số mã OTP.');
      return;
    }

    try {
      setOtpLoading(true);
      // 1. Xác thực OTP nhận verificationToken
      const verifyRes = await authApi.verifyRegisterOtp({
        email: pendingValues.email.trim(),
        otp: otpValue.trim(),
      });

      // 2. Tạo tài khoản kèm verificationToken
      await authApi.register({
        fullName: pendingValues.fullName.trim(),
        email: pendingValues.email.trim(),
        phone: pendingValues.phone.trim(),
        password: pendingValues.password,
        role: 'PROVIDER',
        providerType: 'NURSERY',
        gpsLat: 10.762622,
        gpsLng: 106.660172,
        verificationToken: verifyRes.verificationToken,
      });

      resetAgreements();
      setOtpModalOpen(false);
      message.success('Đăng ký tài khoản và xác thực email thành công! Vui lòng đăng nhập.');
      router.push('/auth/login');
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { message?: string | string[] }; status?: number } };
      const rawMsg = axiosErr.response?.data?.message;
      let errorMsg = Array.isArray(rawMsg) ? rawMsg.join(', ') : rawMsg;

      if (rawMsg === 'OTP_INVALID') {
        errorMsg = 'Mã OTP không chính xác. Vui lòng kiểm tra lại.';
      } else if (rawMsg === 'OTP_EXPIRED') {
        errorMsg = 'Mã OTP đã hết hạn. Vui lòng bấm gửi lại mã mới.';
      } else if (rawMsg === 'OTP_MAX_ATTEMPTS') {
        errorMsg = 'Bạn đã nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu mã mới.';
      }

      message.error(errorMsg || 'Xác thực OTP thất bại.');
    } finally {
      setOtpLoading(false);
    }
  };

  return (
    // short-screen / shorter-screen (globals.css): cửa sổ máy tính thấp hơn 820 / 680px thì gọn form lại
    // để cả khung đăng ký nằm vừa 1 màn hình, không phải cuộn. Màn hình cao giữ nguyên.
    <main className="min-h-screen w-full flex items-center justify-center p-3 sm:p-4 shorter-screen:!py-1.5 bg-[#F6F4FC]">
      <div className="w-full max-w-[880px] bg-white rounded-[24px] shadow-[0_20px_60px_rgba(96,39,210,0.08)] overflow-hidden grid grid-cols-1 md:grid-cols-[1fr_1.15fr] border border-[#ECE7FA]">

        {/* ===== CỘT TRÁI: ẢNH HOA LAN TRÀN VIỀN ===== */}
        <div className="relative min-h-[300px] md:min-h-[540px] hidden md:block overflow-hidden select-none">
          <Image
            src="/Login-image.webp"
            alt="LanCare Hub"
            fill
            priority
            className="object-cover object-center"
            sizes="(max-width: 768px) 100vw, 50vw"
          />
        </div>

        {/* ===== CỘT PHẢI: FORM ĐĂNG KÝ (ĐÃ XÓA LOGO TRÙNG LẶP, VỪA VẶN 100% MÀN HÌNH) ===== */}
        <div className="py-6 px-6 sm:px-8 short-screen:!py-4 shorter-screen:!py-2.5 flex flex-col justify-center bg-white">

          {/* Tiêu đề & Giới thiệu */}
          <div className="mb-3 short-screen:!mb-2">
            <h1 className="text-[22px] sm:text-[24px] short-screen:!text-[21px] font-bold text-[#1E1B2E] tracking-tight leading-tight">
              Đăng ký Provider
            </h1>
            <p className="text-[12.5px] text-[#6E6A8A] mt-1 leading-snug shorter-screen:hidden">
              Tạo tài khoản để trải nghiệm dịch vụ chăm sóc hoa lan cao cấp.
            </p>
          </div>

          {/* Form 5 fields chuẩn Ant Design */}
          <Form
            form={form}
            name="register_form"
            layout="vertical"
            onFinish={onFinish}
            autoComplete="off"
            requiredMark={false}
            className={[
              // Màn thấp: nhãn sát ô hơn, các ô gần nhau hơn, ô nhập thấp lại (41 → 36 → 34px).
              'short-screen:[&_.ant-form-item-label]:!pb-[3px]',
              'short-screen:[&_.ant-form-item]:!mb-1.5',
              'shorter-screen:[&_.ant-form-item]:!mb-1',
              'short-screen:[&_.ant-input-affix-wrapper]:!h-9',
              'shorter-screen:[&_.ant-input-affix-wrapper]:!h-[34px]',
            ].join(' ')}
          >
            {/* 1. Họ và tên */}
            <Form.Item
              label={
                <span className="text-[12px] font-medium text-[#1E1B2E] leading-none flex items-center">
                  Họ và tên <span className="text-red-500 font-bold ml-1">*</span>
                </span>
              }
              name="fullName"
              rules={[
                { required: true, message: 'Vui lòng nhập họ và tên!' },
                { min: 2, message: 'Tối thiểu 2 ký tự!' },
              ]}
              className="!mb-2"
            >
              <Input
                id="register-fullname"
                prefix={<UserOutlined className="text-[#A098C2] mr-2 text-[14px]" />}
                placeholder="Nhập họ và tên của bạn"
                className="h-[41px] text-[13.5px] [&>input]:!leading-normal"
              />
            </Form.Item>

            {/* 2. Email */}
            <Form.Item
              label={
                <span className="text-[12px] font-medium text-[#1E1B2E] leading-none flex items-center">
                  Email <span className="text-red-500 font-bold ml-1">*</span>
                </span>
              }
              name="email"
              rules={[
                { required: true, message: 'Vui lòng nhập email!' },
                { type: 'email', message: 'Email không hợp lệ!' },
              ]}
              className="!mb-2"
            >
              <Input
                id="register-email"
                prefix={<MailOutlined className="text-[#A098C2] mr-2 text-[14px]" />}
                placeholder="ví dụ: ten@email.com"
                className="h-[41px] text-[13.5px] [&>input]:!leading-normal"
              />
            </Form.Item>

            {/* 3. Số điện thoại */}
            <Form.Item
              label={
                <span className="text-[12px] font-medium text-[#1E1B2E] leading-none flex items-center">
                  Số điện thoại <span className="text-red-500 font-bold ml-1">*</span>
                </span>
              }
              name="phone"
              rules={[
                { required: true, message: 'Vui lòng nhập số điện thoại!' },
                {
                  pattern: /^(?:\+84|84|0)(?:3|5|7|8|9)\d{8}$/,
                  message: 'SĐT Việt Nam không hợp lệ!',
                },
              ]}
              className="!mb-2"
            >
              <Input
                id="register-phone"
                prefix={<PhoneOutlined className="text-[#A098C2] mr-2 text-[14px]" />}
                placeholder="Nhập số điện thoại"
                className="h-[41px] text-[13.5px] [&>input]:!leading-normal"
              />
            </Form.Item>

            {/* 4. Mật khẩu */}
            <Form.Item
              label={
                <span className="text-[12px] font-medium text-[#1E1B2E] leading-none flex items-center">
                  Mật khẩu <span className="text-red-500 font-bold ml-1">*</span>
                </span>
              }
              name="password"
              rules={[
                { required: true, message: 'Vui lòng nhập mật khẩu!' },
                { min: 8, message: 'Mật khẩu từ 8 ký tự!' },
              ]}
              className="!mb-2"
            >
              <Input.Password
                id="register-password"
                prefix={<LockOutlined className="text-[#A098C2] mr-2 text-[14px]" />}
                placeholder="Tạo mật khẩu an toàn"
                className="h-[41px] text-[13.5px] [&>input]:!leading-normal"
              />
            </Form.Item>

            {/* 5. Xác nhận mật khẩu */}
            <Form.Item
              label={
                <span className="text-[12px] font-medium text-[#1E1B2E] leading-none flex items-center">
                  Xác nhận mật khẩu <span className="text-red-500 font-bold ml-1">*</span>
                </span>
              }
              name="confirmPassword"
              dependencies={['password']}
              rules={[
                { required: true, message: 'Vui lòng xác nhận mật khẩu!' },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue('password') === value) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error('Mật khẩu không khớp!'));
                  },
                }),
              ]}
              className="!mb-2.5"
            >
              <Input.Password
                id="register-confirm-password"
                prefix={<LockOutlined className="text-[#A098C2] mr-2 text-[14px]" />}
                placeholder="Nhập lại mật khẩu"
                className="h-[41px] text-[13.5px] [&>input]:!leading-normal"
              />
            </Form.Item>

            {/* Điều khoản */}
            <Form.Item
              name="agree"
              valuePropName="checked"
              rules={[
                {
                  validator: (_, value) =>
                    value && bothAgreed
                      ? Promise.resolve()
                      : Promise.reject(
                          new Error('Vui lòng đọc và đồng ý cả Điều khoản dịch vụ và Chính sách bảo mật!')
                        ),
                },
              ]}
              className="!mb-3"
            >
              <Checkbox onChange={handleAgreeCheckboxChange}>
                <span className="text-[11.5px] text-[#6E6A8A] select-none">
                  Tôi đồng ý với{' '}
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={navigateToTerms}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') navigateToTerms(e);
                    }}
                    className="font-semibold text-[#6027D2] hover:underline cursor-pointer inline"
                  >
                    Điều khoản dịch vụ
                  </span>
                  {' '}và{' '}
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={navigateToPrivacy}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') navigateToPrivacy(e);
                    }}
                    className="font-semibold text-[#6027D2] hover:underline cursor-pointer inline"
                  >
                    Chính sách bảo mật
                  </span>
                </span>
              </Checkbox>
            </Form.Item>

            {/* Nút Tạo tài khoản */}
            <Form.Item className="!mb-2.5">
              <Button
                id="register-submit-btn"
                type="primary"
                htmlType="submit"
                loading={loading}
                block
                className="!h-[42px] short-screen:!h-10 text-[14.5px] font-medium rounded-full flex items-center justify-center gap-1.5"
              >
                Tạo tài khoản <ArrowRightOutlined className="text-xs" />
              </Button>
            </Form.Item>

            {/* Badge thông báo màu xanh — màn thấp thì ẩn cho đủ chỗ */}
            <div className="py-1.5 px-3 mb-2 rounded-xl bg-[#ecfdf5] border border-emerald-200/80 flex short-screen:!hidden items-center justify-center gap-1.5 text-[11px] text-emerald-700 font-medium">
              <CheckCircleFilled className="text-emerald-500 text-xs shrink-0" />
              <span>Bạn có thể bắt đầu tìm dịch vụ ngay sau khi đăng ký</span>
            </div>

            {/* Divider */}
            <div className="relative my-3 short-screen:!my-2 text-center">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-[#ECE7FA]" />
              </div>
              <span className="relative bg-white px-3.5 text-[11px] text-[#A098C2] uppercase tracking-widest">
                Hoặc
              </span>
            </div>

            {/* Đăng ký bằng Google */}
            <div className="flex justify-center mb-3 short-screen:!mb-2">
              <GoogleAuthButton
                mode="register"
                beforeSubmit={() => {
                  if (!bothAgreed) {
                    message.error('Vui lòng đọc và đồng ý cả Điều khoản dịch vụ và Chính sách bảo mật trước khi tiếp tục!');
                    return false;
                  }
                  return true;
                }}
              />
            </div>

            {/* Link chuyển Đăng nhập */}
            <div className="text-center text-[12px] text-[#6E6A8A]">
              Đã có tài khoản?{' '}
              <Link
                href="/auth/login"
                className="font-semibold text-[#6027D2] hover:underline transition"
              >
                Đăng nhập
              </Link>
            </div>
          </Form>
        </div>
      </div>

      {/* Modal xác thực OTP Email */}
      <Modal
        open={otpModalOpen}
        onCancel={() => !otpLoading && setOtpModalOpen(false)}
        footer={null}
        centered
        width={420}
        destroyOnClose
        className="rounded-[20px] overflow-hidden"
      >
        <div className="py-2 px-1 text-center">
          <div className="w-14 h-14 bg-[#F3E8FF] rounded-full flex items-center justify-center mx-auto mb-3 text-[#6027D2] text-2xl">
            <MailOutlined />
          </div>
          <h3 className="text-xl font-bold text-[#1E1B2E] mb-1">
            Xác thực địa chỉ Email
          </h3>
          <p className="text-[13px] text-[#6E6A8A] mb-5">
            Mã OTP gồm 6 chữ số đã được gửi tới email:<br />
            <span className="font-semibold text-[#1E1B2E]">{pendingValues?.email}</span>
          </p>

          <div className="mb-4">
            <Input
              value={otpValue}
              onChange={(e) => setOtpValue(e.target.value.replace(/[^0-9]/g, ''))}
              maxLength={6}
              placeholder="000000"
              className="text-center font-bold tracking-[8px] text-[24px] h-[52px] rounded-xl border-[#6027D2] bg-[#FAF8FF] focus:border-[#6027D2] focus:shadow-none"
              autoFocus
            />
            <p className="text-[11px] text-[#9E9BAE] mt-2">
              Vui lòng kiểm tra hộp thư đến (hoặc thư rác) để lấy mã xác thực.
            </p>
          </div>

          <div className="mb-5 text-[13px] text-[#6E6A8A]">
            {countdown > 0 ? (
              <span>
                Gửi lại mã sau <strong className="text-[#6027D2] font-semibold">{countdown}s</strong>
              </span>
            ) : (
              <button
                type="button"
                onClick={handleResendOtp}
                disabled={otpLoading}
                className="text-[#6027D2] font-semibold hover:underline cursor-pointer disabled:opacity-50"
              >
                Gửi lại mã OTP
              </button>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Button
              type="primary"
              size="large"
              loading={otpLoading}
              disabled={otpValue.length !== 6 || otpLoading}
              onClick={handleVerifyOtpAndRegister}
              className="w-full !h-[46px] !rounded-xl !bg-[#6027D2] hover:!bg-[#4E1BA8] !font-semibold text-[14px] !border-none"
            >
              Xác nhận & Hoàn tất
            </Button>
            <Button
              type="text"
              size="middle"
              disabled={otpLoading}
              onClick={() => setOtpModalOpen(false)}
              className="w-full text-[#6E6A8A] hover:text-[#1E1B2E]"
            >
              Quay lại chỉnh sửa
            </Button>
          </div>
        </div>
      </Modal>
    </main>
  );
}
