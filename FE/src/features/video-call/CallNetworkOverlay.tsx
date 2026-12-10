'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CallingState,
  SfuModels,
  useCallStateHooks,
} from '@stream-io/video-react-sdk';

interface CallNetworkOverlayProps {
  otherPartyName: string;
  isMobile: boolean;
}

const isWeakQuality = (quality?: SfuModels.ConnectionQuality) =>
  quality === SfuModels.ConnectionQuality.POOR;

/**
 * Lớp phủ thông báo trạng thái mạng, kết nối lại và thiết bị camera/mic trong cuộc gọi:
 * - Mạng yếu (của mình / của đối phương)
 * - Đang kết nối lại (overlay giữ khung hình cuối + đếm ngược timeout)
 * - Đã khôi phục kết nối (toast ngắn tự ẩn sau 3 giây)
 * - Đối phương mất kết nối (đang chờ họ quay lại)
 * - Không tìm thấy camera/mic hoặc trình duyệt từ chối quyền (trên Web)
 */
export default function CallNetworkOverlay({
  otherPartyName,
  isMobile,
}: CallNetworkOverlayProps) {
  const {
    useCallCallingState,
    useParticipants,
    useLocalParticipant,
    useCameraState,
    useMicrophoneState,
  } = useCallStateHooks();

  const callingState = useCallCallingState();
  const participants = useParticipants();
  const localParticipant = useLocalParticipant();
  const { status: camStatus } = useCameraState();
  const { status: micStatus } = useMicrophoneState();

  const [reconnectedToast, setReconnectedToast] = useState(false);
  const [reconnectCountdown, setReconnectCountdown] = useState(30);
  const prevCallingStateRef = useRef<CallingState>(callingState);

  // Theo dõi xem đã từng có đối phương trong phòng chưa → phân biệt "đang chờ nghe máy" vs "đối phương mất kết nối"
  const [everHadRemote, setEverHadRemote] = useState(false);

  // Kiểm tra thiết bị & quyền trên trình duyệt Web
  const [deviceWarning, setDeviceWarning] = useState<'NO_DEVICE' | 'PERMISSION_DENIED' | null>(null);

  const remoteParticipants = useMemo(() => {
    const localId = localParticipant?.userId;
    return participants.filter((p) => !p.isLocalParticipant && p.userId !== localId);
  }, [participants, localParticipant?.userId]);

  useEffect(() => {
    if (remoteParticipants.length > 0 && !everHadRemote) {
      setEverHadRemote(true);
      if (isMobile && typeof window !== 'undefined') {
        try {
          (window as any).ReactNativeWebView?.postMessage(
            JSON.stringify({ type: 'REMOTE_JOINED' }),
          );
        } catch {
          // ignore
        }
      }
    }
  }, [remoteParticipants.length, everHadRemote, isMobile]);

  // Phát hiện chuyển đổi RECONNECTING -> JOINED để hiện toast "Đã khôi phục kết nối"
  useEffect(() => {
    const prev = prevCallingStateRef.current;
    prevCallingStateRef.current = callingState;

    if (
      (prev === CallingState.RECONNECTING || prev === CallingState.OFFLINE) &&
      callingState === CallingState.JOINED
    ) {
      setReconnectedToast(true);
      const t = setTimeout(() => setReconnectedToast(false), 3000);
      return () => clearTimeout(t);
    }
  }, [callingState]);

  // Đếm ngược khi đang kết nối lại
  const isReconnecting =
    callingState === CallingState.RECONNECTING ||
    callingState === CallingState.OFFLINE;

  useEffect(() => {
    if (!isReconnecting) {
      setReconnectCountdown(30);
      return;
    }
    const timer = setInterval(() => {
      setReconnectCountdown((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [isReconnecting]);

  // Kiểm tra thiết bị camera/mic trên Web (không chạy trong Mobile WebView vì app native đã xử lý quyền)
  const checkDevices = useCallback(async () => {
    if (isMobile || typeof navigator === 'undefined' || !navigator.mediaDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const hasCam = devices.some((d) => d.kind === 'videoinput');
      const hasMic = devices.some((d) => d.kind === 'audioinput');
      if (!hasCam && !hasMic) {
        setDeviceWarning('NO_DEVICE');
        return;
      }

      // Kiểm tra trạng thái quyền (nếu trình duyệt hỗ trợ Permissions API)
      if (navigator.permissions?.query) {
        try {
          const [camPerm, micPerm] = await Promise.all([
            navigator.permissions.query({ name: 'camera' as PermissionName }).catch(() => null),
            navigator.permissions.query({ name: 'microphone' as PermissionName }).catch(() => null),
          ]);
          if (camPerm?.state === 'denied' || micPerm?.state === 'denied') {
            setDeviceWarning('PERMISSION_DENIED');
            return;
          }
        } catch {
          // Safari/Firefox có thể không hỗ trợ query camera/microphone
        }
      }
      setDeviceWarning(null);
    } catch {
      // Bỏ qua lỗi enumerateDevices
    }
  }, [isMobile]);

  useEffect(() => {
    void checkDevices();
  }, [checkDevices, camStatus, micStatus]);

  const localWeak = isWeakQuality(localParticipant?.connectionQuality);
  const weakRemote = remoteParticipants.find((p) => isWeakQuality(p.connectionQuality));
  const remoteDisconnected =
    everHadRemote &&
    remoteParticipants.length === 0 &&
    callingState === CallingState.JOINED;

  return (
    <>
      {/* Stack banner phía trên màn hình gọi */}
      <div className="pointer-events-none fixed top-16 left-0 right-0 z-40 flex flex-col items-center gap-2 px-4">
        {reconnectedToast && (
          <div className="pointer-events-auto flex items-center gap-2 px-4 py-2 rounded-full bg-emerald-600/95 text-white text-xs font-semibold shadow-lg backdrop-blur-md">
            <span className="w-2 h-2 rounded-full bg-white" />
            <span>Đã khôi phục kết nối</span>
          </div>
        )}

        {!isReconnecting && localWeak && (
          <div className="pointer-events-auto flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500/95 text-white text-xs font-semibold shadow-lg backdrop-blur-md">
            <span>Kết nối của bạn không ổn định</span>
          </div>
        )}

        {!isReconnecting && !localWeak && weakRemote && (
          <div className="pointer-events-auto flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500/90 text-white text-xs font-semibold shadow-lg backdrop-blur-md">
            <span>Kết nối của {weakRemote.name || otherPartyName} không ổn định</span>
          </div>
        )}

        {!isReconnecting && remoteDisconnected && (
          <div className="pointer-events-auto flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1E1B2E]/95 border border-amber-400/40 text-amber-200 text-xs font-medium shadow-lg backdrop-blur-md">
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
            <span>{otherPartyName} đã mất kết nối, đang chờ họ quay lại...</span>
          </div>
        )}

        {!isMobile && deviceWarning === 'PERMISSION_DENIED' && (
          <div className="pointer-events-auto max-w-md flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-rose-950/95 border border-rose-400/40 text-rose-100 text-xs shadow-lg backdrop-blur-md">
            <span>
              Trình duyệt đang chặn quyền Camera/Micro. Bấm biểu tượng ổ khóa trên thanh địa chỉ → chọn{' '}
              <b>Cho phép</b> rồi tải lại trang.
            </span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="shrink-0 px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white font-semibold cursor-pointer"
            >
              Tải lại
            </button>
          </div>
        )}

        {!isMobile && deviceWarning === 'NO_DEVICE' && (
          <div className="pointer-events-auto max-w-md flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-amber-950/95 border border-amber-400/40 text-amber-100 text-xs shadow-lg backdrop-blur-md">
            <span>Không tìm thấy camera/mic trên thiết bị này. Hãy kiểm tra kết nối hoặc chọn thiết bị khác.</span>
            <button
              type="button"
              onClick={() => void checkDevices()}
              className="shrink-0 px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white font-semibold cursor-pointer"
            >
              Kiểm tra lại
            </button>
          </div>
        )}
      </div>

      {/* Overlay "Đang kết nối lại..." giữ nguyên khung hình cuối bên dưới */}
      {isReconnecting && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center px-4">
          <div className="bg-[#1a1829]/95 border border-white/15 rounded-2xl px-6 py-5 text-center max-w-xs w-full shadow-2xl">
            <div className="w-10 h-10 mx-auto mb-3 rounded-full border-3 border-amber-400/25 border-t-amber-400 animate-spin" />
            <p className="text-white text-sm font-semibold">Đang kết nối lại...</p>
            <p className="text-white/60 text-xs mt-1">
              {reconnectCountdown > 0
                ? `Đang thử khôi phục đường truyền (${reconnectCountdown}s)`
                : 'Kết nối chậm, vui lòng kiểm tra lại mạng của bạn'}
            </p>
          </div>
        </div>
      )}
    </>
  );
}
