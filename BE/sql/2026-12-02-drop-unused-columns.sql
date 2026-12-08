-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh refactor/drop-unused-columns
-- Dọn bảng/cột mà code chỉ ghi, không ai đọc (đã gỡ khỏi entity, ngày 02/12/2026):
--   handover_items     = xoá cả bảng
--   assessment_photos  = bỏ perceptual_hash
--   payment_components = bỏ disburse_buffer_until_at
--   handovers          = bỏ locked_at
--   care_reports       = bỏ updated_at, deleted_at, version (giữ created_at)
--   service_orders     = bỏ final_locked_at (Đợt 4)
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-02-drop-unused-columns.sql
-- KHÔNG bắt buộc để BE mới chạy: các cột đều nullable hoặc có DEFAULT nên code mới chạy
--   bình thường trên DB cũ. Chạy SAU buổi demo, sau khi BE mới đã deploy ổn định.
-- KHÔNG được chạy TRƯỚC khi deploy BE mới (BE cũ còn INSERT vào handover_items và ghi
--   các cột này → lỗi 500).
-- Lệnh DROP KHÔNG hoàn tác được → sao lưu DB trước khi chạy. Chạy lại nhiều lần không lỗi.
--
-- DB local/test bật synchronize tự bỏ cột, nhưng synchronize KHÔNG tự xoá bảng
--   handover_items → file này cũng dùng được để dọn bảng đó ở local.
-- =====================================================================================

BEGIN;

-- 1. Bảng chốt từng cây lúc bàn giao: chỉ INSERT, không API/luồng nào đọc.
DROP TABLE IF EXISTS "handover_items";

-- 2. Luôn NULL, chưa từng có code ghi.
ALTER TABLE "assessment_photos" DROP COLUMN IF EXISTS "perceptual_hash";

-- 3. Trùng nghĩa với disbursements.eligible_at (cột thật sự được dùng để giữ tiền 3 ngày).
ALTER TABLE "payment_components" DROP COLUMN IF EXISTS "disburse_buffer_until_at";

-- 4. Luôn ghi cùng lúc, cùng giá trị với confirmed_at.
ALTER TABLE "handovers" DROP COLUMN IF EXISTS "locked_at";

-- 5. Bảng chỉ thêm (append-only), entity đổi sang AppendOnlyEntity; created_at giữ nguyên.
ALTER TABLE "care_reports"
  DROP COLUMN IF EXISTS "updated_at",
  DROP COLUMN IF EXISTS "deleted_at",
  DROP COLUMN IF EXISTS "version";

-- (Đợt 4) — xoá riêng mục này nếu đợt 4 không được merge.
-- 6. Luôn ghi cùng lúc, cùng giá trị với care_started_at.
--    KHÔNG đụng provisional_locked_at (vẫn dùng).
ALTER TABLE "service_orders" DROP COLUMN IF EXISTS "final_locked_at";

COMMIT;
