import React from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

/**
 * Khung chung cho 3 màn quên mật khẩu (Forgot → Check Email → Reset), cùng bảng màu
 * và kiểu thẻ trắng bo góc của LoginScreen để người dùng thấy đây vẫn là luồng đăng nhập.
 */
interface ShellProps {
  icon: keyof typeof Ionicons.glyphMap;
  step: 1 | 2 | 3;
  title: string;
  subtitle: React.ReactNode;
  onBack: () => void;
  children: React.ReactNode;
}

const STEP_LABELS = ['Nhập email', 'Nhập mã', 'Mật khẩu mới'];

export const AuthFormShell: React.FC<ShellProps> = ({ icon, step, title, subtitle, onBack, children }) => (
  <SafeAreaView style={styles.safeArea}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
      <View style={styles.topBar}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.backBtn}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityLabel="Quay lại"
        >
          <Ionicons name="chevron-back" size={22} color="#1C0B3B" />
        </TouchableOpacity>
        <Text style={styles.topBarTitle}>Quên mật khẩu</Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.stepper}>
          {STEP_LABELS.map((label, i) => {
            const n = i + 1;
            const done = n < step;
            const active = n === step;
            return (
              <React.Fragment key={label}>
                {i > 0 && <View style={[styles.stepLine, n <= step && styles.stepLineActive]} />}
                <View style={styles.stepItem}>
                  <View style={[styles.stepDot, (done || active) && styles.stepDotActive]}>
                    {done ? (
                      <Ionicons name="checkmark" size={14} color="#FFFFFF" />
                    ) : (
                      <Text style={[styles.stepNum, active && styles.stepNumActive]}>{n}</Text>
                    )}
                  </View>
                  <Text style={[styles.stepLabel, (done || active) && styles.stepLabelActive]}>{label}</Text>
                </View>
              </React.Fragment>
            );
          })}
        </View>

        <View style={styles.card}>
          <Image
            source={require('../../../assets/images/reg3.png')}
            style={styles.cardPetal}
            resizeMode="contain"
          />
          <View style={styles.iconCircle}>
            <Ionicons name={icon} size={28} color="#6025D2" />
          </View>
          <Text style={styles.cardTitle}>{title}</Text>
          <Text style={styles.cardSubtitle}>{subtitle}</Text>
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>
);

interface FieldProps extends TextInputProps {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  focused: boolean;
  right?: React.ReactNode;
  error?: string | null;
}

export const AuthField: React.FC<FieldProps> = ({ label, icon, focused, right, error, ...input }) => (
  <View style={styles.inputGroup}>
    <Text style={styles.inputLabel}>{label}</Text>
    <View style={[styles.inputBox, focused && styles.inputBoxFocused, !!error && styles.inputBoxError]}>
      <Ionicons
        name={icon}
        size={20}
        color={error ? '#DC2626' : focused ? '#6025D2' : '#9E91B6'}
        style={styles.inputIcon}
      />
      <TextInput style={styles.textInput} placeholderTextColor="#A599BE" {...input} />
      {right}
    </View>
    {!!error && <Text style={styles.errorText}>{error}</Text>}
  </View>
);

interface ButtonProps {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
}

export const AuthSubmitButton: React.FC<ButtonProps> = ({ label, icon, onPress, loading, disabled }) => (
  <TouchableOpacity
    activeOpacity={0.88}
    style={[styles.submitBtn, (loading || disabled) && styles.submitBtnDisabled]}
    onPress={onPress}
    disabled={loading || disabled}
  >
    {loading ? (
      <ActivityIndicator color="#FFFFFF" size="small" />
    ) : (
      <View style={styles.submitBtnContent}>
        <Ionicons name={icon} size={20} color="#FFFFFF" style={{ marginRight: 8 }} />
        <Text style={styles.submitBtnText}>{label}</Text>
      </View>
    )}
  </TouchableOpacity>
);

export const authStyles = StyleSheet.create({
  linkRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 18,
  },
  linkMuted: {
    fontSize: 13,
    color: '#7E709A',
    fontWeight: '500',
  },
  link: {
    color: '#5F24D0',
    fontSize: 14,
    fontWeight: '700',
  },
  emphasis: {
    fontWeight: '700',
    color: '#1C0B3B',
  },
});

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F6F4FC' },
  flex: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBarTitle: { fontSize: 16, fontWeight: '700', color: '#1C0B3B' },
  scrollContent: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 32 },

  stepper: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'center',
    marginTop: 4,
    marginBottom: 18,
  },
  stepItem: { alignItems: 'center', width: 76 },
  stepDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: '#D9CFF0',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepDotActive: { backgroundColor: '#6025D2', borderColor: '#6025D2' },
  stepNum: { fontSize: 12, fontWeight: '700', color: '#9E91B6' },
  stepNumActive: { color: '#FFFFFF' },
  stepLabel: { marginTop: 6, fontSize: 11, color: '#9E91B6', fontWeight: '600' },
  stepLabelActive: { color: '#1C0B3B' },
  stepLine: { width: 28, height: 2, backgroundColor: '#E4DCF4', marginTop: 12 },
  stepLineActive: { backgroundColor: '#6025D2' },

  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 22,
    shadowColor: '#6B46C1',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.06,
    shadowRadius: 20,
    elevation: 4,
    overflow: 'hidden',
  },
  cardPetal: {
    position: 'absolute',
    top: 14,
    right: 16,
    width: 34,
    height: 34,
    transform: [{ rotate: '-15deg' }],
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#EFEBFB',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  cardTitle: { fontSize: 24, fontWeight: '800', color: '#1C0B3B', letterSpacing: -0.4 },
  cardSubtitle: {
    fontSize: 13,
    color: '#635480',
    marginTop: 6,
    marginBottom: 20,
    fontWeight: '500',
    lineHeight: 19,
  },

  inputGroup: { marginBottom: 16 },
  inputLabel: { fontSize: 14, fontWeight: '700', color: '#1C0B3B', marginBottom: 8 },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#EBE4F7',
    borderRadius: 16,
    paddingHorizontal: 16,
    height: 50,
    backgroundColor: '#FAF7FE',
  },
  inputBoxFocused: { borderColor: '#7C2AE8', backgroundColor: '#FFFFFF' },
  inputBoxError: { borderColor: '#F87171', backgroundColor: '#FFFFFF' },
  inputIcon: { marginRight: 12 },
  textInput: { flex: 1, fontSize: 14, color: '#1C0B3B', fontWeight: '500', height: '100%' },
  errorText: { marginTop: 6, fontSize: 12, color: '#DC2626', fontWeight: '500' },

  submitBtn: {
    backgroundColor: '#6025D2',
    height: 52,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 6,
    shadowColor: '#6025D2',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 4,
  },
  submitBtnDisabled: { opacity: 0.6 },
  submitBtnContent: { flexDirection: 'row', alignItems: 'center' },
  submitBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
});
