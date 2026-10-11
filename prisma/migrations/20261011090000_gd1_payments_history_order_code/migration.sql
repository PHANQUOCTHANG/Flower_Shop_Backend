-- GĐ1: mã đơn dễ đọc, khoá idempotency, bảng giao dịch thanh toán, lịch sử trạng thái,
-- trạng thái "chờ hoàn tiền", suất flash sale trên dòng hàng.

-- Enum: thêm trạng thái chờ hoàn tiền (PG ≥ 12 cho phép trong transaction)
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'refund_pending' BEFORE 'refunded';

-- Sequence sinh số thứ tự mã đơn
CREATE SEQUENCE IF NOT EXISTS "order_code_seq" START 1;

-- orders: cột mới
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "order_code" VARCHAR(20);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(64);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "paid_at" TIMESTAMPTZ;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMPTZ;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cancel_reason" TEXT;

-- Backfill mã đơn cho đơn cũ theo thứ tự tạo (giờ Việt Nam)
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT id, created_at FROM "orders" WHERE "order_code" IS NULL ORDER BY created_at LOOP
    UPDATE "orders"
    SET "order_code" = 'FL' || to_char(r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYMMDD') || '-' || lpad(nextval('order_code_seq')::text, 4, '0')
    WHERE id = r.id;
  END LOOP;
END $$;

-- paid_at cho đơn đã thanh toán trước đây
UPDATE "orders" SET "paid_at" = "updated_at" WHERE "payment_status" = 'paid' AND "paid_at" IS NULL;
UPDATE "orders" SET "cancelled_at" = "updated_at" WHERE "status" = 'cancelled' AND "cancelled_at" IS NULL;

ALTER TABLE "orders" ALTER COLUMN "order_code" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "orders_order_code_key" ON "orders"("order_code");
CREATE UNIQUE INDEX IF NOT EXISTS "orders_user_id_idempotency_key_key" ON "orders"("user_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "orders_user_id_created_at_idx" ON "orders"("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "orders_status_created_at_idx" ON "orders"("status", "created_at" DESC);

-- order_items: suất flash sale đã giữ
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "campaign_item_id" TEXT;

-- payments
CREATE TABLE IF NOT EXISTS "payments" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "gateway" VARCHAR(20) NOT NULL,
    "txn_ref" VARCHAR(64) NOT NULL,
    "gateway_txn_no" VARCHAR(64),
    "amount" DECIMAL(12,2) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "raw_payload" JSONB,
    "paid_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "payments_txn_ref_key" ON "payments"("txn_ref");
CREATE INDEX IF NOT EXISTS "payments_order_id_idx" ON "payments"("order_id");
CREATE INDEX IF NOT EXISTS "payments_status_idx" ON "payments"("status");
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Backfill: đơn đã trả tiền trước đây → một giao dịch SUCCESS tham chiếu theo id đơn (txnRef cũ = order id)
INSERT INTO "payments" ("id", "order_id", "gateway", "txn_ref", "amount", "status", "paid_at", "created_at", "updated_at")
SELECT gen_random_uuid()::text, o."id", COALESCE(o."payment_method", 'cod'), o."id", o."total_price",
       CASE WHEN o."payment_status" = 'paid' THEN 'SUCCESS' ELSE 'PENDING' END,
       o."paid_at", o."created_at", now()
FROM "orders" o
WHERE NOT EXISTS (SELECT 1 FROM "payments" p WHERE p."order_id" = o."id");

-- order_status_history
CREATE TABLE IF NOT EXISTS "order_status_history" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "from_status" VARCHAR(30),
    "to_status" VARCHAR(30) NOT NULL,
    "actor_id" TEXT,
    "actor_type" VARCHAR(10) NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_status_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "order_status_history_order_id_idx" ON "order_status_history"("order_id");
DO $$ BEGIN
  ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Backfill: một dòng lịch sử "hệ thống" ghi trạng thái hiện tại của đơn cũ
INSERT INTO "order_status_history" ("id", "order_id", "from_status", "to_status", "actor_type", "reason", "created_at")
SELECT gen_random_uuid()::text, o."id", NULL, o."status"::text, 'SYSTEM', 'Khởi tạo lịch sử từ dữ liệu cũ', o."updated_at"
FROM "orders" o
WHERE NOT EXISTS (SELECT 1 FROM "order_status_history" h WHERE h."order_id" = o."id");

-- Index đơn (user_id) được thay bằng index tổng hợp (user_id, created_at)
DROP INDEX IF EXISTS "orders_user_id_idx";
