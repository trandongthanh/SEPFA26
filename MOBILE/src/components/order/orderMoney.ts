// Tiền BE trả là chuỗi số đồng (bigint) — chỉ đổi sang số để hiển thị.
export const toNumber = (value?: string | number | null): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

// Phí dịch vụ 6% khách trả — đúng BE customerFeeFor/halfUpPercent: (a × 6 × 2 + 100) / 200, chia nguyên.
// BE lập hoá đơn với a = provisionalTotal (giá gói × số cây). Vd 400.000 → 24.000.
export const customerFeeFor = (packageTotal: number): number =>
  Math.floor((packageTotal * 6 * 2 + 100) / 200);

export const formatVnd =(value?: string | number | null): string =>
  `${toNumber(value).toLocaleString('vi-VN')}đ`;

const pad2 = (n: number) => String(n).padStart(2, '0');

// Một kiểu ngày giờ cho cả app: "18:53 · 07/12/2026" (short: bỏ năm, "18:53 · 07/12").
export const formatDateTime = (iso?: string | number | Date | null, short = false): string => {
  if (iso === null || iso === undefined || iso === '') return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const date = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
  return short ? `${time} · ${date}` : `${time} · ${date}/${d.getFullYear()}`;
};

// Đếm ngược tới mốc: "2 giờ 5 phút", "1 ngày 3 giờ" (không âm).
export const formatRemaining = (ms: number): string => {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return h ? `${d} ngày ${h} giờ` : `${d} ngày`;
  if (h > 0) return m ? `${h} giờ ${m} phút` : `${h} giờ`;
  return `${m} phút`;
};
