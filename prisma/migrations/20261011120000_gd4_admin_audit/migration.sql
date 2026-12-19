-- GĐ4: nhật ký hoạt động có người thực hiện + đối tượng, trạng thái đã đọc theo từng nhân viên,
-- ghi chú nội bộ về khách, sequence sinh SKU. Idempotent để chạy lại được.

-- 0. Tìm kiếm không dấu (dùng ở danh sách khách hàng; GĐ5 dùng cho sản phẩm)
CREATE EXTENSION IF NOT EXISTS unaccent;

-- 1. users.internal_note
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "internal_note" TEXT;

-- 2. activity_logs: actor + entity
ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "actor_id" TEXT;
ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "actor_type" VARCHAR(20) NOT NULL DEFAULT 'SYSTEM';
ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "entity_type" VARCHAR(30);
ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "entity_id" TEXT;

-- Backfill entity từ payload cũ (đơn hàng)
UPDATE "activity_logs"
SET "entity_type" = 'order', "entity_id" = "data"->>'orderId'
WHERE "entity_type" IS NULL AND "data" ? 'orderId';

CREATE INDEX IF NOT EXISTS "activity_logs_actor_id_idx" ON "activity_logs"("actor_id");
CREATE INDEX IF NOT EXISTS "activity_logs_entity_type_entity_id_idx" ON "activity_logs"("entity_type", "entity_id");

-- 3. Đã đọc theo từng nhân viên
CREATE TABLE IF NOT EXISTS "activity_log_reads" (
  "log_id"  TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "read_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activity_log_reads_pkey" PRIMARY KEY ("log_id", "user_id")
);
CREATE INDEX IF NOT EXISTS "activity_log_reads_user_id_idx" ON "activity_log_reads"("user_id");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_log_reads_log_id_fkey') THEN
    ALTER TABLE "activity_log_reads"
      ADD CONSTRAINT "activity_log_reads_log_id_fkey"
      FOREIGN KEY ("log_id") REFERENCES "activity_logs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_log_reads_user_id_fkey') THEN
    ALTER TABLE "activity_log_reads"
      ADD CONSTRAINT "activity_log_reads_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. Sequence sinh SKU (thay cho đếm số sản phẩm — đếm bị trùng khi xoá)
CREATE SEQUENCE IF NOT EXISTS "product_sku_seq" START WITH 1 INCREMENT BY 1;
SELECT setval('product_sku_seq', GREATEST((SELECT COUNT(*) FROM "products"), 1), true);
