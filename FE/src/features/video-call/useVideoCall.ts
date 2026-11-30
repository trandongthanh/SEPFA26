'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { StreamVideoClient, Call } from '@stream-io/video-react-sdk';
import { videoCallApi, type VideoCallSessionResponseDto } from '@/lib/video-call.api';

interface UseVideoCallOptions {
  /** Session đã có sẵn (người nhận bấm nghe từ IncomingCallModal, hoặc người gọi vừa tạo) */
  session: VideoCallSessionResponseDto | null;
  /** Callback khi cuộc gọi kết thúc (đối phương cúp / bị hệ thống đóng) */
  onCallEnded?: () => void;
  /**
   * Trang đang chạy trong WebView của app mobile. App tự báo BE kết thúc bằng phiên đăng nhập của app
   * (VideoCallScreen handleEndCall), nên web KHÔNG gọi POST /end — web trong WebView không đăng nhập.
   */
  embedded?: boolean;
}

interface UseVideoCallReturn {
  client: StreamVideoClient | null;
  call: Call | null;
  isJoining: boolean;
  isJoined: boolean;
  error: string | null;
  /** Kết nối vào phòng gọi GetStream bằng stream credentials từ BE */
  joinCall: () => Promise<void>;
  /** Cúp máy — báo BE kết thúc cuộc gọi */
  leaveCall: () => Promise<void>;
  /**
   * Chỉ rời phòng GetStream, KHÔNG báo BE end (cuộc gọi đã kết thúc / chuyển thiết bị).
   * Trả về false nếu đã rời trước đó (vd: chính mình vừa bấm Kết thúc).
   */
  disconnect: () => Promise<boolean>;
}

/**
 * Custom hook quản lý lifecycle video call.
 *
 * Luồng mới (khớp bản chốt BE §5.1):
 * 1. Không gọi /token riêng — BE trả stream credentials kèm theo khi create hoặc join.
 * 2. Dùng apiKey, callType, callId, token, userId từ session.stream để kết nối GetStream.
 * 3. Kết thúc cuộc gọi qua POST /video-calls/:id/end (không phải /leave).
 */
export function useVideoCall({
  session,
  onCallEnded,
  embedded = false,
}: UseVideoCallOptions): UseVideoCallReturn {
  const [client, setClient] = useState<StreamVideoClient | null>(null);
  const [call, setCall] = useState<Call | null>(null);
  const [isJoining, setIsJoining] = useState(false);
  const [isJoined, setIsJoined] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clientRef = useRef<StreamVideoClient | null>(null);
  const callRef = useRef<Call | null>(null);
  const hasLeftRef = useRef(false);
  // Đang vào phòng: chặn gọi joinCall lần 2 song song (React StrictMode chạy effect 2 lần ở dev →
  // trước đây vào phòng 2 lần, sinh 2 phiên GetStream, phiên thừa không bao giờ được dọn).
  const joiningRef = useRef(false);
  const onCallEndedRef = useRef(onCallEnded);
  // Bản mới nhất của mã cuộc gọi / chế độ app — cleanup lúc rời trang chỉ chạy 1 lần nên đọc qua ref.
  const callIdRef = useRef<string | null>(session?.call?.id ?? null);
  const embeddedRef = useRef(embedded);

  useEffect(() => {
    onCallEndedRef.current = onCallEnded;
  }, [onCallEnded]);

  useEffect(() => {
    callIdRef.current = session?.call?.id ?? null;
    embeddedRef.current = embedded;
  }, [session, embedded]);

  const joinCall = useCallback(async () => {
    if (!session) {
      setError('Không có thông tin phiên cuộc gọi.');
      return;
    }
    if (joiningRef.current || callRef.current) return;

    const { stream } = session;
    if (!stream.apiKey || !stream.callId || !stream.token || !stream.userId) {
      setError('Thông tin kết nối GetStream không đầy đủ.');
      return;
    }

    joiningRef.current = true;
    setIsJoining(true);
    setError(null);
    hasLeftRef.current = false;

    try {
      // 1) Khởi tạo client bằng thông tin BE cung cấp (apiKey + token + userId)
      const streamClient = StreamVideoClient.getOrCreateInstance({
        apiKey: stream.apiKey,
        user: { id: stream.userId },
        token: stream.token,
      });
      clientRef.current = streamClient;
      setClient(streamClient);

      // 2) Tạo Call instance với callType và callId từ BE
      const streamCall = streamClient.call(stream.callType, stream.callId);
      callRef.current = streamCall;
      setCall(streamCall);
      if (typeof window !== 'undefined') {
        (window as any).__lancareCall = streamCall;
      }

      // 3) Lắng nghe sự kiện call.ended từ GetStream (bên kia cúp hoặc hệ thống đóng)
      const handleCallEnded = () => {
        if (!hasLeftRef.current) {
          console.log('[useVideoCall] call.ended — cuộc gọi đã kết thúc');
          onCallEndedRef.current?.();
        }
      };
      streamCall.on('call.ended', handleCallEnded);

      // 4) Tham gia phòng — create: false vì BE đã tạo cuộc gọi trên GetStream
      // Cho phép timeout 4s: nếu join() bị nghẽn (do WebView xin quyền media ngầm), vẫn chuyển UI vào phòng gọi!
      try {
        await Promise.race([
          streamCall.join({ create: false }),
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      } catch (joinErr) {
        console.warn('[useVideoCall] join call warning:', joinErr);
      }

      // Đã rời trang / kết thúc trong lúc đang vào phòng → không bật camera/mic nữa.
      if (hasLeftRef.current || callRef.current !== streamCall) return;

      setIsJoined(true);
      setIsJoining(false);

      // Tự động bật camera và microphone trong nền — không bao giờ chặn màn hình phòng gọi
      (async () => {
        try {
          await streamCall.camera.enable();
        } catch (camErr: any) {
          console.warn('[useVideoCall] Enable camera failed:', camErr);
          try {
            (window as any).ReactNativeWebView?.postMessage(
              JSON.stringify({
                type: 'INIT_MEDIA_ERROR',
                device: 'camera',
                name: camErr?.name,
                message: camErr?.message || String(camErr),
              })
            );
          } catch {}
        }

        try {
          await streamCall.microphone.enable();
        } catch (micErr: any) {
          console.warn('[useVideoCall] Enable mic failed:', micErr);
          try {
            (window as any).ReactNativeWebView?.postMessage(
              JSON.stringify({
                type: 'INIT_MEDIA_ERROR',
                device: 'mic',
                name: micErr?.name,
                message: micErr?.message || String(micErr),
              })
            );
          } catch {}
        }
      })();
    } catch (err: any) {
      console.error('[useVideoCall] Tham gia cuộc gọi thất bại:', err);
      setError(
        err?.response?.data?.message || err?.message || 'Không thể tham gia cuộc gọi.',
      );

      if (callRef.current) {
        try {
          await callRef.current.leave();
        } catch {
          /* ignore */
        }
        callRef.current = null;
        setCall(null);
      }
    } finally {
      joiningRef.current = false;
      setIsJoining(false);
    }
  }, [session]);

  /** Rời phòng GetStream + disconnect client (dùng chung cho leaveCall và disconnect) */
  const teardown = useCallback(async () => {
    if (callRef.current) {
      try {
        await callRef.current.leave();
      } catch {
        /* ignore */
      }
      callRef.current = null;
      setCall(null);
    }

    if (clientRef.current) {
      try {
        await clientRef.current.disconnectUser();
      } catch {
        /* ignore */
      }
      clientRef.current = null;
      setClient(null);
    }

    setIsJoined(false);
  }, []);

  const leaveCall = useCallback(async () => {
    if (hasLeftRef.current) return;
    hasLeftRef.current = true;

    // Báo BE kết thúc cuộc gọi: POST /video-calls/:id/end (trong app mobile thì app tự báo)
    if (session?.call.id && !embedded) {
      videoCallApi.endCall(session.call.id).catch(() => {
        /* ignore — fire-and-forget */
      });
    }

    await teardown();
  }, [session?.call.id, embedded, teardown]);

  const disconnect = useCallback(async () => {
    if (hasLeftRef.current) return false;
    hasLeftRef.current = true;
    await teardown();
    return true;
  }, [teardown]);

  // Rời trang phòng gọi (nút Back của trình duyệt, bấm menu khác…) mà chưa bấm Kết thúc → coi như cúp máy:
  // rời phòng GetStream (tắt camera/mic, đối phương thấy mình rời) và báo BE kết thúc.
  // Trước đây chỉ dọn khi đã bấm Kết thúc → camera/mic vẫn bật, đối phương vẫn thấy mình, BE không biết.
  // React StrictMode (dev) gỡ rồi gắn lại component ngay sau lần đầu, lúc cuộc gọi đã bắt đầu kết nối →
  // hoãn 1 nhịp: được gắn lại ngay thì KHÔNG phải rời trang thật, bỏ qua (nếu không sẽ tự cúp máy lúc vừa vào).
  // Đóng tab / tải lại trang không chạy cleanup: BE tự đóng cuộc gọi sau thời gian chờ thiếu người.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setTimeout(() => {
        if (mountedRef.current) return;
        const currentCall = callRef.current;
        const currentClient = clientRef.current;
        if (!currentCall && !currentClient) return;
        if (!hasLeftRef.current) {
          hasLeftRef.current = true;
          const callId = callIdRef.current;
          if (callId && !embeddedRef.current) {
            videoCallApi.endCall(callId).catch(() => {
              /* ignore — fire-and-forget */
            });
          }
        }
        callRef.current = null;
        clientRef.current = null;
        if (currentCall) currentCall.leave().catch(() => {});
        if (currentClient) currentClient.disconnectUser().catch(() => {});
      }, 0);
    };
  }, []);

  return { client, call, isJoining, isJoined, error, joinCall, leaveCall, disconnect };
}
