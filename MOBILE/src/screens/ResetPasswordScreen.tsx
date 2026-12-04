import React, { useState } from 'react';
import { Alert, Text, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AuthField, AuthFormShell, AuthSubmitButton } from '../components/auth/AuthFormShell';
import { resetPasswordWithToken } from '../services/authService';

// Quy tắc mật khẩu của BE (ResetPasswordDto): 8–64 ký tự.
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 64;

interface Props {
  navigation: any;
  route: { params: { email: string; resetToken: string } };
}

// Bước 3/3 — Reset Password Screen: mật khẩu mới → POST /auth/reset-password (resetToken từ bước 2).
// Valid Reset Code?  Success → về Login (BE đã đăng xuất mọi phiên cũ).
//                    No (Retry) → token hết 15 phút / đã dùng → quay lại Forgot Password nhận mã mới.
export const ResetPasswordScreen: React.FC<Props> = ({ navigation, route }) => {
  const { email, resetToken } = route.params;
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [focused, setFocused] = useState<'password' | 'confirm' | null>(null);
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [loading, setLoading] = useState(false);

  const validate = () => {
    const next: { password?: string; confirm?: string } = {};
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      next.password = `Mật khẩu cần từ ${PASSWORD_MIN} đến ${PASSWORD_MAX} ký tự.`;
    }
    if (!confirm) next.confirm = 'Vui lòng nhập lại mật khẩu mới.';
    else if (confirm !== password) next.confirm = 'Mật khẩu nhập lại không khớp.';
    setErrors(next);
    return !next.password && !next.confirm;
  };

  const handleSubmit = async () => {
    if (!validate()) return;
    setLoading(true);
    try {
      await resetPasswordWithToken(resetToken, password);
      Alert.alert(
        'Đặt lại mật khẩu thành công',
        'Bạn hãy đăng nhập bằng mật khẩu mới. Các thiết bị đang đăng nhập trước đó đã được đăng xuất.',
        [{ text: 'Đăng nhập', onPress: () => navigation.reset({ index: 0, routes: [{ name: 'Login' }] }) }],
        { cancelable: false }
      );
    } catch (e: any) {
      if (e?.code === 'RESET_TOKEN_INVALID') {
        Alert.alert('Phiên đặt lại đã hết hạn', e.message, [
          {
            text: 'Nhận mã mới',
            onPress: () =>
              navigation.reset({
                index: 1,
                routes: [{ name: 'Login' }, { name: 'ForgotPassword', params: { email } }],
              }),
          },
        ]);
      } else {
        Alert.alert('Không đặt lại được mật khẩu', e?.message || 'Vui lòng thử lại.');
      }
    } finally {
      setLoading(false);
    }
  };

  const eye = (
    <TouchableOpacity onPress={() => setShow((s) => !s)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
      <Ionicons name={show ? 'eye-outline' : 'eye-off-outline'} size={20} color="#9E91B6" />
    </TouchableOpacity>
  );

  return (
    <AuthFormShell
      step={3}
      icon="lock-open-outline"
      title="Tạo mật khẩu mới"
      subtitle={`Mật khẩu mới cần từ ${PASSWORD_MIN} đến ${PASSWORD_MAX} ký tự. Sau khi đổi, bạn đăng nhập lại bằng mật khẩu này.`}
      onBack={() => navigation.goBack()}
    >
      <AuthField
        label="Mật khẩu mới"
        icon="lock-closed-outline"
        placeholder="Nhập mật khẩu mới"
        secureTextEntry={!show}
        autoCapitalize="none"
        maxLength={PASSWORD_MAX}
        value={password}
        onChangeText={(v) => {
          setPassword(v);
          if (errors.password) setErrors((x) => ({ ...x, password: undefined }));
        }}
        focused={focused === 'password'}
        onFocus={() => setFocused('password')}
        onBlur={() => setFocused(null)}
        right={eye}
        error={errors.password}
      />
      <AuthField
        label="Nhập lại mật khẩu mới"
        icon="lock-closed-outline"
        placeholder="Nhập lại mật khẩu mới"
        secureTextEntry={!show}
        autoCapitalize="none"
        maxLength={PASSWORD_MAX}
        value={confirm}
        onChangeText={(v) => {
          setConfirm(v);
          if (errors.confirm) setErrors((x) => ({ ...x, confirm: undefined }));
        }}
        focused={focused === 'confirm'}
        onFocus={() => setFocused('confirm')}
        onBlur={() => setFocused(null)}
        onSubmitEditing={handleSubmit}
        returnKeyType="done"
        error={errors.confirm}
      />

      <AuthSubmitButton label="Đặt lại mật khẩu" icon="checkmark-circle-outline" onPress={handleSubmit} loading={loading} />
      <Text style={{ marginTop: 14, fontSize: 12, color: '#7E709A', textAlign: 'center' }}>
        Tài khoản: <Text style={{ fontWeight: '700', color: '#1C0B3B' }}>{email}</Text>
      </Text>
    </AuthFormShell>
  );
};
