import { Router } from "express";
import * as userCtrl from "./user.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { uploadAvatar } from "@/middleware/upload.middleware";
import {
  CreateUserSchema,
  UpdateUserSchema,
  UpdateProfileSchema,
  IdParamSchema,
  BlockUserSchema,
  CustomerNoteSchema,
} from "./user.request";

const router = Router();

// ─── Hồ sơ cá nhân (mọi người dùng đã đăng nhập) — đặt TRƯỚC các route admin ──
router.get("/me", userCtrl.getMe);
router.patch("/me", validationMiddleware(UpdateProfileSchema), userCtrl.updateMe);
router.post("/me/avatar", uploadAvatar, userCtrl.updateMyAvatar);

// ─── Khách hàng (ADMIN/STAFF xem; khoá cần quyền riêng) ─────────────────────
router.get("/customers", requirePermission(PERMISSIONS.CUSTOMER_VIEW), userCtrl.getCustomers);
router.get(
  "/:id/summary",
  requirePermission(PERMISSIONS.CUSTOMER_VIEW),
  validationMiddleware(IdParamSchema, "params"),
  userCtrl.getCustomerSummary,
);
router.patch(
  "/:id/block",
  requirePermission(PERMISSIONS.CUSTOMER_BLOCK),
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(BlockUserSchema),
  userCtrl.blockUser,
);
router.patch(
  "/:id/internal-note",
  requirePermission(PERMISSIONS.CUSTOMER_VIEW),
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(CustomerNoteSchema),
  userCtrl.updateInternalNote,
);

// ─── Quản lý tài khoản / nhân viên (chỉ ADMIN) ───────────────────────────────
router
  .route("/")
  .get(requirePermission(PERMISSIONS.USER_MANAGE), userCtrl.getUsers)
  .post(requirePermission(PERMISSIONS.USER_MANAGE), validationMiddleware(CreateUserSchema), userCtrl.createUser);

router.post(
  "/:id/resend-invite",
  requirePermission(PERMISSIONS.USER_MANAGE),
  validationMiddleware(IdParamSchema, "params"),
  userCtrl.resendInvite,
);

router
  .route("/:id")
  .get(requirePermission(PERMISSIONS.USER_MANAGE), validationMiddleware(IdParamSchema, "params"), userCtrl.getUser)
  .patch(
    requirePermission(PERMISSIONS.USER_MANAGE),
    validationMiddleware(IdParamSchema, "params"),
    validationMiddleware(UpdateUserSchema),
    userCtrl.updateUser,
  )
  .delete(requirePermission(PERMISSIONS.USER_MANAGE), validationMiddleware(IdParamSchema, "params"), userCtrl.deleteUser);

export default router;
