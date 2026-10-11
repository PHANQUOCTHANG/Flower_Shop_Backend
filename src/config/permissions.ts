import { Request, Response, NextFunction } from "express";
import AppError from "@/utils/appError";

// Ma trận quyền ADMIN / STAFF (GĐ4 mục 4.1). Mỗi route quản trị kiểm tra một quyền
// cụ thể thay cho requireRole("ADMIN") để có thể nới cho STAFF từng khu vực.
export const PERMISSIONS = {
  ORDER_VIEW: "order:view",
  ORDER_UPDATE: "order:update", // đổi trạng thái, huỷ
  ORDER_PAYMENT: "order:payment", // đánh dấu đã thu / đã hoàn tiền
  CHAT_MANAGE: "chat:manage",
  REVIEW_MODERATE: "review:moderate",
  PRODUCT_VIEW: "product:view",
  PRODUCT_WRITE: "product:write", // thêm/sửa/xoá mềm
  PRODUCT_HARD_DELETE: "product:hard_delete",
  CATEGORY_WRITE: "category:write",
  CAMPAIGN_WRITE: "campaign:write",
  COUPON_WRITE: "coupon:write",
  SHIPPING_WRITE: "shipping:write",
  CUSTOMER_VIEW: "customer:view",
  CUSTOMER_BLOCK: "customer:block",
  DASHBOARD_VIEW: "dashboard:view",
  REPORT_VIEW: "report:view",
  SETTINGS_WRITE: "settings:write",
  USER_MANAGE: "user:manage",
  ACTIVITY_LOG_VIEW: "activity_log:view",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const ALL: Permission[] = Object.values(PERMISSIONS);

export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  ADMIN: ALL,
  STAFF: [
    PERMISSIONS.ORDER_VIEW,
    PERMISSIONS.ORDER_UPDATE,
    PERMISSIONS.CHAT_MANAGE,
    PERMISSIONS.REVIEW_MODERATE,
    PERMISSIONS.PRODUCT_VIEW,
    PERMISSIONS.PRODUCT_WRITE,
    PERMISSIONS.CATEGORY_WRITE,
    PERMISSIONS.CUSTOMER_VIEW,
    PERMISSIONS.ACTIVITY_LOG_VIEW,
  ],
  CUSTOMER: [],
};

export const permissionsOf = (role?: string): Permission[] => ROLE_PERMISSIONS[role ?? ""] ?? [];

export const hasPermission = (role: string | undefined, permission: Permission): boolean =>
  permissionsOf(role).includes(permission);

// Middleware: yêu cầu người gọi có quyền cụ thể
export const requirePermission = (...permissions: Permission[]) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(new AppError("Unauthorized", 401));
    const granted = permissionsOf(req.user.role);
    const ok = permissions.every((p) => granted.includes(p));
    if (!ok) return next(new AppError("Bạn không có quyền thực hiện thao tác này", 403));
    next();
  };
};
