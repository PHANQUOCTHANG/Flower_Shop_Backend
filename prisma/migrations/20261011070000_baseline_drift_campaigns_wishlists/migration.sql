-- Migration "đuổi kịp" (baseline) cho phần schema đã được đưa lên production bằng
-- `prisma db push` mà không có file migration: enum OrderStatus/PaymentStatus,
-- bảng sale_campaigns, sale_campaign_items, wishlists và một số index.
-- Toàn bộ câu lệnh đều idempotent để chạy được cả trên production (đã có) lẫn
-- trên database mới (chưa có).

DO $$ BEGIN
  CREATE TYPE "OrderStatus" AS ENUM ('pending', 'processing', 'shipping', 'completed', 'cancelled', 'pending_payment');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "PaymentStatus" AS ENUM ('unpaid', 'paid', 'refunded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- orders.status / payment_status: chỉ chuyển sang enum nếu đang là varchar (DB mới)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'status' AND data_type <> 'USER-DEFINED') THEN
    ALTER TABLE "orders" ALTER COLUMN "status" DROP DEFAULT;
    ALTER TABLE "orders" ALTER COLUMN "status" TYPE "OrderStatus" USING (lower("status")::"OrderStatus");
    ALTER TABLE "orders" ALTER COLUMN "status" SET DEFAULT 'pending';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'payment_status' AND data_type <> 'USER-DEFINED') THEN
    ALTER TABLE "orders" ALTER COLUMN "payment_status" DROP DEFAULT;
    ALTER TABLE "orders" ALTER COLUMN "payment_status" TYPE "PaymentStatus" USING (lower("payment_status")::"PaymentStatus");
    ALTER TABLE "orders" ALTER COLUMN "payment_status" SET DEFAULT 'unpaid';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "sale_campaigns" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "type" VARCHAR(50) NOT NULL DEFAULT 'FLASH_SALE',
    "status" VARCHAR(50) NOT NULL DEFAULT 'DRAFT',
    "start_date" TIMESTAMPTZ NOT NULL,
    "end_date" TIMESTAMPTZ NOT NULL,
    "banner_url" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deleted_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "sale_campaigns_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "sale_campaign_items" (
    "id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "discount_value" DECIMAL(12,2) NOT NULL,
    "discount_type" VARCHAR(20) NOT NULL DEFAULT 'PERCENTAGE',
    "sale_price" DECIMAL(12,2) NOT NULL,
    "limit_quantity" INTEGER,
    "sold_quantity" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "sale_campaign_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "wishlists" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wishlists_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sale_campaigns_status_idx" ON "sale_campaigns"("status");
CREATE INDEX IF NOT EXISTS "sale_campaigns_start_date_end_date_idx" ON "sale_campaigns"("start_date", "end_date");
CREATE INDEX IF NOT EXISTS "sale_campaigns_deleted_at_idx" ON "sale_campaigns"("deleted_at");
CREATE INDEX IF NOT EXISTS "sale_campaign_items_campaign_id_idx" ON "sale_campaign_items"("campaign_id");
CREATE INDEX IF NOT EXISTS "sale_campaign_items_product_id_idx" ON "sale_campaign_items"("product_id");
CREATE UNIQUE INDEX IF NOT EXISTS "sale_campaign_items_campaign_id_product_id_key" ON "sale_campaign_items"("campaign_id", "product_id");
CREATE INDEX IF NOT EXISTS "wishlists_user_id_idx" ON "wishlists"("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "wishlists_user_id_product_id_key" ON "wishlists"("user_id", "product_id");
CREATE UNIQUE INDEX IF NOT EXISTS "cart_items_cart_id_product_id_key" ON "cart_items"("cart_id", "product_id");
CREATE INDEX IF NOT EXISTS "orders_status_idx" ON "orders"("status");
CREATE INDEX IF NOT EXISTS "orders_payment_status_idx" ON "orders"("payment_status");
CREATE INDEX IF NOT EXISTS "reviews_user_id_product_id_idx" ON "reviews"("user_id", "product_id");

DO $$ BEGIN
  ALTER TABLE "sale_campaign_items" ADD CONSTRAINT "sale_campaign_items_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "sale_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sale_campaign_items" ADD CONSTRAINT "sale_campaign_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "wishlists" ADD CONSTRAINT "wishlists_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "wishlists" ADD CONSTRAINT "wishlists_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
