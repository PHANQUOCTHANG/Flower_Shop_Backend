import { Router } from "express";
import * as productCtrl from "./product.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import { uploadProductImages } from "@/middleware/upload.middleware";
import { requireAuth, optionalAuth } from "@/middleware/auth.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { CreateProductSchema, UpdateProductSchema, ProductIdParamSchema, BulkProductSchema } from "./product.request";

const router = Router();
const canView = requirePermission(PERMISSIONS.PRODUCT_VIEW);
const canWrite = requirePermission(PERMISSIONS.PRODUCT_WRITE);

// GET danh sách & POST tạo sản phẩm
router
  .route("/")
  .get(optionalAuth, productCtrl.getProducts)
  .post(requireAuth, canWrite, uploadProductImages, validationMiddleware(CreateProductSchema), productCtrl.createProduct);

// GET sản phẩm theo slug
router.route("/slug/:slug").get(optionalAuth, productCtrl.getProductBySlug);

// GET sản phẩm nhóm theo danh mục
router.route("/grouped-by-category").get(productCtrl.getProductsGroupedByCategory);

// GET thùng rác (đặt trước "/:id")
router.route("/trash").get(requireAuth, canWrite, productCtrl.getTrashProducts);

// PATCH thao tác hàng loạt (đặt trước "/:id")
router.route("/bulk").patch(requireAuth, canWrite, validationMiddleware(BulkProductSchema), productCtrl.bulkUpdate);

// POST nhân bản sản phẩm
router.route("/:id/duplicate").post(
  requireAuth,
  canWrite,
  validationMiddleware(ProductIdParamSchema, "params"),
  productCtrl.duplicateProduct,
);

// DELETE xóa vĩnh viễn (quyền riêng — mặc định chỉ ADMIN)
router.route("/:id/permanent").delete(
  requireAuth,
  requirePermission(PERMISSIONS.PRODUCT_HARD_DELETE),
  validationMiddleware(ProductIdParamSchema, "params"),
  productCtrl.hardDeleteProduct,
);

// PATCH khôi phục từ thùng rác
router.route("/:id/restore").patch(
  requireAuth,
  canWrite,
  validationMiddleware(ProductIdParamSchema, "params"),
  productCtrl.restoreProduct,
);

// GET, PATCH, DELETE sản phẩm theo ID
router
  .route("/:id")
  .get(requireAuth, canView, validationMiddleware(ProductIdParamSchema, "params"), productCtrl.getProduct)
  .patch(
    requireAuth,
    canWrite,
    validationMiddleware(ProductIdParamSchema, "params"),
    uploadProductImages,
    validationMiddleware(UpdateProductSchema),
    productCtrl.updateProduct,
  )
  .delete(requireAuth, canWrite, validationMiddleware(ProductIdParamSchema, "params"), productCtrl.deleteProduct);

export default router;
