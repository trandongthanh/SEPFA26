'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { App } from 'antd';
import {
  ParticipantView,
  ParticipantsAudio,
  StreamCall,
  StreamVideo,
  hasVideo,
  useCallStateHooks,
  type StreamVideoClient,
  type Call,
} from '@stream-io/video-react-sdk';
import { useVideoCall } from './useVideoCall';
import {
  VIDEO_CALL_ENDED_EVENT,
  VIDEO_CALL_MOVED_EVENT,
  type VideoCallEndReason,
  type VideoCallEndedPayload,
  type VideoCallMovedPayload,
  type VideoCallSessionResponseDto,
} from '@/lib/video-call.api';
import { isEmbeddedInApp } from '@/lib/embedded';

/**
 * Một cuộc gọi video cho CẢ web, sống qua mọi lần chuyển trang.
 * - Trang /calls/[type]/[id] chỉ là màn "phóng to" của cuộc gọi đang chạy.
 * - Rời trang gọi (nút "Thu nhỏ" hoặc Back của trình duyệt) KHÔNG cúp máy: camera, mic vẫn chạy,
 *   tiếng đối phương vẫn phát; ở các trang khác hiện khung nhỏ góc phải dưới để quay lại / cúp máy.
 * - Chỉ nút Kết thúc mới cúp máy. Đối phương cúp / hết giờ / chuyển máy thì tự dọn.
 * - Tải lại trang hoặc đóng tab vẫn mất kết nối như trước (BE tự đóng sau thời gian chờ thiếu người).
 */

export interface CallEndedInfo {
  callId: string;
  orderId: string;
  otherPartyName: string;
  endReason: VideoCallEndReason | 'LOCAL_HANGUP';
  durationSeconds: number;
}

interface ActiveCallContextValue {
  session: VideoCallSessionResponseDto | null;
  client: StreamVideoClient | null;
  call: Call | null;
  isJoining: boolean;
  isJoined: boolean;
  error: string | null;
  movedAway: boolean;
  embedded: boolean;
  endedInfo: CallEndedInfo | null;
  /** Đường dẫn màn gọi đầy đủ của cuộc gọi đang chạy. */
  roomPath: string | null;
  /** Bắt đầu / tiếp tục cuộc gọi. Cùng mã cuộc gọi đang chạy thì giữ nguyên (không vào phòng lại). */
  startCall: (session: VideoCallSessionResponseDto) => void;
  /** Cúp máy (nút Kết thúc). */
  endCall: () => Promise<void>;
  /** Xoá màn hình tổng kết sau khi rời trang gọi. */
  clearEndedInfo: () => void;
}

const ActiveCallContext = createContext<ActiveCallContextValue | null>(null);

export function useActiveCall(): ActiveCallContextValue {
  const ctx = useContext(ActiveCallContext);
  if (!ctx) throw new Error('useActiveCall phải nằm trong ActiveCallProvider');
  return ctx;
}

export function clearCallStorage(callId: string) {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(`lancare_call_started_${callId}`);
  sessionStorage.removeItem(`lancare_call_session_${callId}`);
}

const isCallPage = (pathname: string | null) => !!pathname && pathname.startsWith('/calls/');

function readCallDurationSeconds(callId: string): number {
  if (typeof window === 'undefined') return 0;
  const raw = Number(sessionStorage.getItem(`lancare_call_started_${callId}`));
  if (!raw || Number.isNaN(raw)) return 0;
  return Math.max(0, Math.floor((Date.now() - raw) / 1000));
}

function getOtherPartyName(s: VideoCallSessionResponseDto | null): string {
  if (!s) return 'Đối phương';
  return s.call.myRole === 'CALLER'
    ? s.call.callee.fullName || 'Đối phương'
    : s.call.caller.fullName || 'Đối phương';
}

function endedToastMessage(reason: VideoCallEndReason | undefined, otherName: string): string {
  switch (reason) {
    case 'DECLINED':
      return `${otherName} đã từ chối cuộc gọi.`;
    case 'MISSED':
      return `${otherName} không bắt máy.`;
    case 'DROPPED':
      return 'Cuộc gọi bị gián đoạn do mất kết nối.';
    case 'TIMEOUT':
      return 'Cuộc gọi đã hết thời lượng cho phép.';
    case 'CANCELLED':
      return 'Cuộc gọi đã bị hủy.';
    default:
      return `${otherName} đã kết thúc cuộc gọi.`;
  }
}

export default function ActiveCallProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { message } = App.useApp();
  const embedded = useMemo(() => isEmbeddedInApp(), []);

  const [session, setSession] = useState<VideoCallSessionResponseDto | null>(null);
  const [movedAway, setMovedAway] = useState(false);
  const [endedInfo, setEndedInfo] = useState<CallEndedInfo | null>(null);
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  // Cuộc gọi kết thúc không phải do mình bấm (đối phương cúp, từ chối, không bắt máy, mất mạng, hết giờ).
  const handleEndedByOther = useCallback(
    (reason?: VideoCallEndReason) => {
      const current = sessionRef.current;
      const durationSeconds = current ? readCallDurationSeconds(current.call.id) : 0;
      const otherName = getOtherPartyName(current);
      if (current) clearCallStorage(current.call.id);
      setSession(null);

      if (embedded) {
        // Trong WebView của app: KHÔNG tự điều hướng — báo app đóng màn gọi kèm endReason.
        try {
          (window as any).ReactNativeWebView?.postMessage(
            JSON.stringify({
              type: 'CALL_ENDED',
              callId: current?.call.id ?? null,
              endReason: reason ?? 'COMPLETED',
              durationSeconds,
            }),
          );
        } catch {
          // ignore
        }
        return;
      }

      if (isCallPage(pathnameRef.current) && current) {
        setEndedInfo({
          callId: current.call.id,
          orderId: current.call.orderId,
          otherPartyName: otherName,
          endReason: reason ?? 'COMPLETED',
          durationSeconds,
        });
      } else {
        message.info(endedToastMessage(reason, otherName));
      }
    },
    [message, embedded],
  );

  const { client, call, isJoining, isJoined, error, joinCall, leaveCall, disconnect } = useVideoCall({
    session,
    onCallEnded: () => {
      void disconnectRef.current().then(() => handleEndedByOther());
    },
    embedded,
  });
  const disconnectRef = useRef(disconnect);
  disconnectRef.current = disconnect;

  // Có phiên → vào phòng GetStream (chỉ 1 lần, lỗi thì dừng — không thử lại vô hạn).
  useEffect(() => {
    if (session && !isJoined && !isJoining && !error && !movedAway) {
      void joinCall();
    }
  }, [session, isJoined, isJoining, error, movedAway, joinCall]);

  // Sự kiện socket của cuộc gọi hiện tại (useIncomingCall phát lại qua window event) — nghe ở tầng chung
  // để vẫn xử lý được khi đang thu nhỏ ở trang khác.
  useEffect(() => {
    const currentCallId = session?.call.id;
    if (!currentCallId) return;

    const handleMoved = (e: Event) => {
      const data = (e as CustomEvent<VideoCallMovedPayload>).detail;
      if (data.callId !== currentCallId || data.deviceSessionId === session?.deviceSessionId) return;
      clearCallStorage(currentCallId);
      void disconnect().then(() => {
        setMovedAway(true);
        if (!isCallPage(pathnameRef.current)) {
          setSession(null);
          message.info('Cuộc gọi đã chuyển sang thiết bị khác của bạn.');
        }
      });
    };
    const handleEnded = (e: Event) => {
      const data = (e as CustomEvent<VideoCallEndedPayload>).detail;
      if (data.callId !== currentCallId) return;
      void disconnect().then((didLeave) => {
        if (didLeave) handleEndedByOther(data.endReason);
      });
    };
    window.addEventListener(VIDEO_CALL_MOVED_EVENT, handleMoved);
    window.addEventListener(VIDEO_CALL_ENDED_EVENT, handleEnded);
    return () => {
      window.removeEventListener(VIDEO_CALL_MOVED_EVENT, handleMoved);
      window.removeEventListener(VIDEO_CALL_ENDED_EVENT, handleEnded);
    };
  }, [session, disconnect, handleEndedByOther, message]);

  const startCall = useCallback(
    (next: VideoCallSessionResponseDto) => {
      const current = sessionRef.current;
      if (current?.call.id === next.call.id) return; // đang chạy đúng cuộc này → quay lại màn gọi, không vào lại
      setMovedAway(false);
      setEndedInfo(null);
      if (current) {
        // Hiếm: đang ở cuộc khác mà nhận cuộc mới → rời phòng cũ rồi mới vào phòng mới.
        void disconnect().then(() => setSession(next));
        return;
      }
      setSession(next);
    },
    [disconnect],
  );

  const endCall = useCallback(async () => {
    const current = sessionRef.current;
    const durationSeconds = current ? readCallDurationSeconds(current.call.id) : 0;
    const otherName = getOtherPartyName(current);
    await leaveCall();
    if (current) clearCallStorage(current.call.id);
    setSession(null);
    if (!embedded && isCallPage(pathnameRef.current) && current) {
      setEndedInfo({
        callId: current.call.id,
        orderId: current.call.orderId,
        otherPartyName: otherName,
        endReason: 'LOCAL_HANGUP',
        durationSeconds,
      });
    }
  }, [leaveCall, embedded]);

  const clearEndedInfo = useCallback(() => {
    setEndedInfo(null);
  }, []);

  const roomPath = session ? `/calls/${session.stream.callType}/${session.call.id}` : null;

  const value = useMemo<ActiveCallContextValue>(
    () => ({
      session,
      client,
      call,
      isJoining,
      isJoined,
      error,
      movedAway,
      embedded,
      endedInfo,
      roomPath,
      startCall,
      endCall,
      clearEndedInfo,
    }),
    [
      session,
      client,
      call,
      isJoining,
      isJoined,
      error,
      movedAway,
      embedded,
      endedInfo,
      roomPath,
      startCall,
      endCall,
      clearEndedInfo,
    ],
  );

  return (
    <ActiveCallContext.Provider value={value}>
      {children}
      {/* Tầng chung, đứng cạnh (không bọc) các trang để bật/tắt cuộc gọi không làm gắn lại cả cây trang. */}
      {client && call && isJoined && (
        <StreamVideo client={client}>
          <StreamCall call={call}>
            {/* Tiếng đối phương phát ở đây cho mọi trang (màn gọi không phát riêng nữa → không bị đôi tiếng). */}
            <RemoteAudio />
            {/* Như Zalo: bên kia đã vào rồi bấm tắt / rời phòng → kết thúc ngay, không ngồi lại phòng trống "Đang chờ…". */}
            <EndWhenOtherLeaves
              onAlone={() => {
                if (!sessionRef.current) return;
                void leaveCall().then(() => handleEndedByOther('COMPLETED'));
              }}
            />
            {!embedded && !isCallPage(pathname) && roomPath && (
              <MinimizedCall
                session={session}
                onExpand={() => router.push(roomPath)}
                onEnd={() => void endCall()}
              />
            )}
          </StreamCall>
        </StreamVideo>
      )}
    </ActiveCallContext.Provider>
  );
}

function RemoteAudio() {
  const { useParticipants } = useCallStateHooks();
  const participants = useParticipants();
  const remote = useMemo(() => participants.filter((p) => !p.isLocalParticipant), [participants]);
  return <ParticipantsAudio participants={remote} />;
}

/** Cuộc gọi 1-1: đối phương đã vào phòng rồi rời đi (bấm tắt, tắt app) → kết thúc ngay, gọi onAlone một lần. */
function EndWhenOtherLeaves({ onAlone }: { onAlone: () => void }) {
  const { useParticipants } = useCallStateHooks();
  const participants = useParticipants();
  const hasRemote = participants.some((p) => !p.isLocalParticipant);
  const hadRemote = useRef(false);
  const fired = useRef(false);
  const onAloneRef = useRef(onAlone);
  onAloneRef.current = onAlone;
  useEffect(() => {
    if (hasRemote) {
      hadRemote.current = true;
      return;
    }
    if (!hadRemote.current || fired.current) return;
    fired.current = true;
    onAloneRef.current();
  }, [hasRemote]);
  return null;
}

const EmptyUI = () => null;

/**
 * Khung cuộc gọi thu nhỏ góc phải dưới (ở mọi trang trừ màn gọi): video đối phương, tên, thời gian,
 * tắt/bật mic, Quay lại màn gọi, Kết thúc.
 */
function MinimizedCall({
  session,
  onExpand,
  onEnd,
}: {
  session: VideoCallSessionResponseDto | null;
  onExpand: () => void;
  onEnd: () => void;
}) {
  const { useParticipants, useMicrophoneState } = useCallStateHooks();
  const participants = useParticipants();
  const { microphone, isMute: isMicMuted } = useMicrophoneState();
  const remote = participants.find((p) => !p.isLocalParticipant) ?? null;
  const otherName = session
    ? session.call.myRole === 'CALLER'
      ? session.call.callee.fullName
      : session.call.caller.fullName
    : 'Đối phương';
  const elapsed = useCallElapsed(session?.call.id ?? null, !!remote);

  return (
    <div
      role="dialog"
      aria-label={`Cuộc gọi đang thu nhỏ với ${otherName}`}
      className="fixed z-[9998] w-[280px] max-w-[calc(100vw-32px)] rounded-2xl bg-[#13111C] text-white shadow-2xl shadow-black/40 border border-white/10 overflow-hidden"
      style={{
        right: 'max(16px, env(safe-area-inset-right, 0px))',
        bottom: 'max(16px, env(safe-area-inset-bottom, 0px))',
      }}
      data-testid="minimized-call"
    >
      <button
        type="button"
        onClick={onExpand}
        className="block w-full aspect-video bg-[#1a1a2e] relative cursor-pointer"
        title="Quay lại màn gọi"
      >
        {remote && hasVideo(remote) ? (
          <ParticipantView
            participant={remote}
            className="h-full w-full [&_video]:w-full [&_video]:h-full [&_video]:object-cover"
            ParticipantViewUI={EmptyUI}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="w-14 h-14 rounded-full bg-gradient-to-br from-[#6027D2] to-[#8B5CF6] flex items-center justify-center text-lg font-bold">
              {initials(otherName)}
            </div>
          </div>
        )}
      </button>
      <div className="px-3 pt-2 pb-3 flex flex-col gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${remote ? 'bg-green-400' : 'bg-amber-400'}`} />
          <span className="text-sm font-semibold truncate">{otherName}</span>
          <span className="ml-auto text-xs text-white/60 font-mono tabular-nums shrink-0">
            {remote ? elapsed : 'Đang chờ…'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void microphone.toggle().catch(() => {})}
            className={`h-9 px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 ${
              isMicMuted ? 'bg-red-500/80 hover:bg-red-600' : 'bg-white/10 hover:bg-white/20'
            }`}
            title={isMicMuted ? 'Bật mic' : 'Tắt mic'}
            data-testid="minimized-mic"
          >
            {isMicMuted ? 'Mic tắt' : 'Mic'}
          </button>
          <button
            type="button"
            onClick={onExpand}
            className="flex-1 h-9 rounded-full bg-[#6027D2] hover:bg-[#7134E5] text-xs font-semibold"
            data-testid="minimized-expand"
          >
            Quay lại cuộc gọi
          </button>
          <button
            type="button"
            onClick={onEnd}
            className="h-9 w-9 rounded-full bg-red-500 hover:bg-red-600 flex items-center justify-center"
            title="Kết thúc cuộc gọi"
            aria-label="Kết thúc cuộc gọi"
            data-testid="minimized-end"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round">
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

/** Thời gian gọi, dùng chung mốc bắt đầu với thanh trên của màn gọi (sessionStorage lancare_call_started_*). */
function useCallElapsed(callId: string | null, running: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  if (!callId || !running) return '00:00';
  const key = `lancare_call_started_${callId}`;
  let start = Number(sessionStorage.getItem(key));
  if (!start || Number.isNaN(start)) {
    start = Date.now();
    sessionStorage.setItem(key, String(start));
  }
  const s = Math.max(0, Math.floor((now - start) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function initials(name: string) {
  return name
    .split(' ')
    .map((w) => w[0])
    .filter(Boolean)
    .slice(-2)
    .join('')
    .toUpperCase();
}
