import { Router } from "express";
import * as cartController from "./cart.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import { addToCartSchema, updateQuantitySchema, mergeCartSchema } from "./cart.request";
import { apiActionRateLimiter } from "@/middleware/rateLimiter.middleware";

const router = Router();

// GET giỏ hàng
router.get("/", cartController.getMyCart);

// POST thêm sản phẩm vào giỏ
router.post(
  "/add",
  apiActionRateLimiter,
  validationMiddleware(addToCartSchema),
  cartController.addToCart,
);

// POST gộp giỏ khách vãng lai vào giỏ tài khoản (sau đăng nhập)
router.post(
  "/merge",
  apiActionRateLimiter,
  validationMiddleware(mergeCartSchema),
  cartController.mergeCart,
);

// PATCH cập nhật số lượng sản phẩm
router.patch(
  "/update",
  apiActionRateLimiter,
  validationMiddleware(updateQuantitySchema),
  cartController.updateCartQuantity,
);

// DELETE xóa sản phẩm (/:productId)
router.delete("/items/:productId", cartController.removeItemFromCart);

// DELETE làm trống giỏ hàng
router.delete("/clear", cartController.clearMyCart);

export default router;
