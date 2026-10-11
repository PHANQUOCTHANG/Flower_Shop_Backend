import { Router } from "express";
import { z } from "zod";
import * as reviewController from "./review.controller";
import { CreateReviewSchema, UpdateReviewVisibilitySchema, ReplyReviewSchema } from "./review.request";
import validationMiddleware from "@/middleware/validate.middleware";
import { requireAuth } from "@/middleware/auth.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { uploadReviewMedia } from "@/middleware/upload.middleware";
import { apiActionRateLimiter, uploadRateLimiter } from "@/middleware/rateLimiter.middleware";
import { IdParamSchema } from "@/utils/validation";

const router = Router();

const ProductIdParamSchema = z.object({
  productId: z.string().uuid("ID sản phẩm không hợp lệ"),
});

// --- Công khai ---
router.get("/product/slug/:slug", reviewController.getReviewsByProductSlug);
router.get("/product/:productId", validationMiddleware(ProductIdParamSchema, "params"), reviewController.getProductReviews);

// --- Quản trị (đặt trước /:id) ---
router.get("/admin", requireAuth, requirePermission(PERMISSIONS.REVIEW_MODERATE), reviewController.listAdmin);

// --- Cần đăng nhập ---
router.get("/me/pending", requireAuth, reviewController.getMyPending);

router.post(
  "/",
  requireAuth,
  apiActionRateLimiter,
  uploadRateLimiter,
  uploadReviewMedia,
  validationMiddleware(CreateReviewSchema, "body"),
  reviewController.createReview,
);

router.patch(
  "/:id/visibility",
  requireAuth,
  requirePermission(PERMISSIONS.REVIEW_MODERATE),
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(UpdateReviewVisibilitySchema),
  reviewController.setVisibility,
);

router.patch(
  "/:id/reply",
  requireAuth,
  requirePermission(PERMISSIONS.REVIEW_MODERATE),
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(ReplyReviewSchema),
  reviewController.reply,
);

router.delete("/:id", requireAuth, validationMiddleware(IdParamSchema, "params"), reviewController.deleteReview);

export default router;
