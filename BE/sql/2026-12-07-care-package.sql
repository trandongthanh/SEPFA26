-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/care-package
-- Gói chăm sóc chi tiết (mentor 07/12/2026: khách phải biết mỗi ngày vườn làm gì với cây):
--   service_packages = thêm 7 cột jsonb, đều NULL được:
--     care_schedule          lộ trình lặp [{category, everyDays|null, startDay, detail}]
--     inclusions             gói gồm  [string]
--     exclusions             không gồm [string]
--     acceptance_conditions  điều kiện nhận cây [string]
--     care_environment       khoảng môi trường cam kết {tempMinC, tempMaxC, humidityMinPct, humidityMaxPct, lightMinLux, lightMaxLux}
--     committed_metrics      số đo sinh trưởng cam kết đo mỗi báo cáo kỳ [string]
--     suitable_species       loại lan phù hợp [{code|null, name}] (code = orchid_species.code)
--   service_orders   = thêm package_snapshot jsonb (mốc 2): bản chụp 7 trường trên lúc TẠO ĐƠN;
--                      vườn sửa gói sau đó đơn vẫn giữ lộ trình cũ. Đơn cũ / gói chưa khai = NULL.
--   care_report_misses = bảng mới (mốc 3): kỳ báo cáo vườn bỏ lỡ (cửa sổ ±1 ngày đã đóng mà chưa nộp),
--                      1 dòng/kỳ, chỉ đơn có package_snapshot.
--   provider_profiles = thêm missed_report_count (số kỳ bỏ lỡ, ghi chú nội bộ cho admin).
-- Kiểm hình dạng dữ liệu nằm ở BE (DTO + care-plan.ts), DB không có CHECK.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-07-care-package.sql
-- Chạy SAU sql/2026-12-07-orchid-species.sql và TRƯỚC khi deploy BE mới
-- (thiếu cột → mọi API đọc gói / đặt đơn lỗi 500).
-- Chạy lại nhiều lần không lỗi (ADD COLUMN IF NOT EXISTS).
-- KHÔNG sửa, KHÔNG xoá dữ liệu cũ: gói cũ có 7 cột = NULL = "vườn chưa khai lộ trình", vẫn bán được;
-- vườn sửa gói thì BE bắt khai đủ rồi gói quay về chờ Admin duyệt.
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT column_name, data_type FROM information_schema.columns
--   WHERE table_name = 'service_packages' AND data_type = 'jsonb' ORDER BY column_name;  -- 7 dòng
--   SELECT data_type FROM information_schema.columns
--   WHERE table_name = 'service_orders' AND column_name = 'package_snapshot';            -- jsonb
--   SELECT count(*) FROM care_report_misses;                                              -- 0
--   SELECT column_name FROM information_schema.columns
--   WHERE table_name = 'provider_profiles' AND column_name = 'missed_report_count';      -- 1 dòng
-- =====================================================================================

BEGIN;

ALTER TABLE "service_packages"
  ADD COLUMN IF NOT EXISTS "care_schedule" jsonb,
  ADD COLUMN IF NOT EXISTS "inclusions" jsonb,
  ADD COLUMN IF NOT EXISTS "exclusions" jsonb,
  ADD COLUMN IF NOT EXISTS "acceptance_conditions" jsonb,
  ADD COLUMN IF NOT EXISTS "care_environment" jsonb,
  ADD COLUMN IF NOT EXISTS "committed_metrics" jsonb,
  ADD COLUMN IF NOT EXISTS "suitable_species" jsonb;

ALTER TABLE "service_orders"
  ADD COLUMN IF NOT EXISTS "package_snapshot" jsonb;

CREATE TABLE IF NOT EXISTS "care_report_misses" (
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "service_order_id" uuid NOT NULL,
  "period_index" integer NOT NULL,
  "window_closed_at" timestamptz NOT NULL,
  CONSTRAINT "PK_fc1aa1540e3a49d8ae8159d6258" PRIMARY KEY ("id"),
  CONSTRAINT "CHK_care_report_misses_period_index" CHECK ("period_index" >= 1),
  CONSTRAINT "FK_e4317365e1b40fb9a1a2197b435" FOREIGN KEY ("service_order_id")
    REFERENCES "service_orders"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_CARE_REPORT_MISS_ORDER_PERIOD"
  ON "care_report_misses" ("service_order_id", "period_index");

ALTER TABLE "provider_profiles"
  ADD COLUMN IF NOT EXISTS "missed_report_count" integer NOT NULL DEFAULT 0;

COMMIT;
