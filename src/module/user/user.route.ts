import { Router } from "express";
import * as userCtrl from "./user.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import { requireRole } from "@/middleware/auth.middleware";
import { uploadAvatar } from "@/middleware/upload.middleware";
import {
  CreateUserSchema,
  UpdateUserSchema,
  UpdateProfileSchema,
  IdParamSchema,
} from "./user.request";

const router = Router();

// ─── Hồ sơ cá nhân (mọi người dùng đã đăng nhập) — đặt TRƯỚC các route admin ──
router.get("/me", userCtrl.getMe);
router.patch("/me", validationMiddleware(UpdateProfileSchema), userCtrl.updateMe);
router.post("/me/avatar", uploadAvatar, userCtrl.updateMyAvatar);

// ─── Quản trị (ADMIN) ────────────────────────────────────────────────────────
router
  .route("/")
  .get(requireRole("ADMIN"), userCtrl.getUsers)
  .post(
    requireRole("ADMIN"),
    validationMiddleware(CreateUserSchema),
    userCtrl.createUser,
  );

router
  .route("/:id")
  .get(requireRole("ADMIN"), validationMiddleware(IdParamSchema, "params"), userCtrl.getUser)
  .patch(
    requireRole("ADMIN"),
    validationMiddleware(IdParamSchema, "params"),
    validationMiddleware(UpdateUserSchema),
    userCtrl.updateUser,
  )
  .delete(
    requireRole("ADMIN"),
    validationMiddleware(IdParamSchema, "params"),
    userCtrl.deleteUser,
  );

export default router;
