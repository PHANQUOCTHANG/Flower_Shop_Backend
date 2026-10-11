-- GĐ0: tách trạng thái khoá tài khoản, OTP theo mục đích, snapshot dòng hàng,
-- và chặn xoá cứng sản phẩm đã có đơn/đánh giá.

-- 0.13 Tách "bị khoá" khỏi "chưa kích hoạt"
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "blocked_at" TIMESTAMPTZ;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "blocked_reason" TEXT;
-- Backfill: tài khoản đã xác thực email nhưng is_active = false trước đây là tài khoản bị khoá
UPDATE "users" SET "blocked_at" = now(), "is_active" = true
WHERE "is_active" = false AND "email_verified" = true AND "blocked_at" IS NULL;

-- 0.13 OTP theo mục đích + đếm số lần nhập sai
ALTER TABLE "otps" ADD COLUMN IF NOT EXISTS "purpose" VARCHAR(30) NOT NULL DEFAULT 'RESET_PASSWORD';
ALTER TABLE "otps" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "otps_email_purpose_idx" ON "otps"("email", "purpose");
-- OTP cũ không rõ mục đích: vô hiệu hoá để tránh dùng chéo
DELETE FROM "otps";

-- 0.19 Snapshot dòng hàng
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "product_name" VARCHAR(255);
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "product_thumbnail" TEXT;
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "product_sku" VARCHAR(100);
UPDATE "order_items" oi
SET "product_name" = p."name", "product_thumbnail" = p."thumbnail_url", "product_sku" = p."sku"
FROM "products" p WHERE p."id" = oi."product_id" AND oi."product_name" IS NULL;

-- 0.19 Không cho xoá cứng sản phẩm còn dòng đơn / đánh giá
ALTER TABLE "order_items" DROP CONSTRAINT IF EXISTS "order_items_product_id_fkey";
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reviews" DROP CONSTRAINT IF EXISTS "reviews_product_id_fkey";
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
