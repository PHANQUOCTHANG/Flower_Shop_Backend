import { Router } from "express";
import * as ctrl from "./activity-log.controller";
import { requirePermission, PERMISSIONS } from "@/config/permissions";

const router = Router();

// Nhân viên có quyền xem nhật ký (ADMIN/STAFF theo ma trận quyền)
router.use(requirePermission(PERMISSIONS.ACTIVITY_LOG_VIEW));

router.get("/", ctrl.getAll);
router.get("/types", ctrl.getTypes);
router.get("/unread-count", ctrl.getUnreadCount);
router.patch("/read-all", ctrl.markAllAsRead);
router.patch("/:id/read", ctrl.markAsRead);

export default router;
