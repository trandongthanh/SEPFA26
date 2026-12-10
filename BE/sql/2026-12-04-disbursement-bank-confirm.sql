-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — giải ngân: ngân hàng tự xác nhận (chốt 04/12/2026)
-- Admin quét VietQR có mã riêng của lệnh chi (GIAINGAN + 8 hex) → SePay báo tiền ra → BE tự đánh dấu đã chuyển.
--   disbursements thêm 3 cột: payout_code (mã trong nội dung CK, UNIQUE), paid_source (ADMIN | BANK),
--                             bank_txn_id (id giao dịch SePay đã khớp, UNIQUE)
--   transactions.unmatched_reason thêm 4 lý do tiền RA: OUT_NO_CODE, OUT_CODE_NOT_FOUND,
--                                                     OUT_AMOUNT_MISMATCH, OUT_DUPLICATE
--   Dữ liệu cũ: lệnh đã PAID → paid_source = 'ADMIN' (trước đây chỉ có bấm tay);
--               lệnh PENDING chưa có mã → sinh payout_code để cũng tự xác nhận được.
-- Tên index / CHECK khớp entity disbursement.entity.ts, payment-transaction.entity.ts
-- → sau khi chạy, synchronize không drop/tạo lại.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-04-disbursement-bank-confirm.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu cột → GET /admin/disbursements và chia tiền cuối đơn lỗi 500).
-- Chạy lại nhiều lần không lỗi, không đổi gì thêm.
-- Chạy LẠI một lần SAU khi BE mới đã lên: lệnh chi do BE cũ tạo trong khoảng giữa hai lần chưa có mã
-- (QR nội dung cũ → tiền ra về OUT_NO_CODE, admin phải bấm tay) → lần chạy lại sinh mã cho chúng.
-- Kiểm sau khi chạy:
--   SELECT count(*) FROM disbursements WHERE status = 'PENDING' AND payout_code IS NULL;   -- phải ra 0
--   SELECT count(*) FROM disbursements WHERE status = 'PAID' AND paid_source IS NULL;      -- phải ra 0
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint
--   WHERE conrelid = 'transactions'::regclass AND conname = 'CHK_transactions_unmatched_reason';  -- có OUT_DUPLICATE
-- =====================================================================================

BEGIN;

-- ALTER TABLE giữ khoá độc quyền trên disbursements rồi transactions: đang có request giữ khoá thì
-- chờ tối đa 5 giây rồi huỷ cả file (chạy lại sau) — không treo webhook SePay / màn admin.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "disbursements" ADD COLUMN IF NOT EXISTS "payout_code" character varying(20);
ALTER TABLE "disbursements" ADD COLUMN IF NOT EXISTS "paid_source" character varying(10);
ALTER TABLE "disbursements" ADD COLUMN IF NOT EXISTS "bank_txn_id" character varying(100);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_disbursements_payout_code" ON "disbursements" ("payout_code");
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_disbursements_bank_txn_id" ON "disbursements" ("bank_txn_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'disbursements'::regclass AND conname = 'CHK_disbursements_paid_source'
  ) THEN
    ALTER TABLE "disbursements" ADD CONSTRAINT "CHK_disbursements_paid_source"
      CHECK ("paid_source" IS NULL OR "paid_source" IN ('ADMIN','BANK'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'transactions'::regclass
      AND conname = 'CHK_transactions_unmatched_reason'
      AND pg_get_constraintdef(oid) LIKE '%OUT_DUPLICATE%'
  ) THEN
    ALTER TABLE "transactions" DROP CONSTRAINT IF EXISTS "CHK_transactions_unmatched_reason";
    ALTER TABLE "transactions" ADD CONSTRAINT "CHK_transactions_unmatched_reason"
      CHECK ("unmatched_reason" IS NULL OR "unmatched_reason" IN ('NO_CODE','CODE_NOT_FOUND','ORDER_NOT_AWAITING_PAYMENT','PAYMENT_DEADLINE_PASSED','INSUFFICIENT_AMOUNT','ADDON_NOT_PAYABLE','ADDON_INSUFFICIENT','DEPOSIT_NOT_PENDING','DEPOSIT_EXPIRED','DEPOSIT_INSUFFICIENT','OUT_NO_CODE','OUT_CODE_NOT_FOUND','OUT_AMOUNT_MISMATCH','OUT_DUPLICATE'));
  END IF;
END $$;

-- Lệnh đã chuyển trước tính năng này đều do admin bấm tay.
UPDATE "disbursements" SET "paid_source" = 'ADMIN' WHERE "status" = 'PAID' AND "paid_source" IS NULL;

-- Lệnh đang chờ chuyển: sinh mã để QR mới mang mã và webhook tự khớp được. md5 trộn id → không đụng UNIQUE.
UPDATE "disbursements"
   SET "payout_code" = 'GIAINGAN' || upper(substr(md5(random()::text || "id"::text), 1, 8))
 WHERE "status" = 'PENDING' AND "payout_code" IS NULL;

COMMIT;
