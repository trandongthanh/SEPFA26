-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/phan-anh-2-tien
-- Tiền của phản ánh báo cáo kỳ (PR2, chốt 19/12/2026): lịch ô (cây, ngày) + cửa gộp "lấy cây về vì vườn có lỗi".
--   service_orders                 = thêm fault_exit_at timestamptz (lúc lần lấy về được tính là qua cửa; ghi 1 lần,
--                                    cùng lúc vườn +1 bỏ đơn) + CHECK "CHK_service_orders_fault_exit_at" (tên khớp
--                                    entity). Đơn cũ đã chấm dứt do vườn (fault_missed_days có số) → fault_exit_at =
--                                    service_end_at (khớp: các đơn này đã +1 bỏ đơn lúc bấm).
--   provider_profiles              = thêm fault_verdict_count int default 0 (số đơn Admin phán ≥ 1 cây vườn lỗi).
--   care_report_feedback_plants    = thêm exit_reminded_at timestamptz (nhắc khách "còn 12 giờ" 1 lần mỗi dòng)
--                                    + CHECK "CHK_care_report_feedback_plants_fault_at" (dòng FAULT có fault_at)
--                                    + CHECK "CHK_care_report_feedback_plants_admin_due" (dòng chờ Admin có hạn).
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-20-care-feedback-money.sql
-- Chạy SAU sql/2026-12-19-care-report-feedback.sql và TRƯỚC khi deploy BE mới (thiếu cột → mọi API đọc đơn lỗi 500).
-- Chạy lại nhiều lần không lỗi (IF NOT EXISTS + DO $$ kiểm trước; backfill chỉ chạm dòng còn NULL).
-- Trước khi thêm 2 CHECK của dòng phản ánh: nếu có dòng vi phạm thì lệnh dừng (ON_ERROR_STOP) — xem câu kiểm 4–5.
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   1) SELECT table_name, column_name FROM information_schema.columns
--      WHERE (table_name, column_name) IN (('service_orders','fault_exit_at'),
--            ('provider_profiles','fault_verdict_count'), ('care_report_feedback_plants','exit_reminded_at'));  -- = 3 dòng
--   2) SELECT conname FROM pg_constraint WHERE conname IN ('CHK_service_orders_fault_exit_at',
--            'CHK_care_report_feedback_plants_fault_at', 'CHK_care_report_feedback_plants_admin_due');            -- = 3 dòng
--   3) SELECT count(*) FROM service_orders
--      WHERE fault_missed_days IS NOT NULL AND fault_exit_at IS DISTINCT FROM service_end_at;                   -- = 0
--   4) SELECT count(*) FROM care_report_feedback_plants WHERE outcome = 'FAULT' AND fault_at IS NULL;          -- = 0
--   5) SELECT count(*) FROM care_report_feedback_plants WHERE outcome = 'PENDING_ADMIN' AND admin_due_at IS NULL; -- = 0
-- =====================================================================================

BEGIN;

ALTER TABLE "service_orders"
  ADD COLUMN IF NOT EXISTS "fault_exit_at" timestamptz;

-- Đơn cũ đã chấm dứt do vườn vi phạm: lúc bấm = lúc qua cửa.
UPDATE "service_orders"
  SET "fault_exit_at" = "service_end_at"
  WHERE "fault_missed_days" IS NOT NULL
    AND "fault_exit_at" IS NULL
    AND "service_end_at" IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'service_orders'::regclass AND conname = 'CHK_service_orders_fault_exit_at'
  ) THEN
    ALTER TABLE "service_orders"
      ADD CONSTRAINT "CHK_service_orders_fault_exit_at"
      CHECK ("fault_exit_at" IS NULL OR "service_end_at" IS NOT NULL);
  END IF;
END $$;

ALTER TABLE "provider_profiles"
  ADD COLUMN IF NOT EXISTS "fault_verdict_count" integer NOT NULL DEFAULT 0;

ALTER TABLE "care_report_feedback_plants"
  ADD COLUMN IF NOT EXISTS "exit_reminded_at" timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'care_report_feedback_plants'::regclass
      AND conname = 'CHK_care_report_feedback_plants_fault_at'
  ) THEN
    ALTER TABLE "care_report_feedback_plants"
      ADD CONSTRAINT "CHK_care_report_feedback_plants_fault_at"
      CHECK ("outcome" <> 'FAULT' OR "fault_at" IS NOT NULL);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'care_report_feedback_plants'::regclass
      AND conname = 'CHK_care_report_feedback_plants_admin_due'
  ) THEN
    ALTER TABLE "care_report_feedback_plants"
      ADD CONSTRAINT "CHK_care_report_feedback_plants_admin_due"
      CHECK ("outcome" <> 'PENDING_ADMIN' OR "admin_due_at" IS NOT NULL);
  END IF;
END $$;

COMMIT;
