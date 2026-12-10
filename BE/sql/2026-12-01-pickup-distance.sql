-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh fix/shipping-rate-guard
-- Lưu km đường bộ đã dùng tính phí lấy cây vào đơn (để đối chiếu phí, hiển thị cho khách/vườn):
--   service_orders = thêm pickup_distance_km (numeric(7,2), null = đơn cũ chưa ghi km)
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-01-pickup-distance.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu cột → mọi câu đọc/ghi service_orders lỗi 500).
-- Chạy lại nhiều lần không lỗi. KHÔNG xoá dữ liệu cũ.
--
-- Không điền ngược đơn cũ: đơn tạo trước bản này để NULL vì không suy ngược được km
--   (bảng giá phẳng theo bậc → cùng một phí ứng với cả khoảng km; bảng giá có thể đã đổi).
-- Kiểm sau khi chạy (phải ra 1 dòng: numeric, precision 7, scale 2, is_nullable = YES):
--   SELECT data_type, numeric_precision, numeric_scale, is_nullable
--   FROM information_schema.columns
--   WHERE table_name = 'service_orders' AND column_name = 'pickup_distance_km';
-- =====================================================================================

BEGIN;

ALTER TABLE "service_orders" ADD COLUMN IF NOT EXISTS "pickup_distance_km" numeric(7,2);

COMMIT;
