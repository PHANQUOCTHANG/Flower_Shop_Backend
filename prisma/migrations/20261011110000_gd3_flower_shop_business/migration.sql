-- GĐ3: nghiệp vụ shop hoa — các khoản tiền tách riêng, ngày/khung giờ giao, người gửi/thiệp,
-- địa chỉ có cấu trúc, tồn kho, điểm đánh giá, phí ship theo vùng, mã giảm giá.

-- orders
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "shipping_fee" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "surcharge" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "coupon_code" VARCHAR(30);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_date" DATE;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_slot" VARCHAR(30);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "sender_name" VARCHAR(150);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "sender_phone" VARCHAR(20);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "is_anonymous" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "card_message" VARCHAR(500);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "call_before_delivery" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "province_code" VARCHAR(10);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "province_name" VARCHAR(100);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "district_code" VARCHAR(10);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "district_name" VARCHAR(100);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "ward_code" VARCHAR(10);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "ward_name" VARCHAR(100);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "street_detail" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "internal_note" TEXT;
-- Đơn cũ: tạm tính = tổng (chưa có phí ship / giảm giá); lời chúc cũ nằm trong note
UPDATE "orders" SET "subtotal" = "total_price" WHERE "subtotal" = 0;
CREATE INDEX IF NOT EXISTS "orders_delivery_date_idx" ON "orders"("delivery_date");

-- products
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "meta_title" VARCHAR(255);
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "meta_description" VARCHAR(500);
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "is_available" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "stock_quantity" INTEGER;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "rating_avg" DECIMAL(2,1) NOT NULL DEFAULT 0;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "rating_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "sold_count" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "products_status_deleted_at_created_at_idx" ON "products"("status", "deleted_at", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "products_sold_count_idx" ON "products"("sold_count");

-- Backfill điểm đánh giá & số đã bán từ dữ liệu hiện có
UPDATE "products" p SET
  "rating_avg" = COALESCE(r.avg_rating, 0),
  "rating_count" = COALESCE(r.cnt, 0)
FROM (
  SELECT product_id, ROUND(AVG(rating)::numeric, 1) AS avg_rating, COUNT(*) AS cnt
  FROM reviews WHERE is_visible = true AND deleted_at IS NULL
  GROUP BY product_id
) r WHERE r.product_id = p.id;

UPDATE "products" p SET "sold_count" = COALESCE(s.qty, 0)
FROM (
  SELECT oi.product_id, SUM(oi.quantity) AS qty
  FROM order_items oi JOIN orders o ON o.id = oi.order_id
  WHERE o.status = 'completed'
  GROUP BY oi.product_id
) s WHERE s.product_id = p.id;

-- reviews
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "order_item_id" TEXT;
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "reply" TEXT;
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "replied_at" TIMESTAMPTZ;
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "replied_by_id" TEXT;
-- Gắn đánh giá cũ với dòng đơn tương ứng (nếu có orderId)
UPDATE "reviews" r SET "order_item_id" = oi."id"
FROM "order_items" oi
WHERE r."order_item_id" IS NULL AND r."order_id" IS NOT NULL
  AND oi."order_id" = r."order_id" AND oi."product_id" = r."product_id"
  AND NOT EXISTS (SELECT 1 FROM "reviews" r2 WHERE r2."order_item_id" = oi."id");
CREATE UNIQUE INDEX IF NOT EXISTS "reviews_order_item_id_key" ON "reviews"("order_item_id");
CREATE INDEX IF NOT EXISTS "reviews_product_id_is_visible_created_at_idx" ON "reviews"("product_id", "is_visible", "created_at" DESC);

-- shipping_zones
CREATE TABLE IF NOT EXISTS "shipping_zones" (
    "id" TEXT NOT NULL,
    "province_code" VARCHAR(10) NOT NULL,
    "province_name" VARCHAR(100) NOT NULL,
    "district_code" VARCHAR(10),
    "district_name" VARCHAR(100),
    "fee" DECIMAL(12,2) NOT NULL,
    "express_fee" DECIMAL(12,2),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "shipping_zones_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "shipping_zones_province_code_district_code_key" ON "shipping_zones"("province_code", "district_code");
CREATE INDEX IF NOT EXISTS "shipping_zones_province_code_idx" ON "shipping_zones"("province_code");

-- coupons
CREATE TABLE IF NOT EXISTS "coupons" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "description" VARCHAR(255),
    "type" VARCHAR(20) NOT NULL,
    "value" DECIMAL(12,2) NOT NULL,
    "max_discount" DECIMAL(12,2),
    "min_order_value" DECIMAL(12,2),
    "start_date" TIMESTAMPTZ NOT NULL,
    "end_date" TIMESTAMPTZ NOT NULL,
    "usage_limit" INTEGER,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "per_user_limit" INTEGER NOT NULL DEFAULT 1,
    "first_order_only" BOOLEAN NOT NULL DEFAULT false,
    "exclude_sale_items" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "coupons_code_key" ON "coupons"("code");
CREATE INDEX IF NOT EXISTS "coupons_is_active_start_date_end_date_idx" ON "coupons"("is_active", "start_date", "end_date");

CREATE TABLE IF NOT EXISTS "coupon_redemptions" (
    "id" TEXT NOT NULL,
    "coupon_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "released_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "coupon_redemptions_order_id_key" ON "coupon_redemptions"("order_id");
CREATE INDEX IF NOT EXISTS "coupon_redemptions_coupon_id_user_id_idx" ON "coupon_redemptions"("coupon_id", "user_id");
DO $$ BEGIN
  ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
