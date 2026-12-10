-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — Expert Support Real-time Chat
-- Tạo bảng:
--   - expert_conversations: hội thoại 1-1 giữa Customer và Provider (hỗ trợ chuyên gia)
--   - expert_messages:      tin nhắn real-time (TEXT / IMAGE), trạng thái đã đọc & client idempotency
-- Cập nhật CHECK constraint trên bảng notifications cho 'EXPERT_CHAT_MESSAGE' / 'EXPERT_CHAT'.
--
-- Chạy (thư mục BE): psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-07-expert-chats.sql
-- Idempotent: có thể chạy lại nhiều lần không lỗi.
-- =====================================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS "expert_conversations" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "customer_account_id" uuid NOT NULL,
  "provider_id" uuid NOT NULL,
  "provider_account_id" uuid NOT NULL,
  "status" character varying(20) NOT NULL DEFAULT 'OPEN',
  "subject" character varying(200),
  "last_message_id" uuid,
  "last_message_preview" character varying(300),
  "last_message_at" TIMESTAMP WITH TIME ZONE,
  "last_message_sender_account_id" uuid,
  "customer_unread_count" integer NOT NULL DEFAULT 0,
  "provider_unread_count" integer NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "deleted_at" TIMESTAMP WITH TIME ZONE,
  "version" integer NOT NULL DEFAULT 1,
  CONSTRAINT "PK_expert_conversations_id" PRIMARY KEY ("id"),
  CONSTRAINT "FK_expert_conversations_customer_account"
    FOREIGN KEY ("customer_account_id") REFERENCES "accounts"("id") ON DELETE CASCADE,
  CONSTRAINT "FK_expert_conversations_provider"
    FOREIGN KEY ("provider_id") REFERENCES "provider_profiles"("id") ON DELETE CASCADE,
  CONSTRAINT "FK_expert_conversations_provider_account"
    FOREIGN KEY ("provider_account_id") REFERENCES "accounts"("id") ON DELETE CASCADE,
  CONSTRAINT "CHK_expert_conversations_status"
    CHECK ("status" IN ('OPEN', 'CLOSED')),
  CONSTRAINT "CHK_expert_conversations_unread"
    CHECK ("customer_unread_count" >= 0 AND "provider_unread_count" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_expert_conversations_customer_provider"
  ON "expert_conversations" ("customer_account_id", "provider_id");

CREATE INDEX IF NOT EXISTS "IDX_expert_conversations_customer_last"
  ON "expert_conversations" ("customer_account_id", "last_message_at" DESC);

CREATE INDEX IF NOT EXISTS "IDX_expert_conversations_provider_last"
  ON "expert_conversations" ("provider_account_id", "last_message_at" DESC);

CREATE TABLE IF NOT EXISTS "expert_messages" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "conversation_id" uuid NOT NULL,
  "sender_account_id" uuid NOT NULL,
  "sender_role" character varying(20) NOT NULL,
  "message_type" character varying(20) NOT NULL DEFAULT 'TEXT',
  "content" text,
  "attachment_url" character varying(1000),
  "client_message_id" character varying(100),
  "is_read" boolean NOT NULL DEFAULT false,
  "read_at" TIMESTAMP WITH TIME ZONE,
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_expert_messages_id" PRIMARY KEY ("id"),
  CONSTRAINT "FK_expert_messages_conversation"
    FOREIGN KEY ("conversation_id") REFERENCES "expert_conversations"("id") ON DELETE CASCADE,
  CONSTRAINT "FK_expert_messages_sender_account"
    FOREIGN KEY ("sender_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT,
  CONSTRAINT "CHK_expert_messages_sender_role"
    CHECK ("sender_role" IN ('CUSTOMER', 'PROVIDER')),
  CONSTRAINT "CHK_expert_messages_type"
    CHECK ("message_type" IN ('TEXT', 'IMAGE')),
  CONSTRAINT "CHK_expert_messages_read_state"
    CHECK (
      ("is_read" = false AND "read_at" IS NULL)
      OR ("is_read" = true AND "read_at" IS NOT NULL)
    ),
  CONSTRAINT "CHK_expert_messages_body"
    CHECK (
      ("message_type" = 'TEXT' AND "content" IS NOT NULL AND length(btrim("content")) > 0)
      OR ("message_type" = 'IMAGE' AND "attachment_url" IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS "IDX_expert_messages_conv_created"
  ON "expert_messages" ("conversation_id", "created_at" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "IDX_expert_messages_conv_unread"
  ON "expert_messages" ("conversation_id", "sender_account_id")
  WHERE "is_read" = false;

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_expert_messages_client_id"
  ON "expert_messages" ("conversation_id", "sender_account_id", "client_message_id")
  WHERE "client_message_id" IS NOT NULL;

-- Cập nhật CHECK constraint trên bảng notifications cho loại thông báo chat chuyên gia.
DO $$
DECLARE
  r record;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'notifications'
  ) THEN
    -- Xóa mọi CHECK cũ trên cột type / ref_entity (kể cả tên hash CHK_<hex> do TypeORM từng tạo).
    FOR r IN
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'notifications'::regclass
        AND contype = 'c'
    LOOP
      IF r.def ~ '\mtype\M' AND r.conname <> 'CHK_notifications_type' THEN
        EXECUTE format('ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS %I', r.conname);
      ELSIF r.def ~ '\mref_entity\M' AND r.conname <> 'CHK_notifications_ref_entity' THEN
        EXECUTE format('ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS %I', r.conname);
      END IF;
    END LOOP;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'notifications'::regclass
        AND conname = 'CHK_notifications_type'
        AND pg_get_constraintdef(oid) LIKE '%EXPERT_CHAT_MESSAGE%'
    ) THEN
      ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS "CHK_notifications_type";
      ALTER TABLE "notifications" ADD CONSTRAINT "CHK_notifications_type"
        CHECK ("type" IN (
          'ORDER_SUBMITTED',
          'ORDER_ACCEPTED',
          'ORDER_REJECTED',
          'ORDER_EXPIRED',
          'AGREEMENT_SIGNED_BY_PARTNER',
          'AGREEMENT_COMPLETED',
          'ORDER_PAID',
          'HANDOVER_STARTED',
          'HANDOVER_AWAITING_CONFIRM',
          'HANDOVER_CONFIRMED',
          'SECURITY_DEPOSIT_PAID',
          'ORDER_CANCELLED',
          'RETURN_STARTED',
          'RETURN_AWAITING_CONFIRM',
          'RETURN_CANCELLED',
          'ORDER_COMPLETED',
          'CARE_REPORT_SUBMITTED',
          'ADDON_PROPOSED',
          'ADDON_ACCEPTED',
          'ADDON_REJECTED',
          'ADDON_PAID',
          'ADDON_COMPLETED',
          'DISPUTE_OPENED',
          'DISPUTE_EVIDENCE_ADDED',
          'DISPUTE_OFFER_CREATED',
          'DISPUTE_OFFER_ACCEPTED',
          'DISPUTE_WITHDRAWN',
          'DISPUTE_ESCALATED',
          'DISPUTE_RESOLVED',
          'DISBURSEMENT_PAID',
          'PROVIDER_VERIFIED',
          'CUSTOMER_VERIFIED',
          'PACKAGE_VERIFIED',
          'PROFILE_SUBMITTED_FOR_REVIEW',
          'VIDEO_CALL_MISSED',
          'EXPERT_CHAT_MESSAGE',
          'SYSTEM_ANNOUNCEMENT'
        ));
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'notifications'::regclass
        AND conname = 'CHK_notifications_ref_entity'
        AND pg_get_constraintdef(oid) LIKE '%EXPERT_CHAT%'
    ) THEN
      ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS "CHK_notifications_ref_entity";
      ALTER TABLE "notifications" ADD CONSTRAINT "CHK_notifications_ref_entity"
        CHECK ("ref_entity" IS NULL OR "ref_entity" IN (
          'ORDER',
          'DISPUTE',
          'ADDON',
          'CARE_REPORT',
          'DISBURSEMENT',
          'PROVIDER_PROFILE',
          'CUSTOMER_PROFILE',
          'SERVICE_PACKAGE',
          'VIDEO_CALL',
          'EXPERT_CHAT',
          'SYSTEM'
        ));
    END IF;
  END IF;
END $$;

COMMIT;
