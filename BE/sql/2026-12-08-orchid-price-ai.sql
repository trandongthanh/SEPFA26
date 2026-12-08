-- Bảng giá lan AI: chạy trước khi deploy BE production.
-- Có thể chạy lặp lại an toàn.
BEGIN;

CREATE TABLE IF NOT EXISTS "orchid_price_sources" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" varchar(255) NOT NULL,
  "url" text NOT NULL,
  "source_type" varchar(30) NOT NULL DEFAULT 'website',
  "price_scope" text NOT NULL DEFAULT '',
  "default_species" varchar(255),
  "enabled" boolean NOT NULL DEFAULT true,
  "created_by_account_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  "version" integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_orchid_price_sources_url" ON "orchid_price_sources" ("url") WHERE "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS "orchid_price_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "status" varchar(20) NOT NULL DEFAULT 'RUNNING',
  "as_of" date NOT NULL,
  "window_start" date,
  "window_end" date,
  "method" text,
  "report" jsonb,
  "fetched_sources" integer NOT NULL DEFAULT 0,
  "extracted_count" integer NOT NULL DEFAULT 0,
  "source_errors" jsonb,
  "created_by_account_id" uuid NOT NULL,
  "reviewed_by_account_id" uuid,
  "reviewed_at" timestamptz,
  "review_note" text,
  "ai_job_id" varchar(255),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  "version" integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS "IDX_orchid_price_reports_status" ON "orchid_price_reports" ("status");

COMMIT;
