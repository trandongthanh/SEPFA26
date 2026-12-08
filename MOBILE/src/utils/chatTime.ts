// Nhãn giờ cho màn Tin nhắn: giờ theo máy khách.
const pad = (n: number) => String(n).padStart(2, '0');

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Số ngày lệch so với hôm nay (0 = hôm nay, 1 = hôm qua). */
const daysAgo = (d: Date) => Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);

export const formatClock = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Danh sách trò chuyện: 09:42 · Hôm qua · 05/12 · 05/12/2025 */
export const formatListTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const ago = daysAgo(d);
  if (ago === 0) return formatClock(iso);
  if (ago === 1) return 'Hôm qua';
  if (d.getFullYear() === new Date().getFullYear()) return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

/** Dòng ngăn ngày trong phòng chat: Hôm nay · Hôm qua · 05/12/2026 */
export const formatDayLabel = (iso: string) => {
  const d = new Date(iso);
  const ago = daysAgo(d);
  if (ago === 0) return 'Hôm nay';
  if (ago === 1) return 'Hôm qua';
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

export const isSameDay = (a: string, b: string) => startOfDay(new Date(a)) === startOfDay(new Date(b));
