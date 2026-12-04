import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { AuthField, AuthFormShell, AuthSubmitButton, authStyles } from '../components/auth/AuthFormShell';
import { requestPasswordResetOtp } from '../services/authService';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Props {
  navigation: any;
  route?: { params?: { email?: string } };
}

// Bước 1/3 — Forgot Password Screen: nhập email → POST /auth/forgot-password/otp.
// BE luôn trả 200 (không lộ email nào đã đăng ký), nên luôn sang bước nhập mã.
export const ForgotPasswordScreen: React.FC<Props> = ({ navigation, route }) => {
  const [email, setEmail] = useState(route?.params?.email ?? '');
  const [focused, setFocused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSend = async () => {
    const value = email.trim();
    if (!EMAIL_RE.test(value)) {
      setError('Vui lòng nhập đúng định dạng email.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await requestPasswordResetOtp(value);
      navigation.navigate('CheckEmail', {
        email: value.toLowerCase(),
        cooldownSeconds: res.cooldownSeconds || 60,
        expiresInSeconds: res.expiresInSeconds || 600,
      });
    } catch (e: any) {
      setError(e?.message || 'Không gửi được mã xác thực. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFormShell
      step={1}
      icon="key-outline"
      title="Quên mật khẩu?"
      subtitle="Nhập email bạn đã dùng để đăng ký. LanCare Hub sẽ gửi mã xác thực 6 số về hộp thư của bạn."
      onBack={() => navigation.goBack()}
    >
      <AuthField
        label="Email"
        icon="mail-outline"
        placeholder="Nhập email của bạn"
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        value={email}
        onChangeText={(v) => {
          setEmail(v);
          if (error) setError(null);
        }}
        focused={focused}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onSubmitEditing={handleSend}
        returnKeyType="send"
        error={error}
      />

      <AuthSubmitButton label="Gửi mã xác thực" icon="send-outline" onPress={handleSend} loading={loading} />

      <View style={authStyles.linkRow}>
        <Text style={authStyles.linkMuted}>Đã nhớ mật khẩu? </Text>
        <TouchableOpacity onPress={() => navigation.navigate('Login')}>
          <Text style={authStyles.link}>Đăng nhập</Text>
        </TouchableOpacity>
      </View>
    </AuthFormShell>
  );
};
