'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Alert, Button, Form, Input } from 'antd';
import { CheckCircleOutlined, LockOutlined, MailOutlined, MobileOutlined } from '@ant-design/icons';
import { authApi, getApiErrorCode, PASSWORD_MAX, PASSWORD_MIN } from '@/lib/api';
import { useAuthStore } from '@/lib/auth.store';
import AuthShell from '@/features/auth/components/AuthShell';
import PasswordStrength from '@/features/auth/components/PasswordStrength';

interface FormValues {
  email?: string;
  currentPassword: string;
  newPassword: string;
  confirm: string;
}

// Trang đích của nút "Đổi mật khẩu" trong email gửi mật khẩu tự tạo khi đăng ký bằng Google:
// ${APP_BASE_URL}/account/change-password
// Hỗ trợ cả:
// - Tài khoản đã đăng nhập sẵn trên Web (Provider / Admin)
// - Tài khoản chưa đăng nhập trên Web (bao gồm Khách hàng CUSTOMER dùng app Mobile bấm link từ email)
export default function AccountChangePasswordPage() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const clearAuth = useAuthStore((s) => s.clearAuth);

  const [mounted, setMounted] = useState(false);
  const [useCredentialsMode, setUseCredentialsMode] = useState(false);
  const [form] = Form.useForm<FormValues>();
  const newPassword = Form.useWatch('newPassword', form) ?? '';

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneRole, setDoneRole] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const isLoggedInSession = mounted && isAuthenticated && Boolean(user) && !useCredentialsMode;

  const submit = async (values: FormValues) => {
    setSubmitting(true);
    setError(null);
    try {
      if (isLoggedInSession) {
        const currentRole = user?.role ?? null;
        await authApi.changePassword(values.currentPassword, values.newPassword);
        clearAuth();
        setDoneRole(currentRole);
        setDone(true);
      } else {
        const res = await authApi.changePasswordWithCredentials(
          values.email ?? '',
          values.currentPassword,
          values.newPassword
        );
        // Xoá phiên cũ (nếu có) trên trình duyệt này vì BE đã thu hồi toàn bộ phiên của tài khoản vừa đổi.
        clearAuth();
        setDoneRole(res.role ?? null);
        setDone(true);
      }
    } catch (err: any) {
      const code = getApiErrorCode(err);
      if (code === 'CURRENT_PASSWORD_INCORRECT') {
        form.setFields([{ name: 'currentPassword', errors: ['Mật khẩu hiện tại không đúng.'] }]);
      } else if (code === 'INVALID_CREDENTIALS') {
        setError('Email hoặc mật khẩu hiện tại không chính xác. Vui lòng kiểm tra lại mật khẩu trong email.');
      } else if (code === 'ACCOUNT_SUSPENDED') {
        setError('Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.');
      } else if (err?.response?.status === 429) {
        setError('Bạn thử quá nhiều lần. Vui lòng đợi ít phút rồi thử lại.');
      } else {
        setError(err?.response?.data?.message || 'Không đổi được mật khẩu. Vui lòng thử lại.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    const isCustomer = doneRole === 'CUSTOMER';
    return (
      <AuthShell subtitle="Đổi mật khẩu định kỳ hoặc ngay sau khi nhận mật khẩu tự tạo từ đăng nhập Google để bảo vệ tài khoản.">
        <div className="w-14 h-14 rounded-2xl bg-[#E7F6EC] text-[#15803D] flex items-center justify-center text-2xl mb-4">
          <CheckCircleOutlined />
        </div>
        <h1 className="text-[25px] font-bold text-[#1E1B2E] tracking-tight m-0">Đổi mật khẩu thành công</h1>
        <p className="text-[13px] text-[#6E6A8A] mt-2 mb-5 leading-relaxed">
          {isCustomer ? (
            <>
              Mật khẩu tài khoản Khách hàng của bạn đã được cập nhật và mọi phiên đăng nhập cũ đã được đăng xuất. Hãy
              mở <b>ứng dụng di động LanCare Hub</b> để đăng nhập bằng email và mật khẩu mới.
            </>
          ) : (
            <>
              Mật khẩu của bạn đã được cập nhật và mọi thiết bị đã bị đăng xuất. Hãy đăng nhập lại bằng mật khẩu mới.
            </>
          )}
        </p>

        {isCustomer ? (
          <Alert
            type="info"
            showIcon
            icon={<MobileOutlined />}
            className="!rounded-xl !mb-4"
            message="Bạn có thể đóng trang này và quay lại ứng dụng LanCare Hub trên điện thoại để đăng nhập."
          />
        ) : (
          <Button
            type="primary"
            block
            size="large"
            onClick={() => router.push('/auth/login')}
            className="!rounded-xl !h-11 !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold"
          >
            Đăng nhập ngay
          </Button>
        )}

        <Link href="/auth/login" className="text-center mt-4 text-[12.5px] font-semibold text-[#6027D2]">
          Về trang đăng nhập đối tác
        </Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell subtitle="Đổi mật khẩu định kỳ hoặc ngay sau khi nhận mật khẩu tự tạo từ đăng nhập Google để bảo vệ tài khoản.">
      <h1 className="text-[25px] sm:text-[27px] font-bold text-[#1E1B2E] tracking-tight leading-tight m-0">
        Đổi mật khẩu
      </h1>
      <p className="text-[13px] text-[#6E6A8A] mt-2 mb-4 leading-relaxed">
        {isLoggedInSession ? (
          <>
            Đang đổi mật khẩu cho tài khoản <b>{user?.fullName}</b>.{' '}
            <button
              type="button"
              onClick={() => {
                setUseCredentialsMode(true);
                setError(null);
                form.resetFields();
              }}
              className="text-[#6027D2] font-semibold hover:underline cursor-pointer bg-transparent border-0 p-0"
            >
              Đổi cho tài khoản khác?
            </button>
          </>
        ) : (
          <>
            Nhập email và mật khẩu hiện tại (hoặc mật khẩu tự tạo được gửi trong email khi đăng ký bằng Google) để đặt
            mật khẩu mới.
          </>
        )}
      </p>

      {error && <Alert type="error" showIcon className="!rounded-xl !mb-4" message={error} />}

      <Form form={form} layout="vertical" requiredMark={false} onFinish={submit}>
        {!isLoggedInSession && (
          <Form.Item
            name="email"
            label={<span className="text-[12.5px] font-semibold text-[#1E1B2E]">Email tài khoản</span>}
            rules={[
              { required: true, message: 'Vui lòng nhập email tài khoản.' },
              { type: 'email', message: 'Email không hợp lệ.' },
            ]}
            className="!mb-3"
          >
            <Input
              id="account-change-email"
              autoFocus
              autoComplete="email"
              prefix={<MailOutlined className="text-[#A098C2] mr-2" />}
              placeholder="ten@email.com"
              className="h-11 text-sm"
            />
          </Form.Item>
        )}

        <Form.Item
          name="currentPassword"
          label={<span className="text-[12.5px] font-semibold text-[#1E1B2E]">Mật khẩu hiện tại</span>}
          rules={[{ required: true, message: 'Vui lòng nhập mật khẩu hiện tại.' }]}
          className="!mb-3"
        >
          <Input.Password
            id="account-change-current-password"
            autoFocus={isLoggedInSession}
            autoComplete="current-password"
            prefix={<LockOutlined className="text-[#A098C2] mr-2" />}
            placeholder="Mật khẩu hiện tại hoặc mật khẩu gửi qua email"
            className="h-11 text-sm"
          />
        </Form.Item>

        <Form.Item
          name="newPassword"
          extra={<PasswordStrength value={newPassword} />}
          label={<span className="text-[12.5px] font-semibold text-[#1E1B2E]">Mật khẩu mới</span>}
          dependencies={['currentPassword']}
          rules={[
            { required: true, message: 'Vui lòng nhập mật khẩu mới.' },
            { min: PASSWORD_MIN, message: `Mật khẩu cần ít nhất ${PASSWORD_MIN} ký tự.` },
            { max: PASSWORD_MAX, message: `Mật khẩu tối đa ${PASSWORD_MAX} ký tự.` },
            ({ getFieldValue }) => ({
              validator: (_, v) =>
                !v || v !== getFieldValue('currentPassword')
                  ? Promise.resolve()
                  : Promise.reject(new Error('Mật khẩu mới phải khác mật khẩu hiện tại.')),
            }),
          ]}
          className="!mb-3"
        >
          <Input.Password
            id="account-change-new-password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX}
            prefix={<LockOutlined className="text-[#A098C2] mr-2" />}
            placeholder={`Ít nhất ${PASSWORD_MIN} ký tự`}
            className="h-11 text-sm"
          />
        </Form.Item>

        <Form.Item
          name="confirm"
          label={<span className="text-[12.5px] font-semibold text-[#1E1B2E]">Nhập lại mật khẩu mới</span>}
          dependencies={['newPassword']}
          rules={[
            { required: true, message: 'Vui lòng nhập lại mật khẩu mới.' },
            ({ getFieldValue }) => ({
              validator: (_, v) =>
                !v || v === getFieldValue('newPassword')
                  ? Promise.resolve()
                  : Promise.reject(new Error('Hai mật khẩu chưa khớp.')),
            }),
          ]}
          className="!mb-4"
        >
          <Input.Password
            id="account-change-confirm-password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX}
            prefix={<LockOutlined className="text-[#A098C2] mr-2" />}
            placeholder="Nhập lại để xác nhận"
            className="h-11 text-sm"
          />
        </Form.Item>

        <Button
          id="account-change-submit-btn"
          type="primary"
          htmlType="submit"
          block
          size="large"
          loading={submitting}
          className="!rounded-xl !h-11 !bg-[#6027D2] hover:!bg-[#4E1BA8] !border-none !font-semibold"
        >
          Đổi mật khẩu
        </Button>

        <div className="flex items-center justify-between mt-4 text-[12.5px]">
          <Link href="/auth/forgot-password" className="font-semibold text-[#6027D2] hover:underline">
            Quên mật khẩu?
          </Link>
          <Link href="/auth/login" className="text-[#6E6A8A] hover:text-[#1E1B2E]">
            Quay lại đăng nhập
          </Link>
        </div>
      </Form>
    </AuthShell>
  );
}

