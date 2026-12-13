-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/care-monitoring
-- Giám sát cây đợt 1 (hội đồng 11/12: vườn upload ảnh định kỳ đúng cam kết lúc đầu, chốt 13/12/2026):
--   service_packages     = thêm monitoring_commitments jsonb (0–5 mục cam kết: ảnh cận lá/thân/rễ/giá thể, pH + EC)
--   plants               = thêm tag_code varchar(8) (thẻ chậu LC-XXXX) + unique (service_order_id, tag_code)
--   care_reports         = thêm period_code varchar(4) (mã kỳ 4 số vườn viết cạnh thẻ chậu, ghi lúc nộp)
--   care_report_evidence = CHECK loại ảnh thêm SUBSTRATE, đổi tên CHK_care_report_evidence_type → _v2
-- Tên index/CHECK khớp entity → sau khi chạy, synchronize không drop/tạo lại.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-13-care-monitoring.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu cột → tạo đơn, chi tiết đơn, báo cáo kỳ lỗi 500).
-- Kèm env mới trên Render: MONITORING_CODE_SECRET (≥ 16 ký tự) — production thiếu thì BE không khởi động.
-- Chạy lại nhiều lần không lỗi (IF NOT EXISTS + DO $$ kiểm trước; cấp thẻ chỉ cho cây còn NULL).
-- Dữ liệu cũ: gói cũ monitoring_commitments = NULL (= không cam kết); báo cáo cũ period_code = NULL.
--   Thẻ chậu chỉ cấp cho cây của đơn CHƯA nhận cây (care_started_at IS NULL — khách còn kịp cắm thẻ);
--   cây đã ở vườn để NULL (anh chốt 13/12), đơn đó cũng không bị kiểm luật giám sát mới.
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint
--   WHERE conrelid = 'care_report_evidence'::regclass AND conname = 'CHK_care_report_evidence_type_v2';  -- có SUBSTRATE
--   SELECT count(*) FROM plants p JOIN service_orders o ON o.id = p.service_order_id
--   WHERE o.care_started_at IS NULL AND p.tag_code IS NULL;  -- = 0
-- =====================================================================================

BEGIN;

-- 1. Gói: mục cam kết giám sát.
ALTER TABLE "service_packages"
  ADD COLUMN IF NOT EXISTS "monitoring_commitments" jsonb;

-- 2. Báo cáo kỳ: mã kỳ đã ghi lúc nộp.
ALTER TABLE "care_reports"
  ADD COLUMN IF NOT EXISTS "period_code" varchar(4);

-- 3. Loại ảnh: thêm SUBSTRATE (ảnh giá thể). Đổi tên vì TypeORM so CHECK theo tên.
DO $$
BEGIN
  ALTER TABLE "care_report_evidence"
    DROP CONSTRAINT IF EXISTS "CHK_care_report_evidence_type";
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'care_report_evidence'::regclass
      AND conname = 'CHK_care_report_evidence_type_v2'
  ) THEN
    ALTER TABLE "care_report_evidence"
      ADD CONSTRAINT "CHK_care_report_evidence_type_v2"
      CHECK ("evidence_type" IN ('OVERVIEW','LEAF','STEM','ROOT','SUBSTRATE'));
  END IF;
END $$;

-- 4. Thẻ chậu: cột, cấp mã cho cây của đơn chưa nhận cây (không trùng trong đơn), rồi unique.
ALTER TABLE "plants"
  ADD COLUMN IF NOT EXISTS "tag_code" varchar(8);

DO $$
DECLARE
  alphabet CONSTANT text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  r record;
  candidate text;
BEGIN
  FOR r IN
    SELECT p."id", p."service_order_id"
    FROM "plants" p
    JOIN "service_orders" o ON o."id" = p."service_order_id"
    WHERE p."tag_code" IS NULL
      AND o."care_started_at" IS NULL
    ORDER BY p."created_at", p."id"
  LOOP
    LOOP
      candidate := 'LC-' || (
        SELECT string_agg(substr(alphabet, 1 + floor(random() * 31)::int, 1), '')
        FROM generate_series(1, 4)
      );
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM "plants"
        WHERE "service_order_id" = r."service_order_id"
          AND "tag_code" = candidate
      );
    END LOOP;
    UPDATE "plants" SET "tag_code" = candidate WHERE "id" = r."id";
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_plants_order_tag_code"
  ON "plants" ("service_order_id", "tag_code");

COMMIT;
