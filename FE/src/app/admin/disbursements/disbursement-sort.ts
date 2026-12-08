// Lọc và sắp xếp danh sách lệnh chi trên trình duyệt.
// BE (GET /admin/disbursements) chỉ sắp cứng theo eligibleAt tăng dần và chưa nhận tham số sort / tìm kiếm,
// nên trang tải hết lệnh chi theo trạng thái rồi lọc, sắp ở đây.
import dayjs from 'dayjs';
import type { DisbursementItem } from '@/lib/admin.api';

export type Recipient = 'CUSTOMER' | 'PROVIDER' | 'OTHER';
export type StageFilter = '' | 'ready' | 'missing' | 'waiting';

/** Sắp theo thời gian, đổi bằng cách bấm tiêu đề cột. Mặc định giống BE: ngày đủ điều kiện, cũ trước. */
export type TimeSortField = 'eligibleAt' | 'paidAt';
export type TimeSort = { field: TimeSortField; dir: 'asc' | 'desc' };
export const DEFAULT_TIME_SORT: TimeSort = { field: 'eligibleAt', dir: 'asc' };

const timeOf = (r: DisbursementItem, field: TimeSortField) =>
  field === 'eligibleAt' ? dayjs(r.eligibleAt).valueOf() : r.paidAt ? dayjs(r.paidAt).valueOf() : null;

export function compareByTime({ field, dir }: TimeSort) {
  return (a: DisbursementItem, b: DisbursementItem) => {
    const x = timeOf(a, field);
    const y = timeOf(b, field);
    // Lệnh chưa chuyển không có ngày chuyển → luôn nằm cuối, bất kể chiều.
    if (x == null || y == null) {
      if (x !== y) return x == null ? 1 : -1;
    } else if (x !== y) {
      return dir === 'asc' ? x - y : y - x;
    }
    // Bằng nhau → giữ thứ tự ngày đủ điều kiện rồi id cho ổn định.
    return dayjs(a.eligibleAt).valueOf() - dayjs(b.eligibleAt).valueOf() || a.id.localeCompare(b.id);
  };
}

/** Bấm tiêu đề cột: cột đang sắp thì đảo chiều; cột khác thì sắp theo cột đó (ngày chuyển: mới trước). */
export const nextTimeSort = (current: TimeSort, field: TimeSortField): TimeSort =>
  current.field === field
    ? { field, dir: current.dir === 'asc' ? 'desc' : 'asc' }
    : { field, dir: field === 'paidAt' ? 'desc' : 'asc' };

/** 1 chi được ngay · 2 đủ điều kiện nhưng thiếu tài khoản · 3 đang chờ khiếu nại · 4 đã chuyển. */
export const stageOf = (r: DisbursementItem) =>
  r.status === 'PAID' ? 4 : !r.isEligible ? 3 : !r.bank ? 2 : 1;

export const matchesStage = (r: DisbursementItem, filter: StageFilter) => {
  if (!filter) return true;
  if (filter === 'ready') return stageOf(r) === 1;
  if (filter === 'missing') return r.status === 'PENDING' && !r.bank;
  return stageOf(r) === 3;
};
