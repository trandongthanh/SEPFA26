-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/handover-risk-flag
-- Nhận cây: phiếu chấm Lá/Thân/Rễ + cờ rủi ro có tác dụng (hội đồng 11/12 ý 2, chốt 17/12/2026):
--   plant_assessments = thêm leaf_condition / stem_condition / root_condition (GOOD|NORMAL|POOR)
--                       + risk_parts text[] (bộ phận ghi trên cờ rủi ro)
--   assessment_photos = thêm evidence_type (OVERVIEW|LEAF|STEM|ROOT — ảnh cận chứng minh bộ phận Xấu)
--   plants            = thêm risk_parts text[] (bộ phận cờ hiện hành, mỗi kỳ báo cáo phải có ảnh cận)
--                       + excluded_by (CUSTOMER = khách giữ lại cây gắn cờ lúc đồng ý biên bản)
--                       + CHECK "CHK_plants_excluded_by" (tên khớp entity → synchronize không tạo lại)
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-17-handover-assessment.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu cột → chi tiết đơn, thẩm định, báo cáo kỳ lỗi 500).
-- Chạy lại nhiều lần không lỗi (IF NOT EXISTS + DO $$ kiểm trước).
-- Dữ liệu cũ: thẩm định / ảnh cũ để NULL; cây cũ risk_parts = '{}' (cây đã gắn cờ trước 17/12 không có bộ phận,
--   không bị đòi ảnh cận — đúng "không hồi tố"); excluded_by = NULL.
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT column_name FROM information_schema.columns
--   WHERE table_name IN ('plants','plant_assessments','assessment_photos')
--     AND column_name IN ('risk_parts','excluded_by','leaf_condition','stem_condition','root_condition','evidence_type');
--   -- = 7 dòng (risk_parts xuất hiện ở 2 bảng)
-- =====================================================================================

BEGIN;

ALTER TABLE "plant_assessments"
  ADD COLUMN IF NOT EXISTS "leaf_condition" varchar(10),
  ADD COLUMN IF NOT EXISTS "stem_condition" varchar(10),
  ADD COLUMN IF NOT EXISTS "root_condition" varchar(10),
  ADD COLUMN IF NOT EXISTS "risk_parts" text[];

ALTER TABLE "assessment_photos"
  ADD COLUMN IF NOT EXISTS "evidence_type" varchar(20);

ALTER TABLE "plants"
  ADD COLUMN IF NOT EXISTS "risk_parts" text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "excluded_by" varchar(20);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'plants'::regclass AND conname = 'CHK_plants_excluded_by'
  ) THEN
    ALTER TABLE "plants"
      ADD CONSTRAINT "CHK_plants_excluded_by"
      CHECK ("excluded_by" IS NULL OR ("excluded_by" = 'CUSTOMER' AND "handover_decision" = 'REJECT'));
  END IF;
END $$;

COMMIT;
