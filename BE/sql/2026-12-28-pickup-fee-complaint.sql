-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/plants-rejected-pickup-fee
-- Vườn từ chối hết cây / khách vắng / khách không giao cây: vườn giữ phí lấy cây, khách khiếu nại được (chốt 28/12/2026).
--   plant_assessments.reject_reason, plants.reject_reason = lý do vườn từ chối cây (POOR_CONDITION / WRONG_PLANT / CANNOT_CARE).
--   service_orders.pickup_fee_complaint_due_at            = hạn khách khiếu nại (lúc huỷ + 3 ngày); null = không khiếu nại được.
--   disbursements.hold_reason                             = lệnh chi đang bị giữ vì khiếu nại.
--   disbursements.status                                  thêm giá trị CANCELLED.
--   pickup_fee_complaints                                 = khiếu nại, 1 dòng / đơn (UNIQUE service_order_id).
-- Tên PK / FK / index = tên TypeORM tự sinh theo entity để synchronize ở dev không đổi gì.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-28-pickup-fee-complaint.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu cột → mọi API đọc đơn, cây, lệnh chi lỗi 500).
-- Chạy lại nhiều lần không lỗi. Dữ liệu cũ: không đụng (đơn đã huỷ trước đó không khiếu nại được).
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT table_name, column_name FROM information_schema.columns
--   WHERE table_name IN ('plant_assessments','plants','service_orders','disbursements')
--     AND column_name IN ('reject_reason','pickup_fee_complaint_due_at','hold_reason');        -- = 4 dòng
--   SELECT table_name FROM information_schema.tables WHERE table_name = 'pickup_fee_complaints'; -- = 1 dòng
-- =====================================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Lý do từ chối cây
ALTER TABLE "plant_assessments" ADD COLUMN IF NOT EXISTS "reject_reason" character varying(20);
ALTER TABLE "plants" ADD COLUMN IF NOT EXISTS "reject_reason" character varying(20);

-- 2. Hạn khiếu nại
ALTER TABLE "service_orders" ADD COLUMN IF NOT EXISTS "pickup_fee_complaint_due_at" TIMESTAMP WITH TIME ZONE;

-- 3. Giữ / huỷ lệnh chi
ALTER TABLE "disbursements" ADD COLUMN IF NOT EXISTS "hold_reason" character varying(30);
ALTER TABLE "disbursements" DROP CONSTRAINT IF EXISTS "CHK_disbursements_status";
ALTER TABLE "disbursements" ADD CONSTRAINT "CHK_disbursements_status"
  CHECK ("status" IN ('PENDING','PAID','CANCELLED'));
ALTER TABLE "disbursements" DROP CONSTRAINT IF EXISTS "CHK_disbursements_hold_reason";
ALTER TABLE "disbursements" ADD CONSTRAINT "CHK_disbursements_hold_reason"
  CHECK ("hold_reason" IS NULL OR "hold_reason" IN ('PICKUP_FEE_COMPLAINT'));

-- 4. Khiếu nại
CREATE TABLE IF NOT EXISTS "pickup_fee_complaints" (
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "deleted_at" TIMESTAMP WITH TIME ZONE,
  "version" integer NOT NULL DEFAULT 1,
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "service_order_id" uuid NOT NULL,
  "customer_id" uuid NOT NULL,
  "reason" character varying(1000) NOT NULL,
  "photo_urls" text array NOT NULL DEFAULT '{}',
  "status" character varying(10) NOT NULL DEFAULT 'OPEN',
  "resolution_note" character varying(1000),
  "resolved_by_account_id" uuid,
  "resolved_at" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "PK_4086bc4d79297eb0a877f4a73be" PRIMARY KEY ("id"),
  CONSTRAINT "CHK_pickup_fee_complaints_status"
    CHECK ("status" IN ('OPEN','UPHELD','REJECTED')),
  CONSTRAINT "FK_1772857d32273fdedbf671bec18" FOREIGN KEY ("service_order_id")
    REFERENCES "service_orders"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "FK_d1a7d15356ef656008763abd2c9" FOREIGN KEY ("customer_id")
    REFERENCES "customer_profiles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "FK_4796cf132c5c87c8757832b43d4" FOREIGN KEY ("resolved_by_account_id")
    REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_pickup_fee_complaints_order"
  ON "pickup_fee_complaints" ("service_order_id");
CREATE INDEX IF NOT EXISTS "IDX_pickup_fee_complaints_status_created"
  ON "pickup_fee_complaints" ("status", "created_at");

COMMIT;
