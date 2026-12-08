'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { MessageOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Spin } from 'antd';
import dayjs from 'dayjs';
import { useAuthStore } from '@/lib/auth.store';
import { isEmbeddedInApp } from '@/lib/embedded';
import { ProviderProfileResponse, providerApi } from '@/lib/provider.api';
import {
  EXPERT_CHAT_EVENTS,
  ExpertChatConversationUpdatedPayload,
  ExpertChatMessageNewPayload,
  ExpertConversation,
  ExpertConversationStatus,
  expertChatApi,
} from '@/lib/expert-chat.api';
import { acquireChatSocket, releaseChatSocket } from '@/features/expert-chat/chatSocket';
import ProviderHeader from '../components/ProviderHeader';
import ProviderSidebar from '../components/ProviderSidebar';
import ExpertChatPane from '../components/ExpertChatPane';

const PAGE_SIZE = 20;
const TABS: { key: ExpertConversationStatus; label: string }[] = [
  { key: 'OPEN', label: 'Đang mở' },
  { key: 'CLOSED', label: 'Đã đóng' },
];

const listTime = (iso: string | null) => {
  if (!iso) return '';
  const d = dayjs(iso);
  if (d.isSame(dayjs(), 'day')) return d.format('HH:mm');
  if (d.isSame(dayjs().subtract(1, 'day'), 'day')) return 'Hôm qua';
  return d.isSame(dayjs(), 'year') ? d.format('DD/MM') : d.format('DD/MM/YYYY');
};

const byLatest = (a: ExpertConversation, b: ExpertConversation) =>
  dayjs(b.lastMessageAt ?? b.updatedAt).valueOf() - dayjs(a.lastMessageAt ?? a.updatedAt).valueOf();

/** Chữ cái đầu của tên (từ cuối): "Trần Anh" → "A". */
const initialOf = (name: string) => (name.trim().split(/\s+/).pop()?.[0] ?? '?').toUpperCase();

function MessagesPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const selectedId = searchParams.get('c') ?? '';

  const [mounted, setMounted] = useState(false);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [profile, setProfile] = useState<ProviderProfileResponse | null>(null);

  const [tab, setTab] = useState<ExpertConversationStatus>('OPEN');
  const [keyword, setKeyword] = useState('');
  const [rows, setRows] = useState<ExpertConversation[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const filterRef = useRef({ tab, keyword });
  filterRef.current = { tab, keyword };

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (mounted && !isAuthenticated) router.replace('/auth/login');
  }, [mounted, isAuthenticated, router]);

  useEffect(() => {
    if (!mounted || !isAuthenticated) return;
    providerApi.getProfile().then(setProfile).catch(() => setProfile(null));
  }, [mounted, isAuthenticated]);

  const select = useCallback(
    (id: string) => router.replace(id ? `/provider/messages?c=${id}` : '/provider/messages', { scroll: false }),
    [router],
  );

  const load = useCallback(async () => {
    const { tab: status, keyword: kw } = filterRef.current;
    setLoading(true);
    setError(false);
    try {
      const res = await expertChatApi.listConversations({ status, keyword: kw, page: 1, limit: PAGE_SIZE });
      if (filterRef.current.tab !== status || filterRef.current.keyword !== kw) return;
      setRows(res.data);
      setTotal(res.total);
      setPage(1);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  // Đổi tab tải ngay; gõ tìm thì đợi ngừng gõ một chút (BE tìm không dấu theo tên khách, chủ đề, tin cuối).
  useEffect(() => {
    if (!mounted || !isAuthenticated) return;
    const t = setTimeout(load, keyword ? 350 : 0);
    return () => clearTimeout(t);
  }, [mounted, isAuthenticated, tab, keyword, load]);

  // Màn rộng: chưa chọn ai thì mở sẵn cuộc trò chuyện đầu tiên.
  useEffect(() => {
    if (selectedId || loading || rows.length === 0) return;
    if (window.matchMedia('(min-width: 1024px)').matches) select(rows[0].id);
  }, [selectedId, loading, rows, select]);

  const upsert = useCallback((conv: ExpertConversation) => {
    setRows((prev) => {
      const exists = prev.some((c) => c.id === conv.id);
      const rest = prev.filter((c) => c.id !== conv.id);
      if (conv.status !== filterRef.current.tab) return rest;
      // Đang tìm theo từ khoá: chỉ cập nhật dòng đang hiện, không chèn dòng mới có thể không khớp.
      if (!exists && filterRef.current.keyword.trim()) return prev;
      return [conv, ...rest].sort(byLatest);
    });
  }, []);

  // Tin mới / đóng-mở → cập nhật danh sách ngay
  useEffect(() => {
    if (!mounted || !isAuthenticated || isEmbeddedInApp()) return;
    const socket = acquireChatSocket();
    const onNew = (d: ExpertChatMessageNewPayload) => d?.conversation && upsert(d.conversation);
    const onUpdated = (d: ExpertChatConversationUpdatedPayload) => d?.conversation && upsert(d.conversation);
    socket.on(EXPERT_CHAT_EVENTS.MESSAGE_NEW, onNew);
    socket.on(EXPERT_CHAT_EVENTS.CONVERSATION_UPDATED, onUpdated);
    socket.on('connect', load); // nối lại sau khi rớt mạng → tải lại cho khỏi sót
    return () => {
      socket.off(EXPERT_CHAT_EVENTS.MESSAGE_NEW, onNew);
      socket.off(EXPERT_CHAT_EVENTS.CONVERSATION_UPDATED, onUpdated);
      socket.off('connect', load);
      releaseChatSocket();
    };
  }, [mounted, isAuthenticated, upsert, load]);

  const loadMore = async () => {
    if (loadingMore || rows.length >= total) return;
    setLoadingMore(true);
    try {
      const res = await expertChatApi.listConversations({ status: tab, keyword, page: page + 1, limit: PAGE_SIZE });
      setRows((prev) => [...prev, ...res.data.filter((c) => !prev.some((p) => p.id === c.id))]);
      setTotal(res.total);
      setPage(page + 1);
    } catch {
      // Bấm lại sẽ thử tiếp
    } finally {
      setLoadingMore(false);
    }
  };

  if (!mounted || !isAuthenticated) return null;

  const selectedRow = rows.find((c) => c.id === selectedId) ?? null;

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-[#F6F4FC] font-sans">
      <ProviderSidebar profile={profile} />

      <div className="flex-1 h-full flex flex-col min-w-0 overflow-hidden">
        <ProviderHeader profile={profile} />

        <main className="flex-1 min-h-0 p-3.5 sm:p-6 flex flex-col overflow-hidden">
          <div className="mb-4">
            <h1 className="text-2xl font-bold text-[#1E1B2E]">Hỗ trợ chuyên gia</h1>
          </div>

          <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#ECE7FA] flex overflow-hidden">
            {/* Danh sách khách đã nhắn */}
            <div
              className={`w-full lg:w-[320px] lg:shrink-0 lg:border-r border-[#ECE7FA] flex-col min-h-0 ${
                selectedId ? 'hidden lg:flex' : 'flex'
              }`}
            >
              <div className="p-4 space-y-3 border-b border-[#ECE7FA]">
                <Input
                  allowClear
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  maxLength={100}
                  prefix={<SearchOutlined className="text-[#8B86A4]" />}
                  placeholder="Tìm theo tên khách"
                  className="!rounded-xl !h-10"
                />
                <div className="flex gap-2">
                  {TABS.map((t) => (
                    <button
                      key={t.key}
                      onClick={() => setTab(t.key)}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                        tab === t.key ? 'bg-[#6027D2] text-white' : 'bg-[#F3F0FA] text-[#6E6A8A] hover:text-[#6027D2]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto">
                {loading && rows.length === 0 ? (
                  <div className="py-10 flex justify-center">
                    <Spin />
                  </div>
                ) : error ? (
                  <div className="py-10 text-center text-sm text-[#6E6A8A]">
                    Không tải được danh sách.
                    <Button type="link" onClick={load} className="!text-[#6027D2] !font-semibold">
                      Thử lại
                    </Button>
                  </div>
                ) : rows.length === 0 ? (
                  <div className="py-12 px-6 text-center text-sm text-[#6E6A8A]">
                    {keyword.trim()
                      ? 'Không có cuộc trò chuyện nào khớp.'
                      : tab === 'OPEN'
                        ? 'Chưa có khách nào nhắn tin.'
                        : 'Chưa có cuộc trò chuyện đã đóng.'}
                  </div>
                ) : (
                  <>
                    {rows.map((c) => {
                      const unread = c.unreadCount > 0;
                      const on = c.id === selectedId;
                      const mine = c.lastMessageSenderAccountId === c.provider.accountId;
                      return (
                        <button
                          key={c.id}
                          onClick={() => select(c.id)}
                          className={`w-full text-left flex gap-3 px-4 py-3 border-b border-[#F3F0FA] transition-colors ${
                            on ? 'bg-[#F3E8FF]' : 'hover:bg-[#FAF8FF]'
                          }`}
                        >
                          <div className="w-10 h-10 rounded-full bg-[#6027D2] text-white font-bold text-sm flex items-center justify-center shrink-0">
                            {initialOf(c.customer.fullName)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex justify-between gap-2">
                              <span
                                className={`truncate text-sm ${unread ? 'font-bold text-[#1E1B2E]' : 'font-semibold text-[#4B4764]'}`}
                              >
                                {c.customer.fullName}
                              </span>
                              <span className="text-[11px] text-[#8B86A4] whitespace-nowrap">
                                {listTime(c.lastMessageAt)}
                              </span>
                            </div>
                            {c.subject && <div className="text-xs text-[#6027D2] font-medium truncate">{c.subject}</div>}
                            <div className="flex justify-between gap-2 items-center">
                              <span
                                className={`truncate text-xs ${unread ? 'text-[#1E1B2E] font-semibold' : 'text-[#6E6A8A]'}`}
                              >
                                {c.lastMessagePreview ? `${mine ? 'Bạn: ' : ''}${c.lastMessagePreview}` : 'Chưa có tin nhắn'}
                              </span>
                              {unread && (
                                <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#E53E3E] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                                  {c.unreadCount > 99 ? '99+' : c.unreadCount}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                    {rows.length < total && (
                      <div className="p-3 flex justify-center">
                        <Button onClick={loadMore} loading={loadingMore} className="!rounded-xl">
                          Xem thêm
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Cuộc trò chuyện đang mở */}
            {selectedId ? (
              <ExpertChatPane
                key={selectedId}
                conversationId={selectedId}
                initial={selectedRow}
                onConversationChange={upsert}
                onBack={() => select('')}
              />
            ) : (
              <div className="hidden lg:flex flex-1 flex-col items-center justify-center gap-2 text-sm text-[#8B86A4]">
                <MessageOutlined className="text-3xl text-[#C4B5FD]" />
                Chọn một cuộc trò chuyện để trả lời
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function ProviderMessagesPage() {
  return (
    <Suspense fallback={null}>
      <MessagesPageContent />
    </Suspense>
  );
}
