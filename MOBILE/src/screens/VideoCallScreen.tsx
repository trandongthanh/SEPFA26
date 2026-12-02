import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  StatusBar,
  Platform,
  PermissionsAndroid,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import { FE_WEB_URL } from '../config/api';
import {
  videoCallService,
  VideoCallSessionResponseDto,
} from '../services/videoCallService';
import { socketService } from '../services/socketService';

interface VideoCallScreenProps {
  navigation: any;
  route: {
    params: {
      callId: string;
      session?: VideoCallSessionResponseDto;
      orderId?: string;
    };
  };
}

export const VideoCallScreen: React.FC<VideoCallScreenProps> = ({
  navigation,
  route,
}) => {
  const { callId, orderId } = route.params;
  const [session, setSession] = useState<VideoCallSessionResponseDto | null>(
    route.params.session || null
  );
  const [loading, setLoading] = useState<boolean>(!route.params.session);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Call duration counter — chỉ bắt đầu đếm khi đối phương thực sự tham gia cuộc gọi
  const [partnerJoined, setPartnerJoined] = useState<boolean>(false);
  const [durationSeconds, setDurationSeconds] = useState<number>(0);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isVideoOff, setIsVideoOff] = useState<boolean>(false);
  const webViewRef = useRef<WebView>(null);
  // Cuộc gọi đã kết thúc (bất kể nguồn báo nào tới trước) → dừng đồng hồ, chỉ rời màn 1 lần.
  const [callEnded, setCallEnded] = useState<boolean>(false);
  const endedRef = useRef<boolean>(false);

  const partnerName =
    session?.call?.myRole === 'CALLER'
      ? session.call.callee.fullName
      : session?.call?.caller.fullName || 'Đối phương';

  /**
   * Đối phương cúp / hệ thống đóng cuộc gọi. Có 3 nguồn báo, nguồn nào tới trước thì xử lý:
   * socket `video_call.ended`, trang gọi trong WebView báo CALL_ENDED (GetStream call.ended), và hỏi lại BE.
   * Trước đây chỉ nghe socket: socket lỡ sự kiện thì đồng hồ vẫn chạy, còn trang web trong WebView
   * tự chuyển về '/' → khách thấy trang đăng nhập web ngay trong màn gọi.
   */
  const handleRemoteEnded = useCallback(
    (endReason?: string) => {
      if (endedRef.current) return;
      endedRef.current = true;
      setCallEnded(true);

      let title = 'Cuộc gọi kết thúc';
      let body = `${partnerName} đã kết thúc cuộc gọi.`;
      if (endReason === 'DECLINED') {
        title = 'Cuộc gọi bị từ chối';
        body = `${partnerName} đã từ chối cuộc gọi.`;
      } else if (endReason === 'MISSED') {
        title = 'Không có phản hồi';
        body = `${partnerName} không bắt máy. Vui lòng thử lại sau.`;
      } else if (endReason === 'DROPPED') {
        title = 'Cuộc gọi bị gián đoạn';
        body = 'Kết nối đã bị gián đoạn. Vui lòng kiểm tra mạng và gọi lại.';
      } else if (endReason === 'TIMEOUT') {
        title = 'Không thể kết nối';
        body = 'Hết thời gian chờ kết nối. Vui lòng kiểm tra mạng và thử lại.';
      }

      Alert.alert(title, body, [
        { text: 'Đóng', onPress: () => navigation.goBack() },
      ]);
    },
    [navigation, partnerName]
  );

  // 1. Fetch / Join call session if not passed in params.
  // KHÔNG đưa token đăng nhập của app sang trang web trong WebView: web chỉ cần phiên gọi (#session).
  // BE xoay vòng refresh token và thu hồi MỌI phiên khi thấy token cũ bị dùng lại — web dùng chung
  // refresh token với app sẽ làm khách bị đăng xuất khỏi mọi thiết bị. Kết thúc cuộc gọi do app tự báo BE.
  const initSession = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      if (Platform.OS === 'android') {
        try {
          const res = await PermissionsAndroid.requestMultiple([
            PermissionsAndroid.PERMISSIONS.CAMERA,
            PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          ]);
          console.log('[VideoCallScreen] Permissions result:', res);
          const camGranted =
            res[PermissionsAndroid.PERMISSIONS.CAMERA] === PermissionsAndroid.RESULTS.GRANTED;
          const micGranted =
            res[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === PermissionsAndroid.RESULTS.GRANTED;

          if (!camGranted || !micGranted) {
            Alert.alert(
              'Yêu cầu quyền Camera & Micro',
              'Để đối phương nhìn và nghe thấy bạn, vui lòng vào Cài đặt -> Ứng dụng -> Quyền ứng dụng và bật quyền Camera & Micro.',
              [{ text: 'Đã hiểu' }]
            );
          }
        } catch (permErr) {
          console.warn('[VideoCallScreen] Request permissions error:', permErr);
        }
      }

      if (!session) {
        const data = await videoCallService.joinCall(callId);
        setSession(data);
      }
    } catch (err: any) {
      console.error('[VideoCallScreen] Init session error:', err);
      const msg =
        err?.response?.data?.message || err?.message || 'Không thể tham gia cuộc gọi.';
      setErrorMsg(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setLoading(false);
    }
  }, [callId, session]);

  useEffect(() => {
    initSession();
  }, [initSession]);

  // 2. Call Duration Timer (chỉ đếm khi cả 2 bên đã vào phòng)
  useEffect(() => {
    if (loading || errorMsg || callEnded || !partnerJoined) return;
    const interval = setInterval(() => {
      setDurationSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [loading, errorMsg, callEnded, partnerJoined]);

  // 3. Socket event listeners for this call (accepted, ended, moved)
  useEffect(() => {
    const unsubAccepted = socketService.onAccepted((data) => {
      if (data.callId === callId) setPartnerJoined(true);
    });

    const unsubEnded = socketService.onEnded((data) => {
      if (data.callId === callId) handleRemoteEnded(data.endReason);
    });

    const unsubMoved = socketService.onMoved((data) => {
      if (data.callId === callId && !endedRef.current) {
        endedRef.current = true;
        setCallEnded(true);
        Alert.alert('Chuyển thiết bị', 'Cuộc gọi đã được chuyển sang thiết bị khác của bạn.', [
          { text: 'Đóng', onPress: () => navigation.goBack() },
        ]);
      }
    });

    return () => {
      unsubAccepted();
      unsubEnded();
      unsubMoved();
    };
  }, [callId, navigation, handleRemoteEnded]);

  // 3b. Dự phòng khi socket lỡ sự kiện: 10 giây hỏi BE một lần cuộc gọi của đơn còn sống không.
  useEffect(() => {
    const oid = orderId || session?.call?.orderId;
    if (!oid || loading || errorMsg || callEnded) return;
    const timer = setInterval(async () => {
      try {
        const res = await videoCallService.getActive(oid);
        if (!res.call || res.call.id !== callId) handleRemoteEnded();
      } catch {
        // Lỗi mạng tạm thời: bỏ qua, lần sau hỏi lại.
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [orderId, session, callId, loading, errorMsg, callEnded, handleRemoteEnded]);

  // 4. Handle End Call
  const handleEndCall = async () => {
    // Mình chủ động cúp: đánh dấu trước để các nguồn báo "đã kết thúc" sau đó không bật thêm hộp thoại.
    endedRef.current = true;
    setCallEnded(true);
    try {
      webViewRef.current?.injectJavaScript(`
        if (typeof window !== 'undefined' && window.lancareEndCall) {
          window.lancareEndCall();
        }
        true;
      `);
      await videoCallService.endCall(callId);
    } catch (e) {
      console.warn('End call error:', e);
    } finally {
      navigation.goBack();
    }
  };

  const formatDuration = (totalSec: number) => {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
  };

  // 5. Injected JS to authenticate and pass session into WebView
  const getInjectedJavaScript = () => {
    if (!session) return '';
    const sessionStr = JSON.stringify(session);
    return `
      (function() {
        try {
          window.sessionStorage.setItem('lancare_call_session_${callId}', ${JSON.stringify(sessionStr)});
          // Xoá phiên đăng nhập mà bản app cũ đã lỡ lưu vào WebView (có refresh token của app).
          window.localStorage.removeItem('lancare-auth');
          
          // Giúp Stream Video UI tự tối ưu cho màn hình Mobile trong WebView
          var style = document.createElement('style');
          style.innerHTML = 'body { overflow: hidden !important; }';
          document.head.appendChild(style);

          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            try {
              window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
                type: 'NO_MEDIA_DEVICES',
                isSecureContext: window.isSecureContext,
                origin: window.location.origin
              }));
            } catch(e) {}
          }
        } catch (e) {
          console.error('Injected script error', e);
        }
      })();
      true;
    `;
  };

  const callType = session?.stream?.callType || 'default';
  const sessionHash = session ? encodeURIComponent(JSON.stringify(session)) : '';
  // Không gắn access token vào URL (lọt vào log máy chủ / lịch sử trình duyệt) — phiên gọi trong #session là đủ.
  const webCallUrl = `${FE_WEB_URL}/calls/${callType}/${callId}?isMobile=true${sessionHash ? `#session=${sessionHash}` : ''}`;
  console.log('[VideoCallScreen] webCallUrl =', webCallUrl);

  if (loading) {
    return (
      <SafeAreaView style={styles.darkContainer}>
        <StatusBar barStyle="light-content" backgroundColor="#0B0914" />
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#8B5CF6" />
          <Text style={styles.loadingTitle}>Đang khởi tạo camera/mic & kết nối...</Text>
          <Text style={styles.loadingSub}>Vui lòng cho phép quyền Camera & Micro nếu được hỏi</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (errorMsg) {
    return (
      <SafeAreaView style={styles.darkContainer}>
        <StatusBar barStyle="light-content" backgroundColor="#0B0914" />
        <View style={styles.centerBox}>
          <Ionicons name="alert-circle-outline" size={56} color="#EF4444" />
          <Text style={styles.errorTitle}>Không thể kết nối cuộc gọi</Text>
          <Text style={styles.errorSub}>{errorMsg}</Text>
          <View style={{ flexDirection: 'row', gap: 12, marginTop: 16 }}>
            <TouchableOpacity
              style={[styles.backBtn, { backgroundColor: '#7C3AED', marginTop: 0 }]}
              onPress={() => initSession()}
            >
              <Text style={styles.backBtnText}>Thử lại</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.backBtn, { marginTop: 0 }]}
              onPress={() => navigation.goBack()}
            >
              <Text style={styles.backBtnText}>Quay lại</Text>
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.darkContainer}>
      <StatusBar barStyle="light-content" backgroundColor="#0B0914" />

      {/* Top Header Bar */}
      <View style={styles.topBar}>
        <View style={styles.topInfo}>
          <Text style={styles.partnerText} numberOfLines={1}>
            {partnerName}
          </Text>
          <View style={styles.badgeRow}>
            {partnerJoined ? (
              <>
                <View style={styles.liveIndicator} />
                <Text style={styles.timerText}>{formatDuration(durationSeconds)}</Text>
              </>
            ) : (
              <>
                <View style={[styles.liveIndicator, { backgroundColor: '#F59E0B' }]} />
                <Text style={[styles.timerText, { color: '#FCD34D' }]}>
                  {session?.call?.myRole === 'CALLER' ? 'Đang gọi...' : 'Đang kết nối...'}
                </Text>
              </>
            )}
            {orderId && (
              <Text style={styles.orderTag}>• Đơn #{orderId.slice(0, 8).toUpperCase()}</Text>
            )}
          </View>
        </View>

        <TouchableOpacity style={styles.topLeaveBtn} onPress={handleEndCall}>
          <Ionicons name="close" size={20} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      {/* Main Video Stream Container via WebView */}
      <View style={styles.videoContainer}>
        <WebView
          ref={webViewRef}
          source={{ uri: webCallUrl }}
          injectedJavaScriptBeforeContentLoaded={getInjectedJavaScript()}
          onLoadEnd={() => {
            webViewRef.current?.injectJavaScript(getInjectedJavaScript());
            if (session) {
              const postMsg = `
                try {
                  window.postMessage({ type: 'LANCARE_CALL_SESSION', session: ${JSON.stringify(session)} }, '*');
                } catch(e) {}
                true;
              `;
              webViewRef.current?.injectJavaScript(postMsg);
            }
          }}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          allowsInlineMediaPlayback={true}
          mediaPlaybackRequiresUserAction={false}
          mediaCapturePermissionGrantType="grant"
          androidLayerType="hardware"
          userAgent="Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
          originWhitelist={['*']}
          // Trang gọi chỉ được ở /calls/...: trang web tự chuyển đi chỗ khác ('/', '/auth/login') nghĩa là
          // cuộc gọi đã kết thúc phía web → chặn lại (không hiện trang đăng nhập web) và đóng màn gọi.
          onShouldStartLoadWithRequest={(req) => {
            if (req.isTopFrame === false) return true;
            const url = req.url || '';
            if (!url.startsWith(FE_WEB_URL) || url.startsWith(`${FE_WEB_URL}/calls/`)) return true;
            handleRemoteEnded();
            return false;
          }}
          // Next.js chuyển trang phía client (pushState) không qua onShouldStartLoadWithRequest → bắt ở đây.
          onNavigationStateChange={(nav) => {
            const url = nav.url || '';
            if (url.startsWith(FE_WEB_URL) && !url.startsWith(`${FE_WEB_URL}/calls/`)) {
              handleRemoteEnded();
            }
          }}
          onMessage={(event) => {
            try {
              const data = JSON.parse(event.nativeEvent.data);
              console.log('[WebView Msg]', data);
              if (data.type === 'CALL_ENDED') {
                handleRemoteEnded(data.endReason);
              } else if (data.type === 'REMOTE_JOINED') {
                setPartnerJoined(true);
              } else if (data.type === 'LOCAL_MEDIA_STATE') {
                setIsVideoOff(!data.isCamOn);
                setIsMuted(!data.isMicOn);
              } else if (data.type === 'NO_MEDIA_DEVICES') {
                Alert.alert(
                  'Không thể truy cập Camera/Micro',
                  'Thiết bị chưa cấp quyền truy cập Camera hoặc Micro cho cuộc gọi. Vui lòng kiểm tra quyền ứng dụng trong Cài đặt.'
                );
              } else if (data.type === 'INIT_MEDIA_ERROR' || data.type === 'TOGGLE_ERROR') {
                const dev = data.device === 'camera' ? 'Camera' : 'Micro';
                Alert.alert(
                  `Không thể bật ${dev}`,
                  `Vui lòng vào Cài đặt -> Ứng dụng -> Quyền ứng dụng và đảm bảo quyền ${dev} đã được cho phép.`
                );
              }
            } catch {
              console.log('[WebView Msg]', event.nativeEvent.data);
            }
          }}
          style={styles.webView}
          startInLoadingState={true}
          renderLoading={() => (
            <View style={styles.webViewLoading}>
              <ActivityIndicator size="large" color="#8B5CF6" />
              <Text style={styles.loadingSub}>Đang đồng bộ luồng video...</Text>
            </View>
          )}
        />
      </View>

      {/* Bottom Floating Control Actions */}
      <View style={styles.bottomBar}>
        {/* Toggle Mic */}
        <TouchableOpacity
          activeOpacity={0.7}
          style={[styles.controlBtn, isMuted && styles.controlBtnInactive]}
          onPress={() => {
            webViewRef.current?.injectJavaScript(`
              (function() {
                try {
                  if (window.__lancareCall?.microphone) {
                    if (window.__lancareCall.microphone.state.status === 'enabled') {
                      window.__lancareCall.microphone.disable();
                    } else {
                      window.__lancareCall.microphone.enable();
                    }
                  } else if (window.lancareToggleMic) {
                    window.lancareToggleMic();
                  } else {
                    var btn = document.querySelector('[data-testid="mute-mic-button"]');
                    if (btn) btn.click();
                  }
                } catch(e) {
                  alert('Lỗi mic: ' + e.message);
                }
              })();
              true;
            `);
          }}
        >
          <Ionicons
            name={isMuted ? 'mic-off' : 'mic'}
            size={22}
            color={isMuted ? '#EF4444' : '#FFFFFF'}
          />
        </TouchableOpacity>

        {/* End Call Button */}
        <TouchableOpacity activeOpacity={0.7} style={styles.endCallBtn} onPress={handleEndCall}>
          <Ionicons name="call" size={28} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
        </TouchableOpacity>

        {/* Toggle Camera */}
        <TouchableOpacity
          activeOpacity={0.7}
          style={[styles.controlBtn, isVideoOff && styles.controlBtnInactive]}
          onPress={() => {
            webViewRef.current?.injectJavaScript(`
              (function() {
                try {
                  if (window.__lancareCall?.camera) {
                    if (window.__lancareCall.camera.state.status === 'enabled') {
                      window.__lancareCall.camera.disable();
                    } else {
                      window.__lancareCall.camera.enable();
                    }
                  } else if (window.lancareToggleCam) {
                    window.lancareToggleCam();
                  } else {
                    var btn = document.querySelector('[data-testid="toggle-cam-button"]');
                    if (btn) btn.click();
                  }
                } catch(e) {
                  alert('Lỗi cam: ' + e.message);
                }
              })();
              true;
            `);
          }}
        >
          <Ionicons
            name={isVideoOff ? 'videocam-off' : 'videocam'}
            size={22}
            color={isVideoOff ? '#EF4444' : '#FFFFFF'}
          />
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  darkContainer: {
    flex: 1,
    backgroundColor: '#0B0914',
  },
  centerBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  loadingTitle: {
    marginTop: 18,
    fontSize: 16,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  loadingSub: {
    marginTop: 6,
    fontSize: 13,
    color: 'rgba(255, 255, 255, 0.5)',
  },
  errorTitle: {
    marginTop: 14,
    fontSize: 18,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  errorSub: {
    marginTop: 8,
    fontSize: 13,
    color: 'rgba(255, 255, 255, 0.6)',
    textAlign: 'center',
    marginBottom: 20,
  },
  backBtn: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 24,
  },
  backBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#120F20',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255, 255, 255, 0.08)',
  },
  topInfo: {
    flex: 1,
  },
  partnerText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#FFFFFF',
    marginBottom: 3,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  liveIndicator: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#10B981',
  },
  timerText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#10B981',
  },
  orderTag: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.5)',
  },
  topLeaveBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  videoContainer: {
    flex: 1,
    backgroundColor: '#05050A',
  },
  webView: {
    flex: 1,
    backgroundColor: '#05050A',
  },
  webViewLoading: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#0B0914',
    justifyContent: 'center',
    alignItems: 'center',
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 28,
    paddingVertical: 14,
    paddingBottom: Platform.OS === 'ios' ? 8 : 14,
    backgroundColor: '#120F20',
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.08)',
    zIndex: 9999,
    elevation: 20,
  },
  controlBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10000,
    elevation: 25,
  },
  controlBtnInactive: {
    backgroundColor: 'rgba(239, 68, 68, 0.2)',
  },
  endCallBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#EF4444',
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#EF4444',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.5,
    shadowRadius: 10,
    elevation: 8,
  },
});
