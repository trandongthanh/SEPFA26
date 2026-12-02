'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  StreamVideo,
  StreamCall,
  StreamTheme,
  useCallStateHooks,
} from '@stream-io/video-react-sdk';
import '@stream-io/video-react-sdk/dist/css/styles.css';

import ParticipantGrid from './ParticipantGrid';
import CallControls from './CallControls';
import CallNetworkOverlay from './CallNetworkOverlay';
import { clearCallStorage, useActiveCall } from './ActiveCallProvider';
import { videoCallApi, type VideoCallSessionResponseDto } from '@/lib/video-call.api';
import { useAuthStore } from '@/lib/auth.store';
import { isEmbeddedInApp } from '@/lib/embedded';
import { homePathForRole } from '@/features/auth/homePath';

/** Đọc session từ mọi nguồn có thể: URL Hash -> URL Query -> sessionStorage */
function resolveInitialSession(callId: string): VideoCallSessionResponseDto | null {
  if (typeof window === 'undefined') return null;

  // 1. Đọc từ URL Hash (#session=...) — hỗ trợ tốt nhất và tức thì cho Mobile WebView
  try {
    if (window.location.hash) {
      const hashStr = window.location.hash.startsWith('#')
        ? window.location.hash.substring(1)
        : window.location.hash;
      const hashParams = new URLSearchParams(hashStr);
      const rawSession = hashParams.get('session');
      if (rawSession) {
        let parsed: any;
        try {
          parsed = JSON.parse(rawSession);
        } catch {
          parsed = JSON.parse(decodeURIComponent(rawSession));
        }
        if (parsed?.stream?.token && parsed?.stream?.apiKey) {
          try {
            sessionStorage.setItem(`lancare_call_session_${callId}`, JSON.stringify(parsed));
          } catch {}
          return parsed;
        }
      }
    }
  } catch (e) {
    console.warn('[VideoCallRoom] Parse session from hash failed:', e);
  }

  // 2. Đọc từ URL Search params (?session=... hoặc ?sessionData=...)
  try {
    const searchParams = new URLSearchParams(window.location.search);
    const rawQuery = searchParams.get('session') || searchParams.get('sessionData');
    if (rawQuery) {
      let parsed: any;
      try {
        parsed = JSON.parse(rawQuery);
      } catch {
        parsed = JSON.parse(decodeURIComponent(rawQuery));
      }
      if (parsed?.stream?.token && parsed?.stream?.apiKey) {
        try {
          sessionStorage.setItem(`lancare_call_session_${callId}`, JSON.stringify(parsed));
        } catch {}
        return parsed;
      }
    }
  } catch (e) {
    console.warn('[VideoCallRoom] Parse session from query failed:', e);
  }

  // 3. Đọc từ sessionStorage đã lưu trước đó (Web flow bình thường)
  try {
    const cached = sessionStorage.getItem(`lancare_call_session_${callId}`);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed?.stream?.token && parsed?.stream?.apiKey) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('[VideoCallRoom] Parse cached session error:', e);
  }

  return null;
}

interface VideoCallRoomProps {
  callType: string;
  callId: string;
}

/**
 * Component phòng video call chính — full-screen, dark theme.
 *
 * Hỗ trợ đa nền tảng (Web desktop/mobile & Mobile App WebView):
 * - Đọc session tức thì từ URL Hash (#session=...) hoặc sessionStorage
 * - Tự động nhận diện Mobile mode (?isMobile=true) để tối ưu layout tràn viền
 * - Đăng ký window.lancareToggleMic / window.lancareToggleCam / window.lancareEndCall
 */
export default function VideoCallRoom({ callType, callId }: VideoCallRoomProps) {
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const userRole = useAuthStore((state) => state.user?.role);

  // Cuộc gọi chạy ở tầng chung (ActiveCallProvider) — trang này chỉ là màn "phóng to".
  const active = useActiveCall();
  const activeForThisCall = active.session?.call.id === callId;

  const initialSession = useMemo(
    () => (active.session?.call.id === callId ? active.session : resolveInitialSession(callId)),
    // Chỉ đọc lúc mở trang; quay lại từ khung thu nhỏ thì phiên đã có sẵn ở tầng chung.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [callId],
  );
  const [session, setSession] = useState<VideoCallSessionResponseDto | null>(initialSession);
  const [loading, setLoading] = useState<boolean>(!initialSession);
  const [initError, setInitError] = useState<string | null>(null);

  // Nhận diện xem có đang chạy trong Mobile WebView hay không
  const isMobile = useMemo(() => isEmbeddedInApp(), []);
  const endedInfo = active.endedInfo?.callId === callId ? active.endedInfo : null;

  // Có phiên → giao cho tầng chung vào phòng (đang chạy đúng cuộc này thì giữ nguyên, không vào lại).
  useEffect(() => {
    if (session && active.session?.call.id !== session.call.id && !active.movedAway && !endedInfo) {
      active.startCall(session);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, endedInfo]);

  // Các giá trị cuộc gọi chỉ tính khi tầng chung đang giữ ĐÚNG cuộc gọi của trang này.
  const client = activeForThisCall ? active.client : null;
  const call = activeForThisCall ? active.call : null;
  const isJoined = activeForThisCall && active.isJoined;
  const isJoining = !!session && !isJoined && !active.error && !active.movedAway;
  const error = activeForThisCall ? active.error : null;
  const movedAway = active.movedAway;
  const leaveCall = active.endCall;
  const [redialLoading, setRedialLoading] = useState(false);

  const otherPartyName = session
    ? session.call.myRole === 'CALLER'
      ? session.call.callee.fullName || 'Đối phương'
      : session.call.caller.fullName || 'Đối phương'
    : 'Đối phương';

  // Expose các action điều khiển cho Mobile WebView (App native bấm nút là Web chạy ngay)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (call) {
      (window as any).__lancareCall = call;
    }

    (window as any).lancareToggleMic = async () => {
      try {
        if (call) {
          if (call.microphone.state.status === 'enabled') {
            await call.microphone.disable();
          } else {
            await call.microphone.enable();
          }
        } else {
          const btn = document.querySelector('[data-testid="mute-mic-button"]') as HTMLButtonElement;
          if (btn) btn.click();
        }
      } catch (e: any) {
        console.warn('lancareToggleMic error:', e);
        try {
          (window as any).ReactNativeWebView?.postMessage(
            JSON.stringify({
              type: 'TOGGLE_ERROR',
              device: 'mic',
              name: e?.name,
              message: e?.message || String(e),
            })
          );
        } catch {}
      }
    };

    (window as any).lancareToggleCam = async () => {
      try {
        if (call) {
          if (call.camera.state.status === 'enabled') {
            await call.camera.disable();
          } else {
            await call.camera.enable();
          }
        } else {
          const btn = document.querySelector('[data-testid="toggle-cam-button"]') as HTMLButtonElement;
          if (btn) btn.click();
        }
      } catch (e: any) {
        console.warn('lancareToggleCam error:', e);
        try {
          (window as any).ReactNativeWebView?.postMessage(
            JSON.stringify({
              type: 'TOGGLE_ERROR',
              device: 'camera',
              name: e?.name,
              message: e?.message || String(e),
            })
          );
        } catch {}
      }
    };

    (window as any).lancareEnableMedia = async () => {
      if (!call) return;
      try {
        await call.camera.enable();
      } catch (e: any) {
        console.warn('lancareEnableMedia camera error:', e);
        try {
          (window as any).ReactNativeWebView?.postMessage(
            JSON.stringify({
              type: 'INIT_MEDIA_ERROR',
              device: 'camera',
              name: e?.name,
              message: e?.message || String(e),
            })
          );
        } catch {}
      }
      try {
        await call.microphone.enable();
      } catch (e: any) {
        console.warn('lancareEnableMedia mic error:', e);
        try {
          (window as any).ReactNativeWebView?.postMessage(
            JSON.stringify({
              type: 'INIT_MEDIA_ERROR',
              device: 'mic',
              name: e?.name,
              message: e?.message || String(e),
            })
          );
        } catch {}
      }
    };

    (window as any).lancareEndCall = async () => {
      try {
        await handleLeave();
      } catch (e) {
        console.warn('lancareEndCall error:', e);
      }
    };
  }, [call]);

  // Khởi tạo session: (1) hash/storage nếu có, (2) window message từ Mobile, (3) token API
  useEffect(() => {
    let cancelled = false;

    // 1. Lắng nghe window message (dành cho Mobile WebView postMessage)
    const handleWindowMessage = (e: any) => {
      try {
        let data = e.data;
        if (typeof data === 'string') {
          try { data = JSON.parse(data); } catch {}
        }
        if (data?.type === 'LANCARE_CALL_SESSION' && data?.session?.stream?.token) {
          if (!cancelled) {
            setSession((prev) => {
              if (prev?.stream?.token === data.session.stream.token) return prev;
              return data.session;
            });
            setLoading(false);
          }
          try {
            sessionStorage.setItem(`lancare_call_session_${callId}`, JSON.stringify(data.session));
          } catch {}
        }
      } catch {}
    };

    window.addEventListener('message', handleWindowMessage);
    document.addEventListener('message', handleWindowMessage as any);

    // 2. Nếu đã có session rồi (từ URL Hash hoặc sessionStorage)
    if (session) {
      setLoading(false);
      return () => {
        cancelled = true;
        window.removeEventListener('message', handleWindowMessage);
        document.removeEventListener('message', handleWindowMessage as any);
      };
    }

    // 3. (Đã bỏ) Không nhận access token qua URL (?token=…): token trên URL lọt vào log máy chủ và lịch sử
    //    trình duyệt. App mobile truyền phiên gọi qua #session / sessionStorage là đủ để vào phòng.

    // 4. Đọc lại session một lần nữa
    const foundSession = resolveInitialSession(callId);
    if (foundSession) {
      if (!cancelled) {
        setSession(foundSession);
        setLoading(false);
      }
      return () => {
        cancelled = true;
        window.removeEventListener('message', handleWindowMessage);
        document.removeEventListener('message', handleWindowMessage as any);
      };
    }

    // 5. Nếu là Mobile app nhưng chưa thấy session, đợi một nhịp cho WebView nạp script thay vì văng ra login
    if (isMobile && !isAuthenticated) {
      const timer = setTimeout(() => {
        if (!cancelled && !session) {
          const reCheck = resolveInitialSession(callId);
          if (reCheck) {
            setSession(reCheck);
          }
          setLoading(false);
        }
      }, 1500);

      return () => {
        cancelled = true;
        clearTimeout(timer);
        window.removeEventListener('message', handleWindowMessage);
        document.removeEventListener('message', handleWindowMessage as any);
      };
    }

    // 6. Không có session cache và cũng chưa đăng nhập web → dừng, báo cần đăng nhập
    if (!isAuthenticated) {
      setLoading(false);
      return () => {
        cancelled = true;
        window.removeEventListener('message', handleWindowMessage);
        document.removeEventListener('message', handleWindowMessage as any);
      };
    }

    // 7. Đã đăng nhập web → gọi joinCall API lấy session
    (async () => {
      try {
        const joinSession = await videoCallApi.joinCall(callId);
        if (!cancelled) {
          setSession(joinSession);
        }
      } catch (err: any) {
        console.error('[VideoCallRoom] Init session failed:', err);
        if (!cancelled) {
          const msg =
            err?.response?.data?.message || err?.message || 'Không thể tham gia cuộc gọi.';
          setInitError(Array.isArray(msg) ? msg.join(', ') : msg);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      window.removeEventListener('message', handleWindowMessage);
      document.removeEventListener('message', handleWindowMessage as any);
    };
  }, [callId, isAuthenticated, isMobile, session]);

  // Vào phòng, nghe sự kiện kết thúc / chuyển máy: do tầng chung (ActiveCallProvider) lo,
  // để vẫn chạy khi màn gọi đang thu nhỏ ở trang khác.

  // Nút Kết thúc: cúp máy; trên Web sẽ hiển thị màn hình tổng kết thời lượng + nút Gọi lại / Quay lại.
  const handleLeave = async () => {
    await leaveCall();
    if (isMobile) return;
  };

  const handleExitRoom = () => {
    active.clearEndedInfo();
    clearCallStorage(callId);
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push(homePathForRole(userRole));
    }
  };

  const handleRedial = async () => {
    const targetOrderId = endedInfo?.orderId || session?.call.orderId;
    if (!targetOrderId) return;
    setRedialLoading(true);
    try {
      const nextSession = await videoCallApi.createCall(targetOrderId);
      active.clearEndedInfo();
      try {
        sessionStorage.setItem(`lancare_call_session_${nextSession.call.id}`, JSON.stringify(nextSession));
      } catch {}
      active.startCall(nextSession);
      router.replace(`/calls/${nextSession.stream.callType}/${nextSession.call.id}`);
    } catch (err: any) {
      setInitError(err?.response?.data?.message || 'Không thể gọi lại lúc này. Vui lòng thử lại sau.');
      active.clearEndedInfo();
    } finally {
      setRedialLoading(false);
    }
  };

  // Nút Thu nhỏ: về màn trước, cuộc gọi vẫn chạy (khung nhỏ góc phải dưới để quay lại).
  // Giống hệt bấm Back của trình duyệt. Mở thẳng link cuộc gọi (không có màn trước) → về trang chủ theo vai.
  const handleMinimize = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push(homePathForRole(userRole));
    }
  };

  // ===== Màn hình kết thúc cuộc gọi (phân biệt rõ lý do + thời lượng + nút Gọi lại / Quay lại) =====
  if (endedInfo && !isMobile) {
    const mins = Math.floor(endedInfo.durationSeconds / 60);
    const secs = endedInfo.durationSeconds % 60;
    const durText = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

    let title = 'Cuộc gọi đã kết thúc';
    let subtitle = `Thời lượng cuộc gọi: ${durText}`;
    let accent = 'bg-[#6027D2]/20 text-[#A78BFA]';

    if (endedInfo.endReason === 'DECLINED') {
      title = `${endedInfo.otherPartyName} đã từ chối`;
      subtitle = 'Đối phương đã từ chối cuộc gọi này.';
      accent = 'bg-rose-500/15 text-rose-400';
    } else if (endedInfo.endReason === 'MISSED') {
      title = 'Không có phản hồi';
      subtitle = `${endedInfo.otherPartyName} không bắt máy. Bạn có thể thử gọi lại.`;
      accent = 'bg-amber-500/15 text-amber-400';
    } else if (endedInfo.endReason === 'DROPPED') {
      title = 'Cuộc gọi bị gián đoạn';
      subtitle = 'Đường truyền bị mất kết nối hẳn. Hãy kiểm tra mạng và gọi lại.';
      accent = 'bg-rose-500/15 text-rose-400';
    } else if (endedInfo.endReason === 'TIMEOUT') {
      title = 'Cuộc gọi đã hết thời lượng';
      subtitle = `Tổng thời lượng: ${durText}. Bạn có thể tạo cuộc gọi mới nếu cần trao đổi thêm.`;
      accent = 'bg-amber-500/15 text-amber-400';
    } else if (endedInfo.endReason === 'COMPLETED') {
      title = `${endedInfo.otherPartyName} đã kết thúc cuộc gọi`;
      subtitle = endedInfo.durationSeconds > 0 ? `Thời lượng cuộc gọi: ${durText}` : 'Cuộc gọi đã kết thúc.';
    }

    return (
      <div className="h-[100dvh] w-full bg-[#0f0e1a] flex items-center justify-center px-6">
        <div className="text-center max-w-md w-full bg-white/[0.04] border border-white/10 rounded-3xl p-8 backdrop-blur-xl">
          <div className={`w-16 h-16 rounded-full ${accent} flex items-center justify-center mx-auto mb-5`}>
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
            </svg>
          </div>
          <h2 className="text-white text-xl font-bold mb-2">{title}</h2>
          <p className="text-white/60 text-sm mb-6">{subtitle}</p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={handleExitRoom}
              className="px-5 py-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-sm font-medium transition-colors cursor-pointer"
            >
              Quay lại
            </button>
            <button
              type="button"
              disabled={redialLoading}
              onClick={() => void handleRedial()}
              className="px-6 py-2.5 rounded-full bg-gradient-to-r from-[#6027D2] to-[#8B5CF6] hover:opacity-90 disabled:opacity-50 text-white text-sm font-semibold transition-all shadow-lg shadow-[#6027D2]/30 cursor-pointer"
            >
              {redialLoading ? 'Đang gọi lại...' : 'Gọi lại'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ===== Loading state (Đang chuẩn bị camera/mic & kết nối phòng gọi) =====
  if (!isJoined && (loading || isJoining)) {
    return (
      <div className="h-[100dvh] w-full bg-[#0f0e1a] flex items-center justify-center px-6">
        <div className="text-center max-w-sm">
          <div className="relative w-20 h-20 mx-auto mb-6">
            <div className="absolute inset-0 rounded-full border-4 border-[#6027D2]/20" />
            <div className="absolute inset-0 rounded-full border-4 border-t-[#6027D2] animate-spin" />
            <div className="absolute inset-3 rounded-full bg-gradient-to-br from-[#6027D2] to-[#8B5CF6] flex items-center justify-center">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
                <polygon points="23 7 16 12 23 17 23 7" />
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
              </svg>
            </div>
          </div>
          <h2 className="text-white text-lg font-semibold mb-2">
            Đang khởi tạo camera/mic & kết nối...
          </h2>
          <p className="text-white/60 text-sm">
            {session?.call.caller.fullName
              ? `Cuộc gọi với ${otherPartyName}`
              : 'Vui lòng đợi trong giây lát'}
          </p>
          {!isMobile && (
            <p className="text-white/40 text-xs mt-3 leading-relaxed">
              Nếu trình duyệt hiển thị hộp thoại xin quyền Camera/Micro, hãy bấm <b>&ldquo;Cho phép&rdquo;</b>.
            </p>
          )}
        </div>
      </div>
    );
  }

  // ===== Not authenticated (chỉ hiện khi đã load xong và chắc chắn không có session) =====
  if (!isAuthenticated && !session) {
    return (
      <div className="h-screen w-screen bg-[#0f0e1a] flex items-center justify-center">
        <div className="text-center max-w-md px-6">
          <div className="w-20 h-20 rounded-full bg-[#6027D2]/20 flex items-center justify-center mx-auto mb-6">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#A78BFA" strokeWidth="2">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </div>
          <h2 className="text-white text-lg font-semibold mb-2">Yêu cầu đăng nhập</h2>
          <p className="text-white/50 text-sm mb-6">
            Bạn cần đăng nhập tài khoản LanCare Hub để tham gia vào cuộc gọi này.
          </p>
          <button
            onClick={() => {
              const redirectPath =
                typeof window !== 'undefined'
                  ? window.location.pathname
                  : `/calls/${callType}/${callId}`;
              router.push(`/auth/login?redirect=${encodeURIComponent(redirectPath)}`);
            }}
            className="px-6 py-2.5 rounded-full bg-gradient-to-r from-[#6027D2] to-[#8B5CF6] hover:opacity-90 text-white text-sm font-medium transition-all shadow-lg shadow-[#6027D2]/30 cursor-pointer"
          >
            Đăng nhập để tham gia
          </button>
        </div>
      </div>
    );
  }

  // ===== Cuộc gọi đã chuyển sang thiết bị khác =====
  if (movedAway) {
    return (
      <div className="h-screen w-screen bg-[#0f0e1a] flex items-center justify-center">
        <div className="text-center max-w-md px-6">
          <div className="w-20 h-20 rounded-full bg-[#6027D2]/20 flex items-center justify-center mx-auto mb-6">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#A78BFA" strokeWidth="2">
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
              <line x1="8" y1="21" x2="16" y2="21" />
              <line x1="12" y1="17" x2="12" y2="21" />
            </svg>
          </div>
          <h2 className="text-white text-lg font-semibold mb-2">Cuộc gọi đã chuyển sang thiết bị khác</h2>
          <p className="text-white/50 text-sm mb-6">
            Bạn đã tham gia cuộc gọi này từ một thiết bị hoặc tab khác.
          </p>
          <button
            onClick={() => router.back()}
            className="px-6 py-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-sm font-medium transition-colors"
          >
            Quay lại
          </button>
        </div>
      </div>
    );
  }

  // ===== Error state =====
  const displayError = initError || error;
  if (displayError) {
    const isNetworkTimeout = /timeout|mạng|network|không thể kết nối/i.test(displayError);
    return (
      <div className="h-[100dvh] w-full bg-[#0f0e1a] flex items-center justify-center px-6">
        <div className="text-center max-w-md w-full bg-white/[0.04] border border-white/10 rounded-3xl p-8">
          <div className="w-16 h-16 rounded-full bg-red-500/15 flex items-center justify-center mx-auto mb-5">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="15" y1="9" x2="9" y2="15" />
              <line x1="9" y1="15" x2="15" y2="15" />
            </svg>
          </div>
          <h2 className="text-white text-lg font-semibold mb-2">
            {isNetworkTimeout ? 'Không thể kết nối' : 'Không thể tham gia cuộc gọi'}
          </h2>
          <p className="text-white/60 text-sm mb-2">{displayError}</p>
          {isNetworkTimeout && (
            <p className="text-white/40 text-xs mb-6">
              Vui lòng kiểm tra kết nối Wi-Fi / 4G của bạn rồi bấm Thử lại.
            </p>
          )}
          <div className="flex items-center justify-center gap-3 mt-5">
            <button
              type="button"
              onClick={handleExitRoom}
              className="px-5 py-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-sm font-medium transition-colors cursor-pointer"
            >
              Quay lại
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-6 py-2.5 rounded-full bg-gradient-to-r from-[#6027D2] to-[#8B5CF6] hover:opacity-90 text-white text-sm font-semibold transition-all cursor-pointer"
            >
              Thử lại
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ===== Call not ready =====
  if (!client || !call) {
    return (
      <div className="h-screen w-screen bg-[#0f0e1a] flex items-center justify-center">
        <p className="text-white/50 text-sm">Đang khởi tạo...</p>
      </div>
    );
  }

  // ===== Main call UI =====
  return (
    <StreamVideo client={client}>
      <StreamCall call={call}>
        <StreamTheme className="h-screen w-screen flex flex-col bg-[#0f0e1a] overflow-hidden">
          {/* Tiếng đối phương phát ở tầng chung (ActiveCallProvider) cho cả web lẫn Mobile WebView. */}

          {/* Header với đồng hồ đồng bộ chuẩn Google Meet (ẩn trên Mobile WebView vì Mobile đã có header native) */}
          {!isMobile && <CallTopBar session={session} callId={callId} />}

          {/* Lớp phủ trạng thái mạng yếu, kết nối lại, đối phương mất kết nối và thiết bị camera/mic */}
          <CallNetworkOverlay otherPartyName={otherPartyName} isMobile={isMobile} />

          {/* Participant grid */}
          <ParticipantGrid />

          {/* Bottom controls (ẩn trên Mobile WebView vì Mobile đã có thanh control native) */}
          {!isMobile && <CallControls onLeave={handleLeave} onMinimize={handleMinimize} />}
        </StreamTheme>
      </StreamCall>
    </StreamVideo>
  );
}

// ===== Call Header Component =====

function CallTopBar({
  session,
  callId,
}: {
  session: VideoCallSessionResponseDto | null;
  callId: string;
}) {
  const { useParticipants } = useCallStateHooks();
  const participants = useParticipants();

  const [copied, setCopied] = useState(false);
  const [duration, setDuration] = useState(0);

  // Đếm số người thực sự trong phòng (lọc theo userId)
  const uniqueCount = useMemo(() => {
    const ids = new Set(participants.map((p) => p.userId));
    return ids.size;
  }, [participants]);

  const hasTwoOrMore = uniqueCount >= 2;

  // Timer đồng bộ chuẩn Google Meet:
  // - Khi < 2 người: chưa đếm cuộc gọi, hiển thị "Chờ đối phương"
  // - Khi >= 2 người: cuộc gọi thực sự bắt đầu, cả 2 bên cùng đếm từ 00:00!
  useEffect(() => {
    if (!hasTwoOrMore) return;

    const storageKey = `lancare_call_started_${callId}`;
    let startTime = Number(sessionStorage.getItem(storageKey));
    if (!startTime || isNaN(startTime)) {
      startTime = Date.now();
      sessionStorage.setItem(storageKey, String(startTime));
    }

    const tick = () => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      setDuration(elapsed > 0 ? elapsed : 0);
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [hasTwoOrMore, callId]);

  const formattedDuration = useMemo(() => {
    const mins = Math.floor(duration / 60);
    const secs = duration % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }, [duration]);

  const handleCopyLink = () => {
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  // Tên người đối diện
  const otherPartyName = session
    ? session.call.myRole === 'CALLER'
      ? session.call.callee.fullName
      : session.call.caller.fullName
    : null;

  return (
    <div className="shrink-0 flex items-center justify-between px-5 py-3 bg-[#0f0e1a]/80 backdrop-blur-xl border-b border-white/5">
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#6027D2] to-[#8B5CF6] flex items-center justify-center shadow-md shadow-[#6027D2]/25">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5">
            <polygon points="23 7 16 12 23 17 23 7" />
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
          </svg>
        </div>
        <div>
          <h1 className="text-white text-sm font-semibold leading-tight">
            {otherPartyName
              ? `Cuộc gọi với ${otherPartyName}`
              : 'Cuộc gọi Video'}
          </h1>
          {session?.call.orderId && (
            <p className="text-white/40 text-xs">
              Đơn hàng #{session.call.orderId.slice(0, 8)}...
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        {/* Sao chép link mời */}
        <button
          onClick={handleCopyLink}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 active:bg-white/20 text-white text-xs font-medium transition-all border border-white/10 cursor-pointer shadow-sm"
          title="Sao chép liên kết phòng gọi để mời khách hàng tham gia"
        >
          {copied ? (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <span className="text-green-400 font-semibold">Đã chép link!</span>
            </>
          ) : (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              <span>Sao chép link gọi</span>
            </>
          )}
        </button>

        {/* Trạng thái cuộc gọi & Thời lượng */}
        {hasTwoOrMore ? (
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-white/5 border border-white/5">
            <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
            <span className="text-white/70 text-xs font-mono tabular-nums">
              {formattedDuration}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-amber-500/10 border border-amber-500/20">
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
            <span className="text-amber-300 text-xs font-medium">
              {session?.call.myRole === 'CALLER' && otherPartyName
                ? `Đang gọi ${otherPartyName}...`
                : 'Đang kết nối...'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
