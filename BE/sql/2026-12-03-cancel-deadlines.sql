-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh fix/cancel-deadlines
-- Bộ quét hạn đổi từ 5 phút sang 1 phút → thêm 2 index cho các câu lọc của nó;
-- dọn hợp đồng còn SIGNED/PENDING của đơn đã huỷ (lỗi L5: nhánh "vườn không nộp tiền bảo đảm"
-- trước đây quên huỷ hợp đồng; đơn cũ trước 18/11 còn có cancel_code rỗng nên lọc theo mọi đơn CANCELLED).
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-03-cancel-deadlines.sql
-- Index chạy lúc nào cũng được. Bước 3 (dọn hợp đồng) phải chạy LẠI sau khi BE mới lên: BE cũ vẫn có thể
-- huỷ đơn "vườn không nộp tiền bảo đảm" mà bỏ quên hợp đồng. Chạy lại cả file an toàn (IF NOT EXISTS + lọc <> CANCELLED).
-- Bảng nhỏ (deploy 03/12: 26 đơn, 18 phiên) nên CREATE INDEX thường khoá không đáng kể; bảng lớn thì đổi sang
-- CREATE INDEX CONCURRENTLY đặt ngoài BEGIN/COMMIT.
-- Đã chạy trên DB deploy 03/12/2026 (2 index, UPDATE 1).
-- =====================================================================================

-- 0. Xem trước: hợp đồng chưa CANCELLED của đơn đã huỷ, đếm theo mã lý do (bước 3 sẽ sửa đúng số này).
SELECT coalesce(o.cancel_code, '(rỗng)') AS cancel_code, a.status, count(*)
  FROM service_orders o
  JOIN service_agreements a ON a.service_order_id = o.id
 WHERE o.status = 'CANCELLED' AND a.status <> 'CANCELLED'
 GROUP BY 1, 2;

BEGIN;

-- 1. Bộ quét "vườn không tới" (status IN PAID/HANDOVER_IN_PROGRESS AND scheduled_pickup_at <= now − 24h)
--    và ba hạn chờ (lọc theo status).
CREATE INDEX IF NOT EXISTS "IDX_service_orders_status_pickup"
  ON "service_orders" ("status", "scheduled_pickup_at");

-- 2. Bộ quét hạn 2 giờ biên bản nhận cây / xác nhận trả cây (status + customer_confirm_due_at).
CREATE INDEX IF NOT EXISTS "IDX_handovers_status_confirm_due"
  ON "handovers" ("status", "customer_confirm_due_at");

-- 3. Đơn đã huỷ thì hợp đồng cũng huỷ.
UPDATE "service_agreements" a
   SET "status" = 'CANCELLED', "updated_at" = now(), "version" = a."version" + 1
  FROM "service_orders" o
 WHERE o.id = a.service_order_id
   AND o.status = 'CANCELLED'
   AND a.status <> 'CANCELLED';

COMMIT;
