-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/early-return
-- Khách lấy cây về sớm + khách vắng lúc trả cây + Admin chốt "khách bỏ cây" (chốt 04/12/2026):
--   service_orders    = thêm 13 cột (service_end_at, return_due_at, return_reminded_at, return_late_at,
--                       customer_absent_count, absent_reported_at, redelivery_at, abandon_review_at,
--                       abandoned_at, abandoned_by_account_id (FK accounts), abandon_note, plant_hold_until,
--                       plants_collected_at) + index (status, return_due_at) cho bộ quét hạn trả
--   provider_profiles = thêm late_return_count (số đơn vườn trả trễ, ghi chú nội bộ cho admin)
--   handovers         = thêm cancel_reason_code (CUSTOMER_ABSENT | OTHER) + CHECK tên cố định
--   addon_proposals   = expired_reason thêm EARLY_RETURN (CHECK tên cố định)
-- Trạng thái đơn: chỉ thêm đường IN_CARE → COMPLETED trong code (order-status.ts), CHECK status không đổi.
-- Tên index/FK/CHECK khớp entity (FK lấy tên TypeORM tự sinh) → sau khi chạy, synchronize không drop/tạo lại.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-05-early-return.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu cột → chi tiết đơn, danh sách đơn, bộ quét hạn lỗi 500).
-- Chạy lại nhiều lần không lỗi (IF NOT EXISTS + DO $$ kiểm trước).
-- KHÔNG sửa, KHÔNG xoá dữ liệu cũ: đơn cũ có mọi cột mới rỗng (= đơn thường, chưa báo vắng lần nào),
-- customer_absent_count / late_return_count = 0.
-- Bảng nhỏ nên CREATE INDEX thường khoá không đáng kể; bảng lớn thì đổi sang CREATE INDEX CONCURRENTLY ngoài BEGIN/COMMIT.
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint
--   WHERE conrelid = 'addon_proposals'::regclass AND conname = 'CHK_addon_proposals_expired_reason';  -- có EARLY_RETURN
-- =====================================================================================

BEGIN;

-- 1. Đơn: mốc lấy sớm, hạn trả, nhắc / trễ, khách vắng, giờ giao lại, bỏ cây.
ALTER TABLE "service_orders"
  ADD COLUMN IF NOT EXISTS "service_end_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "return_due_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "return_reminded_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "return_late_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "customer_absent_count" smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "absent_reported_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "redelivery_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "abandon_review_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "abandoned_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "abandoned_by_account_id" uuid,
  ADD COLUMN IF NOT EXISTS "abandon_note" varchar(500),
  ADD COLUMN IF NOT EXISTS "plant_hold_until" timestamptz,
  ADD COLUMN IF NOT EXISTS "plants_collected_at" timestamptz;

-- Admin chốt bỏ cây → khoá ngoại tới tài khoản Admin (RESTRICT như disputes.resolved_by_account_id).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'service_orders'::regclass AND conname = 'FK_31a5a9f6cb12e84f52afd21831f'
  ) THEN
    ALTER TABLE "service_orders" ADD CONSTRAINT "FK_31a5a9f6cb12e84f52afd21831f"
      FOREIGN KEY ("abandoned_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT;
  END IF;
END $$;

-- Bộ quét mỗi phút: nhắc vườn còn 6 giờ / ghi trễ — lọc status IN (IN_CARE, RETURN_IN_PROGRESS) + return_due_at.
CREATE INDEX IF NOT EXISTS "IDX_service_orders_status_return_due"
  ON "service_orders" ("status", "return_due_at");

-- 2. Hồ sơ vườn: số đơn trả cây trễ hạn (bộ quét cộng tối đa 1 lần/đơn).
ALTER TABLE "provider_profiles"
  ADD COLUMN IF NOT EXISTS "late_return_count" integer NOT NULL DEFAULT 0;

-- 3. Phiên trả cây bị huỷ: mã lý do (khách vắng tính lần vắng, lý do khác thì không).
ALTER TABLE "handovers"
  ADD COLUMN IF NOT EXISTS "cancel_reason_code" varchar(30);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'handovers'::regclass AND conname = 'CHK_handovers_cancel_reason_code'
  ) THEN
    ALTER TABLE "handovers" ADD CONSTRAINT "CHK_handovers_cancel_reason_code"
      CHECK ("cancel_reason_code" IS NULL OR "cancel_reason_code" IN ('CUSTOMER_ABSENT','OTHER'));
  END IF;
END $$;

-- 4. Add-on: lý do đóng EARLY_RETURN (khách lấy cây về sớm / Admin chốt bỏ cây khi đề xuất còn PENDING / ACCEPTED).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'addon_proposals'::regclass
      AND conname = 'CHK_addon_proposals_expired_reason'
      AND pg_get_constraintdef(oid) LIKE '%EARLY_RETURN%'
  ) THEN
    ALTER TABLE "addon_proposals" DROP CONSTRAINT IF EXISTS "CHK_addon_proposals_expired_reason";
    ALTER TABLE "addon_proposals" ADD CONSTRAINT "CHK_addon_proposals_expired_reason"
      CHECK ("expired_reason" IS NULL OR "expired_reason" IN ('NO_RESPONSE','NOT_PAID','ORDER_RETURNING','ORDER_CANCELLED','PLANT_REJECTED','EARLY_RETURN'));
  END IF;
END $$;

COMMIT;
