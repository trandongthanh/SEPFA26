import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { AuthFormShell, AuthSubmitButton, authStyles } from '../components/auth/AuthFormShell';
import { requestPasswordResetOtp, verifyPasswordResetOtp } from '../services/authService';

interface Props {
  navigation: any;
  route: { params: { email: string; cooldownSeconds?: number; expiresInSeconds?: number } };
}

// Bước 2/3 — Check Email Notice: báo đã gửi mã, nhập mã 6 số → POST /auth/forgot-password/verify-otp
// đổi lấy resetToken (15 phút). Mã sai / hết hạn báo ngay tại màn này, có nút gửi lại sau thời gian chờ.
export const CheckEmailScreen: React.FC<Props> = ({ navigation, route }) => {
  const { email } = route.params;
  const [otp, setOtp] = useState('');
  const [countdown, setCountdown] = useState(route.params.cooldownSeconds ?? 60);
  const [expiresMinutes, setExpiresMinutes] = useState(
    Math.round((route.params.expiresInSeconds ?? 600) / 60)
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  const handleVerify = async () => {
    if (otp.length !== 6) {
      setError('Vui lòng nhập đủ 6 chữ số.');
      return;
    }
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const { resetToken } = await verifyPasswordResetOtp(email, otp);
      navigation.navigate('ResetPassword', { email, resetToken });
    } catch (e: any) {
      setError(e?.message || 'Xác thực mã thất bại. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (countdown > 0 || resending) return;
    setResending(true);
    setError(null);
    try {
      const res = await requestPasswordResetOtp(email);
      setCountdown(res.cooldownSeconds || 60);
      setExpiresMinutes(Math.round((res.expiresInSeconds || 600) / 60));
      setOtp('');
      setNotice('Đã gửi mã mới. Mã cũ không còn dùng được.');
    } catch (e: any) {
      setError(e?.message || 'Không gửi lại được mã. Vui lòng thử lại.');
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthFormShell
      step={2}
      icon="mail-unread-outline"
      title="Kiểm tra email"
      subtitle={
        <>
          Mã xác thực 6 số đã được gửi tới{'\n'}
          <Text style={authStyles.emphasis}>{email}</Text>
          {'\n'}Mã có hiệu lực trong {expiresMinutes} phút.
        </>
      }
      onBack={() => navigation.goBack()}
    >
      <TextInput
        style={[styles.otpInput, !!error && styles.otpInputError]}
        placeholder="000000"
        placeholderTextColor="#CBD5E1"
        keyboardType="number-pad"
        maxLength={6}
        value={otp}
        onChangeText={(v) => {
          setOtp(v.replace(/[^0-9]/g, ''));
          if (error) setError(null);
        }}
        autoFocus
        accessibilityLabel="Mã xác thực 6 số"
      />
      {error ? (
        <Text style={styles.errorText}>{error}</Text>
      ) : notice ? (
        <Text style={styles.noticeText}>{notice}</Text>
      ) : (
        <Text style={styles.hintText}>
          Không thấy thư? Xem cả mục Thư rác / Spam, và kiểm tra lại đúng email đã đăng ký tài khoản.
        </Text>
      )}

      <AuthSubmitButton
        label="Xác nhận mã"
        icon="shield-checkmark-outline"
        onPress={handleVerify}
        loading={loading}
        disabled={otp.length !== 6}
      />

      <View style={authStyles.linkRow}>
        {countdown > 0 ? (
          <Text style={authStyles.linkMuted}>
            Gửi lại mã sau <Text style={styles.countdown}>{countdown}s</Text>
          </Text>
        ) : (
          <>
            <Text style={authStyles.linkMuted}>Chưa nhận được mã? </Text>
            <TouchableOpacity onPress={handleResend} disabled={resending}>
              <Text style={authStyles.link}>{resending ? 'Đang gửi...' : 'Gửi lại mã'}</Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    </AuthFormShell>
  );
};

const styles = StyleSheet.create({
  otpInput: {
    width: '100%',
    height: 58,
    backgroundColor: '#FAF7FE',
    borderWidth: 1.5,
    borderColor: '#6025D2',
    borderRadius: 16,
    fontSize: 28,
    fontWeight: '700',
    color: '#1E1B2E',
    textAlign: 'center',
    letterSpacing: 8,
  },
  otpInputError: { borderColor: '#F87171', backgroundColor: '#FFFFFF' },
  hintText: { marginTop: 8, marginBottom: 16, fontSize: 12, color: '#7E709A', textAlign: 'center' },
  errorText: { marginTop: 8, marginBottom: 16, fontSize: 12, color: '#DC2626', textAlign: 'center', fontWeight: '500' },
  noticeText: { marginTop: 8, marginBottom: 16, fontSize: 12, color: '#16A34A', textAlign: 'center', fontWeight: '500' },
  countdown: { fontWeight: '700', color: '#6025D2' },
});
