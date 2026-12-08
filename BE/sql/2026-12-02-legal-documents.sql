-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung)
-- Lưu Điều khoản dịch vụ (TERMS) & Chính sách bảo mật (PRIVACY) và các mục con để Admin
-- có thể Xem / Thêm / Sửa / Xóa / Sắp xếp qua API.
--   legal_documents          = thông tin đầu trang (tiêu đề, lời mở đầu, ngày cập nhật)
--   legal_document_sections  = từng mục điều khoản (tiêu đề, nội dung, icon, highlight, thứ tự)
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-02-legal-documents.sql
-- Seed dữ liệu gốc (sau khi tạo bảng): npm run seed:legal-documents
-- Chạy lại nhiều lần không lỗi. Không ảnh hưởng bảng cũ.
-- =====================================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS "legal_documents" (
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  "version" integer NOT NULL DEFAULT 1,
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "type" varchar(20) NOT NULL,
  "title" varchar(200) NOT NULL,
  "intro" text,
  CONSTRAINT "CHK_legal_documents_type" CHECK ("type" IN ('TERMS','PRIVACY')),
  CONSTRAINT "PK_legal_documents_id" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_legal_documents_type"
  ON "legal_documents" ("type");

CREATE TABLE IF NOT EXISTS "legal_document_sections" (
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  "version" integer NOT NULL DEFAULT 1,
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "document_id" uuid NOT NULL,
  "title" varchar(255) NOT NULL,
  "content" text NOT NULL,
  "icon_key" varchar(40),
  "highlight_variant" varchar(20) NOT NULL DEFAULT 'NONE',
  "sort_order" integer NOT NULL DEFAULT 0,
  "is_active" boolean NOT NULL DEFAULT true,
  CONSTRAINT "CHK_legal_document_sections_highlight" CHECK ("highlight_variant" IN ('NONE','INFO','WARNING')),
  CONSTRAINT "PK_legal_document_sections_id" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "IDX_legal_document_sections_doc_order"
  ON "legal_document_sections" ("document_id", "sort_order");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_legal_document_sections_document') THEN
    ALTER TABLE "legal_document_sections"
      ADD CONSTRAINT "FK_legal_document_sections_document"
      FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;
END $$;

COMMIT;


SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('legal_documents', 'legal_document_sections');