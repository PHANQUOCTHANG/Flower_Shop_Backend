-- GĐ2: xoay vòng refresh token có cửa sổ dung thứ, một hội thoại mỗi loại cho mỗi khách,
-- publicId cho ảnh danh mục.

ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "replaced_by_token" TEXT;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "replaced_at" TIMESTAMPTZ;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "user_agent" VARCHAR(255);
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "last_used_at" TIMESTAMPTZ;

ALTER TABLE "categories" ADD COLUMN IF NOT EXISTS "thumbnail_public_id" VARCHAR(255);

-- Loại hội thoại
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "kind" VARCHAR(10) NOT NULL DEFAULT 'SHOP';
UPDATE "chats" SET "kind" = 'AI' WHERE "admin_id" = '00000000-0000-0000-0000-000000000000';

-- Gộp các hội thoại trùng (cùng user, cùng loại): giữ hội thoại mới nhất, chuyển tin nhắn sang
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT user_id, kind,
           (array_agg(id ORDER BY last_message_at DESC NULLS LAST, created_at DESC))[1] AS keep_id,
           array_agg(id) AS all_ids
    FROM chats
    GROUP BY user_id, kind
    HAVING count(*) > 1
  LOOP
    UPDATE messages SET chat_id = r.keep_id WHERE chat_id = ANY(r.all_ids) AND chat_id <> r.keep_id;
    DELETE FROM chats WHERE id = ANY(r.all_ids) AND id <> r.keep_id;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "chats_user_id_kind_key" ON "chats"("user_id", "kind");
