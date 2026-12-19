import { Router } from "express";
import * as categoryCtrl from "./category.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import {
  CreateCategorySchema,
  UpdateCategorySchema,
  CategoryIdParamSchema,
  ReorderCategoriesSchema,
} from "./category.request";
import { requireAuth, optionalAuth } from "@/middleware/auth.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { uploadCategoryThumbnail } from "@/middleware/upload.middleware";

const router = Router();
const canWrite = requirePermission(PERMISSIONS.CATEGORY_WRITE);

// GET danh sách (khách: chỉ active, sắp theo sortOrder) & POST tạo danh mục
router
  .route("/")
  .get(optionalAuth, categoryCtrl.getCategories)
  .post(requireAuth, canWrite, uploadCategoryThumbnail, validationMiddleware(CreateCategorySchema), categoryCtrl.createCategory);

// GET cây danh mục (menu / sidebar lọc)
router.get("/tree", optionalAuth, categoryCtrl.getTree);

// GET theo slug (trang danh mục)
router.get("/slug/:slug", categoryCtrl.getBySlug);

// PATCH đổi thứ tự / cha (kéo thả ở admin) — đặt trước /:id
router.patch("/reorder", requireAuth, canWrite, validationMiddleware(ReorderCategoriesSchema), categoryCtrl.reorder);

// PATCH cập nhật & DELETE xóa danh mục theo ID
router
  .route("/:id")
  .patch(
    requireAuth,
    canWrite,
    uploadCategoryThumbnail,
    validationMiddleware(CategoryIdParamSchema, "params"),
    validationMiddleware(UpdateCategorySchema),
    categoryCtrl.updateCategory,
  )
  .delete(requireAuth, canWrite, validationMiddleware(CategoryIdParamSchema, "params"), categoryCtrl.deleteCategory);

export default router;
