-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/drop-declared-range
-- Bỏ khoảng giá khai của gói (đã gỡ khỏi entity ngày 08/12/2026, BR-113 không đặt trần giá khai):
--   service_packages = bỏ min_declared_value, max_declared_value
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-08-drop-declared-range.sql
-- KHÔNG bắt buộc để BE mới chạy: 2 cột đều nullable, không default/constraint → code mới
--   chạy bình thường trên DB cũ.
-- KHÔNG được chạy TRƯỚC khi BE mới Live trên Render (BE cũ còn SELECT/INSERT 2 cột → lỗi 500
--   ở mọi API gói, vườn, tạo đơn). Xem bảng Events của Render báo bản mới Live rồi mới chạy.
-- Lệnh DROP KHÔNG hoàn tác được → sao lưu trước khi chạy. Chạy lại nhiều lần không lỗi.
--
-- DB local/test bật synchronize tự bỏ 2 cột, không cần chạy file này.
-- =====================================================================================

BEGIN;

ALTER TABLE service_packages
  DROP COLUMN IF EXISTS min_declared_value,
  DROP COLUMN IF EXISTS max_declared_value;

COMMIT;
