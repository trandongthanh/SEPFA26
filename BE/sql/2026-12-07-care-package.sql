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

COMMIT;
