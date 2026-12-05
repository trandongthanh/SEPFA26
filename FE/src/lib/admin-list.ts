// Tiện ích cho các danh sách admin mà BE chia trang nhưng chưa nhận từ khoá tìm kiếm / tham số sắp xếp:
// tải hết các trang rồi tìm, lọc, sắp, chia trang ngay trên trình duyệt.

/** Trần `limit` các API danh sách admin (DTO BE: @Max(50)). */
export const ADMIN_LIST_MAX_LIMIT = 50;

interface PageResult<T> {
  data?: T[];
  total?: number;
}

const RETRY_DELAY_MS = 800;

// Lỗi mạng / BE trả 5xx (vd BE chập chờn với DB) → thử lại 1 lần. 4xx (sai quyền, sai tham số) thì báo luôn.
async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status !== undefined && status < 500) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return run();
  }
}

/**
 * Gọi trang 1 để biết tổng, rồi gọi song song các trang còn lại (mỗi trang 50 dòng).
 * Mỗi lần gọi được thử lại 1 lần khi lỗi mạng / 5xx, để 1 request chập chờn không làm hỏng cả danh sách.
 * Giữa các lần gọi có dòng đổi trạng thái thì một dòng có thể lặp ở 2 trang → bỏ trùng theo `keyOf`.
 */
export async function fetchAllPages<T>(
  load: (page: number, limit: number) => Promise<PageResult<T>>,
  keyOf: (row: T) => string,
): Promise<T[]> {
  const limit = ADMIN_LIST_MAX_LIMIT;
  const first = await withRetry(() => load(1, limit));
  const pages = Math.ceil((first.total || 0) / limit);
  const rest =
    pages > 1
      ? await Promise.all(Array.from({ length: pages - 1 }, (_, i) => withRetry(() => load(i + 2, limit))))
      : [];
  const seen = new Set<string>();
  const rows: T[] = [];
  for (const res of [first, ...rest]) {
    for (const row of res.data || []) {
      const key = keyOf(row);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  return rows;
}

/** Bỏ dấu, đổi đ → d, chữ thường: "Đỗ Thu Trang" và "do thu trang" khớp nhau. */
export const toSearchText = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

/** Dòng khớp khi có ít nhất một trường chứa từ khoá (không phân biệt dấu, hoa thường; bỏ khoảng trắng thừa). */
export function matchesQuery(query: string, fields: Array<string | number | null | undefined>) {
  const q = toSearchText(query.trim());
  if (!q) return true;
  return fields.some((f) => f != null && f !== '' && toSearchText(String(f)).includes(q));
}
