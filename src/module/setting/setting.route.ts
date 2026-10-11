import { Router } from "express";
import * as settingCtrl from "./setting.controller";
import { requireAuth } from "@/middleware/auth.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { uploadSettingImage } from "@/middleware/upload.middleware";
import { uploadRateLimiter } from "@/middleware/rateLimiter.middleware";

const router = Router();

// Công khai cho storefront — chỉ các khoá được đánh dấu public
router.get("/", settingCtrl.getPublicSettings);

// Quản trị
router.use(requireAuth, requirePermission(PERMISSIONS.SETTINGS_WRITE));
router.get("/admin", settingCtrl.getAllSettings);
router.put("/:key", settingCtrl.updateSetting);
router.post("/upload-image", uploadRateLimiter, uploadSettingImage, settingCtrl.uploadImage);

export default router;
