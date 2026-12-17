-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/provider-fault-termination
-- Khách chấm dứt do vườn vi phạm (hội đồng 11/12 ý 3, chốt 17/12/2026): vườn bỏ báo cáo kỳ LIÊN TIẾP cộng ≥ 6 ngày
-- → khách bấm lấy cây về ngay; lúc chia tiền vườn chỉ được trả công (ngày đã chăm − ngày các kỳ bỏ lỡ) và mất phí
-- lấy cây cho khách.
--   service_orders = thêm fault_missed_days int (tổng số ngày các kỳ bỏ lỡ, chụp lúc khách bấm; null = không phải
--                    chấm dứt do vườn) + CHECK "CHK_service_orders_fault_missed_days" (tên khớp entity)
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-17-provider-fault-termination.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu cột → mọi API đọc đơn lỗi 500).
-- Chạy lại nhiều lần không lỗi (IF NOT EXISTS + DO $$ kiểm trước).
-- Dữ liệu cũ: mọi đơn = NULL (lấy sớm cũ giữ nguyên cách chia tiền).
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT column_name FROM information_schema.columns
--   WHERE table_name = 'service_orders' AND column_name = 'fault_missed_days';   -- = 1 dòng
-- =====================================================================================

BEGIN;

ALTER TABLE "service_orders"
  ADD COLUMN IF NOT EXISTS "fault_missed_days" integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'service_orders'::regclass AND conname = 'CHK_service_orders_fault_missed_days'
  ) THEN
    ALTER TABLE "service_orders"
      ADD CONSTRAINT "CHK_service_orders_fault_missed_days"
      CHECK ("fault_missed_days" IS NULL OR ("fault_missed_days" >= 0 AND "service_end_at" IS NOT NULL));
  END IF;
END $$;

COMMIT;
