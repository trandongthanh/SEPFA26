import { apiClient } from '../config/api';
import {
  RegisterPayload,
  RegisterResponse,
  ApiErrorResponse,
  GoogleLoginPayload,
  GoogleLoginResponse,
  UserRole,
  SendRegisterOtpPayload,
  SendRegisterOtpResponse,
  VerifyRegisterOtpPayload,
  VerifyRegisterOtpResponse,
} from '../types/auth';
import axios from 'axios';

export const registerUser = async (payload: RegisterPayload): Promise<RegisterResponse> => {
  try {
    // Nếu là PROVIDER, bổ sung các trường mặc định nếu chưa có
    const finalPayload: RegisterPayload = {
      ...payload,
      email: payload.email.trim().toLowerCase(),
      fullName: payload.fullName.trim(),
      phone: payload.phone.trim(),
    };

    if (payload.role === 'PROVIDER') {
      if (!finalPayload.providerType) {
        finalPayload.providerType = 'EXPERT';
      }
      if (finalPayload.gpsLat === undefined || finalPayload.gpsLng === undefined) {
        // Tọa độ mặc định (TP.HCM) nếu chưa chọn trên bản đồ
        finalPayload.gpsLat = 10.762622;
        finalPayload.gpsLng = 106.660172;
      }
      if (!finalPayload.address) {
        finalPayload.address = 'TP. Hồ Chí Minh';
      }
    }

    const response = await apiClient.post<RegisterResponse>('/auth/register', finalPayload);
    return response.data;
  } catch (error: unknown) {
    if (axios.isAxiosError(error) && error.response) {
      const errorData = error.response.data as ApiErrorResponse;
      let rawMsg = errorData.message;
      
      if (Array.isArray(rawMsg)) {
        rawMsg = rawMsg.join('\n');
      }

      if (rawMsg === 'EMAIL_EXISTS') {
        throw new Error('Email này đã được sử dụng. Vui lòng chọn email khác.');
      }
      if (rawMsg === 'PHONE_EXISTS') {
        throw new Error('Số điện thoại này đã được sử dụng. Vui lòng kiểm tra lại.');
      }
      if (rawMsg === 'PROVIDER_TYPE_REQUIRED') {
        throw new Error('Vui lòng chọn loại hình nhà cung cấp dịch vụ.');
      }
      if (rawMsg === 'PROVIDER_LOCATION_REQUIRED') {
        throw new Error('Cần cung cấp thông tin vị trí cho Provider.');
      }

      throw new Error(rawMsg || 'Đăng ký thất bại. Vui lòng thử lại sau.');
    } else if (error instanceof Error) {
      throw error;
    }
    throw new Error('Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng.');
  }
};

export const sendRegisterOtp = async (payload: SendRegisterOtpPayload): Promise<SendRegisterOtpResponse> => {
  try {
    const response = await apiClient.post<SendRegisterOtpResponse>('/auth/register/send-otp', {
      email: payload.email.trim().toLowerCase(),
      fullName: payload.fullName.trim(),
    });
    return response.data;
  } catch (error: unknown) {
    if (axios.isAxiosError(error) && error.response) {
      const errorData = error.response.data as any;
      const rawMsg = errorData.message;
      if (rawMsg === 'EMAIL_EXISTS') {
        throw new Error('Email này đã được sử dụng. Vui lòng chọn email khác.');
      }
      if (rawMsg === 'OTP_COOLDOWN') {
        throw new Error('Mã OTP vừa được gửi. Vui lòng đợi trong giây lát trước khi gửi lại.');
      }
      throw new Error(rawMsg || 'Không thể gửi mã OTP lúc này.');
    }
    throw new Error('Không thể kết nối đến máy chủ.');
  }
};

export const verifyRegisterOtp = async (payload: VerifyRegisterOtpPayload): Promise<VerifyRegisterOtpResponse> => {
  try {
    const response = await apiClient.post<VerifyRegisterOtpResponse>('/auth/register/verify-otp', {
      email: payload.email.trim().toLowerCase(),
      otp: payload.otp.trim(),
    });
    return response.data;
  } catch (error: unknown) {
    if (axios.isAxiosError(error) && error.response) {
      const errorData = error.response.data as any;
      const rawMsg = errorData.message;
      if (rawMsg === 'OTP_INVALID') {
        throw new Error('Mã OTP không chính xác. Vui lòng kiểm tra lại.');
      }
      if (rawMsg === 'OTP_EXPIRED') {
        throw new Error('Mã OTP đã hết hiệu lực. Vui lòng bấm gửi lại mã mới.');
      }
      if (rawMsg === 'OTP_MAX_ATTEMPTS') {
        throw new Error('Bạn đã nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu mã OTP mới.');
      }
      throw new Error(rawMsg || 'Xác thực mã OTP thất bại.');
    }
    throw new Error('Không thể kết nối đến máy chủ.');
  }
};

export interface GoogleAuthNotRegisteredError extends Error {
  code: 'GOOGLE_ACCOUNT_NOT_REGISTERED';
  email?: string;
  fullName?: string;
}

export const loginWithGoogle = async (
  idToken: string,
  role?: UserRole
): Promise<GoogleLoginResponse> => {
  try {
    const payload: GoogleLoginPayload = { idToken };
    if (role) {
      payload.role = role;
    }

    const response = await apiClient.post<GoogleLoginResponse>('/auth/google', payload);
    return response.data;
  } catch (error: unknown) {
    if (axios.isAxiosError(error) && error.response) {
      const status = error.response.status;
      const data = error.response.data as any;

      if (status === 404 && data?.message === 'GOOGLE_ACCOUNT_NOT_REGISTERED') {
        const notRegisteredErr = new Error('GOOGLE_ACCOUNT_NOT_REGISTERED') as GoogleAuthNotRegisteredError;
        notRegisteredErr.code = 'GOOGLE_ACCOUNT_NOT_REGISTERED';
        notRegisteredErr.email = data?.email;
        notRegisteredErr.fullName = data?.fullName;
        throw notRegisteredErr;
      }

      if (data?.message === 'INVALID_GOOGLE_TOKEN') {
        throw new Error('Mã xác thực Google không hợp lệ hoặc đã hết hạn.');
      }
      if (data?.message === 'GOOGLE_EMAIL_NOT_VERIFIED') {
        throw new Error('Email Google của bạn chưa được xác minh.');
      }
      if (data?.message === 'ACCOUNT_SUSPENDED') {
        throw new Error('Tài khoản của bạn đã bị khóa. Vui lòng liên hệ hỗ trợ.');
      }
      if (data?.message === 'GOOGLE_AUTH_NOT_CONFIGURED') {
        throw new Error('Hệ thống chưa hoàn tất cấu hình Google OAuth.');
      }

      throw new Error(data?.message || 'Đăng nhập Google thất bại.');
    } else if (error instanceof Error) {
      throw error;
    }
    throw new Error('Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng.');
  }
};

/**
 * Đăng xuất phía server (POST /auth/logout) — thu hồi refresh token của máy này.
 * Bắt buộc gửi refreshToken: bỏ trống thì BE thu hồi phiên trên MỌI thiết bị.
 * Không ném lỗi: mất mạng / token đã hết hạn thì app vẫn xoá token ở máy và về màn đăng nhập.
 */
export const logoutFromServer = async (refreshToken: string | null): Promise<void> => {
  if (!refreshToken) return;
  try {
    await apiClient.post('/auth/logout', { refreshToken }, { timeout: 5000 });
  } catch {
    // Bỏ qua — phiên sẽ tự hết hạn phía server.
  }
};

// ===== Quên mật khẩu bằng OTP (luồng 2 bước của BE, chạy trọn trong app) =====
// Link trong mail của POST /auth/forgot-password trỏ về trang web, nên app dùng OTP:
//   1. POST /auth/forgot-password/otp        → gửi mã 6 số (hạn 10 phút, LUÔN 200 kể cả email không tồn tại)
//   2. POST /auth/forgot-password/verify-otp → đổi mã lấy resetToken (hạn 15 phút, dùng 1 lần)
//   3. POST /auth/reset-password             → đặt mật khẩu mới, BE đăng xuất MỌI phiên

/** Lấy mã lỗi BE (rawCode nếu có, không thì message). */
const apiErrorCode = (error: unknown): string | undefined => {
  if (!axios.isAxiosError(error) || !error.response) return undefined;
  const data = error.response.data as any;
  const raw = data?.rawCode ?? data?.message;
  const code = Array.isArray(raw) ? raw[0] : raw;
  return typeof code === 'string' ? code : undefined;
};

const OTP_ERROR_TEXT: Record<string, string> = {
  OTP_INVALID: 'Mã xác thực không đúng. Vui lòng kiểm tra lại.',
  OTP_EXPIRED: 'Mã xác thực đã hết hạn. Vui lòng bấm gửi lại mã mới.',
  OTP_MAX_ATTEMPTS: 'Bạn đã nhập sai quá 5 lần. Vui lòng bấm gửi lại mã mới.',
  OTP_COOLDOWN: 'Mã vừa được gửi. Vui lòng đợi một chút rồi gửi lại.',
};

/** Ném lỗi kèm `code` để màn hình phân biệt (VD: RESET_TOKEN_INVALID → quay lại bước nhập email). */
const throwAuthError = (error: unknown, fallback: string): never => {
  if (axios.isAxiosError(error)) {
    if (!error.response) {
      throw new Error('Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng.');
    }
    const code = apiErrorCode(error);
    if (error.response.status === 429 && code !== 'OTP_COOLDOWN') {
      throw Object.assign(new Error('Bạn thử quá nhiều lần. Vui lòng đợi ít phút rồi thử lại.'), {
        code: 'TOO_MANY_REQUESTS',
      });
    }
    const text = (code && OTP_ERROR_TEXT[code]) || fallback;
    throw Object.assign(new Error(text), { code });
  }
  if (error instanceof Error) throw error;
  throw new Error(fallback);
};

export interface PasswordResetOtpResponse {
  success: boolean;
  expiresInSeconds: number;
  cooldownSeconds: number;
}

export const requestPasswordResetOtp = async (email: string): Promise<PasswordResetOtpResponse> => {
  try {
    const res = await apiClient.post<PasswordResetOtpResponse>('/auth/forgot-password/otp', {
      email: email.trim().toLowerCase(),
    });
    return res.data;
  } catch (error: unknown) {
    return throwAuthError(error, 'Không gửi được mã xác thực. Vui lòng thử lại.');
  }
};

export const verifyPasswordResetOtp = async (
  email: string,
  otp: string
): Promise<{ resetToken: string; expiresInSeconds: number }> => {
  try {
    const res = await apiClient.post<{ verified: boolean; resetToken: string; expiresInSeconds: number }>(
      '/auth/forgot-password/verify-otp',
      { email: email.trim().toLowerCase(), otp: otp.trim() }
    );
    return { resetToken: res.data.resetToken, expiresInSeconds: res.data.expiresInSeconds };
  } catch (error: unknown) {
    return throwAuthError(error, 'Xác thực mã thất bại. Vui lòng thử lại.');
  }
};

export const resetPasswordWithToken = async (token: string, newPassword: string): Promise<void> => {
  try {
    await apiClient.post('/auth/reset-password', { token, newPassword });
  } catch (error: unknown) {
    if (apiErrorCode(error) === 'RESET_TOKEN_INVALID') {
      throw Object.assign(
        new Error('Phiên đặt lại mật khẩu đã hết hạn hoặc đã được dùng. Vui lòng nhập email để nhận mã mới.'),
        { code: 'RESET_TOKEN_INVALID' }
      );
    }
    return throwAuthError(error, 'Không đặt lại được mật khẩu. Vui lòng thử lại.');
  }
};

/**
 * Đổi mật khẩu tài khoản đang đăng nhập (PATCH /accounts/me/password).
 * BE thu hồi toàn bộ phiên đăng nhập trên mọi thiết bị sau khi đổi thành công.
 */
export const changePassword = async (
  currentPassword: string,
  newPassword: string
): Promise<void> => {
  try {
    await apiClient.patch('/accounts/me/password', {
      currentPassword,
      newPassword,
    });
  } catch (error: unknown) {
    if (axios.isAxiosError(error) && error.response) {
      const data = error.response.data as any;
      const rawMsg = Array.isArray(data?.message) ? data.message.join('\n') : data?.message;
      throw new Error(rawMsg || 'Không đổi được mật khẩu. Vui lòng thử lại.');
    } else if (error instanceof Error) {
      throw error;
    }
    throw new Error('Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng.');
  }
};
