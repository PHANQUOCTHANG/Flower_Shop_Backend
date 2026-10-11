import { Router } from "express";
import { z } from "zod";
import * as wishlistController from "./wishlist.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import { apiActionRateLimiter } from "@/middleware/rateLimiter.middleware";

const router = Router();

const ToggleWishlistSchema = z.object({
  productId: z.string().uuid("ID sản phẩm không hợp lệ"),
});

// requireAuth đã được apply tại index.route.ts

// Lấy danh sách sản phẩm yêu thích (có phân trang)
router.get("/", wishlistController.getWishlist);

// Lấy danh sách productId (để FE check trạng thái yêu thích)
router.get("/ids", wishlistController.getWishlistIds);

// Toggle thêm/xóa khỏi wishlist
router.post("/toggle", apiActionRateLimiter, validationMiddleware(ToggleWishlistSchema), wishlistController.toggleWishlist);

export default router;
