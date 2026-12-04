-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — add-on từ lúc khám cây (chốt 01/12/2026)
-- Vườn đề xuất add-on được ngay lúc khám cây (HANDOVER_IN_PROGRESS), nên đề xuất có thêm 2 lý do đóng:
--   addon_proposals.expired_reason thêm ORDER_CANCELLED (đơn bị huỷ trước kỳ chăm)
--                                   và PLANT_REJECTED (vườn chốt biên bản, cây của đề xuất bị từ chối)
-- Không thêm cột, không đổi dữ liệu cũ. Tên CHECK khớp entity addon-proposal.entity.ts
-- → sau khi chạy, synchronize không drop/tạo lại.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-01-addon-expired-reasons.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu → huỷ đơn đang khám cây có đề xuất / chốt biên bản có cây bị từ chối
-- vi phạm CHECK → lỗi 500 và cả giao dịch huỷ / chốt rollback).
-- Chạy lại nhiều lần không lỗi.
-- Kiểm sau khi chạy (phải ra 1 dòng, định nghĩa có ORDER_CANCELLED và PLANT_REJECTED):
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint
--   WHERE conrelid = 'addon_proposals'::regclass AND conname = 'CHK_addon_proposals_expired_reason';
-- =====================================================================================

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'addon_proposals'::regclass
      AND conname = 'CHK_addon_proposals_expired_reason'
      AND pg_get_constraintdef(oid) LIKE '%ORDER_CANCELLED%'
      AND pg_get_constraintdef(oid) LIKE '%PLANT_REJECTED%'
  ) THEN
    ALTER TABLE "addon_proposals" DROP CONSTRAINT IF EXISTS "CHK_addon_proposals_expired_reason";
    ALTER TABLE "addon_proposals" ADD CONSTRAINT "CHK_addon_proposals_expired_reason"
      CHECK ("expired_reason" IS NULL OR "expired_reason" IN ('NO_RESPONSE','NOT_PAID','ORDER_RETURNING','ORDER_CANCELLED','PLANT_REJECTED'));
  END IF;
END $$;

COMMIT;
