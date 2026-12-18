-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/phan-anh-1-phan-anh
-- Khách phản ánh báo cáo kỳ → vườn giải trình / kháng → Admin phán (PR1, chốt 18/12/2026). CHƯA đổi tiền.
--   care_report_feedbacks       = 1 phản ánh / báo cáo kỳ (UNIQUE care_report_id), tối đa 3 / đơn (kiểm ở BE);
--                                 hạn vườn trả lời reply_due_at = lúc gửi + 48 giờ; các mốc nhắc / im lặng.
--   care_report_feedback_plants = từng cây bị phản ánh: bộ phận (LEAF/STEM/ROOT), kết quả (CHECK 5 giá trị),
--                                 fault_at (đặt 1 lần), khoảng ngày của kỳ, hạn Admin (72 giờ), Admin phán.
--   care_report_feedback_photos = ảnh vườn giải trình (cột y như care_report_evidence).
-- Tên PK / FK / index = tên TypeORM tự sinh theo entity (DefaultNamingStrategy) để synchronize ở dev không đổi gì.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-19-care-report-feedback.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu bảng → GET /care-reports/:id, vườn chốt phiếu trả cây, bộ quét lỗi 500).
-- Chạy lại nhiều lần không lỗi (CREATE ... IF NOT EXISTS). Dữ liệu cũ: không đụng.
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT table_name FROM information_schema.tables
--   WHERE table_name IN ('care_report_feedbacks','care_report_feedback_plants','care_report_feedback_photos');  -- = 3 dòng
--   SELECT conname FROM pg_constraint WHERE conname = 'CHK_care_report_feedback_plants_outcome';                 -- = 1 dòng
-- =====================================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Phản ánh
CREATE TABLE IF NOT EXISTS "care_report_feedbacks" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "service_order_id" uuid NOT NULL,
  "care_report_id" uuid NOT NULL,
  "period_index" integer NOT NULL,
  "note" character varying(500),
  "created_by_account_id" uuid NOT NULL,
  "reply_due_at" TIMESTAMP WITH TIME ZONE NOT NULL,
  "provider_reminded_at" TIMESTAMP WITH TIME ZONE,
  "replied_at" TIMESTAMP WITH TIME ZONE,
  "reply_note" text,
  "silent_recorded_at" TIMESTAMP WITH TIME ZONE,
  "admin_reminded_at" TIMESTAMP WITH TIME ZONE,
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_dc83e228c9a8d52a2035c128a01" PRIMARY KEY ("id"),
  CONSTRAINT "FK_4e9e60a00993be89203e07aba5a" FOREIGN KEY ("service_order_id")
    REFERENCES "service_orders"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_b0f642c2a706c6f5cd284203564" FOREIGN KEY ("care_report_id")
    REFERENCES "care_reports"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_424b122b72a02fc04cee611491a" FOREIGN KEY ("created_by_account_id")
    REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "IDX_4e9e60a00993be89203e07aba5"
  ON "care_report_feedbacks" ("service_order_id");
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_care_report_feedbacks_care_report"
  ON "care_report_feedbacks" ("care_report_id");

-- 2. Từng cây bị phản ánh
CREATE TABLE IF NOT EXISTS "care_report_feedback_plants" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "feedback_id" uuid NOT NULL,
  "plant_id" uuid NOT NULL,
  "parts" text array NOT NULL,
  "in_scope" boolean,
  "appealed" boolean NOT NULL DEFAULT false,
  "outcome" character varying(20) NOT NULL DEFAULT 'PENDING_REPLY',
  "fault_at" TIMESTAMP WITH TIME ZONE,
  "period_from_day" integer NOT NULL,
  "period_to_day" integer NOT NULL,
  "admin_due_at" TIMESTAMP WITH TIME ZONE,
  "resolved_by_account_id" uuid,
  "resolved_at" TIMESTAMP WITH TIME ZONE,
  "admin_note" text,
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_65f9690811bd9c43dab43c90791" PRIMARY KEY ("id"),
  CONSTRAINT "CHK_care_report_feedback_plants_outcome"
    CHECK ("outcome" IN ('PENDING_REPLY','NO_DEDUCTION','FAULT','PENDING_ADMIN','NOT_FAULT')),
  CONSTRAINT "CHK_care_report_feedback_plants_period"
    CHECK ("period_from_day" >= 1 AND "period_to_day" >= "period_from_day"),
  CONSTRAINT "FK_33abb81eae612c655b9b3190e5c" FOREIGN KEY ("feedback_id")
    REFERENCES "care_report_feedbacks"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_63afe85f07ba631d785222a8078" FOREIGN KEY ("plant_id")
    REFERENCES "plants"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_3db390d15dd5e5b577308535d51" FOREIGN KEY ("resolved_by_account_id")
    REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "IDX_33abb81eae612c655b9b3190e5"
  ON "care_report_feedback_plants" ("feedback_id");
CREATE INDEX IF NOT EXISTS "IDX_63afe85f07ba631d785222a807"
  ON "care_report_feedback_plants" ("plant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_care_report_feedback_plants_feedback_plant"
  ON "care_report_feedback_plants" ("feedback_id", "plant_id");

-- 3. Ảnh vườn giải trình
CREATE TABLE IF NOT EXISTS "care_report_feedback_photos" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "feedback_id" uuid NOT NULL,
  "evidence_type" character varying(10) NOT NULL,
  "photo_url" character varying(500) NOT NULL,
  "caption" text,
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_860d0a69a196ec1b4e41c9826a9" PRIMARY KEY ("id"),
  CONSTRAINT "CHK_care_report_feedback_photos_type"
    CHECK ("evidence_type" IN ('OVERVIEW','LEAF','STEM','ROOT','SUBSTRATE')),
  CONSTRAINT "FK_622cad5a0ee4d11e538bace8bdf" FOREIGN KEY ("feedback_id")
    REFERENCES "care_report_feedbacks"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "IDX_622cad5a0ee4d11e538bace8bd"
  ON "care_report_feedback_photos" ("feedback_id");

COMMIT;
