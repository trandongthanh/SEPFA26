/**
 * Trang web đang chạy bên trong WebView của app mobile (màn gọi video của app mở /calls/...?isMobile=true).
 * react-native-webview luôn gắn window.ReactNativeWebView; tham số isMobile / embedded là đường dự phòng.
 * Trong WebView, web KHÔNG đăng nhập bằng tài khoản của app: không mở socket, không tự làm mới token
 * (BE xoay vòng refresh token — web dùng chung token với app sẽ làm app bị đăng xuất khỏi mọi thiết bị).
 */
export function isEmbeddedInApp(): boolean {
  if (typeof window === 'undefined') return false;
  if ((window as unknown as { ReactNativeWebView?: unknown }).ReactNativeWebView) return true;
  const params = new URLSearchParams(window.location.search);
  return params.get('isMobile') === 'true' || params.get('embedded') === 'true' || params.has('isMobile');
}
