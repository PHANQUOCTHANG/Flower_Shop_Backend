import { Router } from "express";
import * as orderCtrl from "./order.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import {
  CheckoutSchema,
  PreviewOrderSchema,
  UpdateOrderStatusSchema,
  CancelOrderSchema,
  AdminCancelOrderSchema,
  UpdatePaymentSchema,
  InternalNoteSchema,
} from "./order.request";
import { checkoutRateLimiter } from "@/middleware/rateLimiter.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { IdParamSchema } from "@/utils/validation";

const router = Router();
const canView = requirePermission(PERMISSIONS.ORDER_VIEW);
const canUpdate = requirePermission(PERMISSIONS.ORDER_UPDATE);

// [POST] Xem trước tiền (CUSTOMER)
router.post("/preview", validationMiddleware(PreviewOrderSchema), orderCtrl.preview);

// [POST] Đặt hàng (CUSTOMER)
router.post("/", checkoutRateLimiter, validationMiddleware(CheckoutSchema), orderCtrl.checkout);

// [GET] Danh sách đơn hàng (ADMIN/STAFF)
router.get("/", canView, orderCtrl.getAllOrders);

// [GET] Tổng quan đầu trang + xuất CSV (ADMIN/STAFF)
router.get("/summary", canView, orderCtrl.getSummary);
router.get("/export", canView, orderCtrl.exportOrders);

// [GET] Thống kê dashboard (chỉ ADMIN)
router.get("/dashboard", requirePermission(PERMISSIONS.DASHBOARD_VIEW), orderCtrl.getDashboard);

// [GET] Danh sách khách hàng (ADMIN/STAFF) — giữ cho frontend cũ; bản mới ở /users/customers
router.get("/customers/list", requirePermission(PERMISSIONS.CUSTOMER_VIEW), orderCtrl.getAllCustomers);

// [GET] Lịch sử đơn hàng của người dùng đang đăng nhập
router.get("/me", orderCtrl.getMyOrders);

// [GET] Trạng thái gọn (polling trang kết quả)
router.get("/:id/status", validationMiddleware(IdParamSchema, "params"), orderCtrl.getOrderStatus);

// [POST] Thanh toán lại đơn online đang chờ
router.post("/:id/pay", validationMiddleware(IdParamSchema, "params"), orderCtrl.retryPayment);

// [GET] Chi tiết đơn hàng
router.get("/:id", validationMiddleware(IdParamSchema, "params"), orderCtrl.getOrderDetail);

// [PATCH] Cập nhật trạng thái đơn hàng (ADMIN/STAFF)
router.patch(
  "/:id",
  canUpdate,
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(UpdateOrderStatusSchema),
  orderCtrl.updateOrderStatus,
);

// [PATCH] Khách hàng hủy đơn hàng
router.patch(
  "/:id/cancel",
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(CancelOrderSchema),
  orderCtrl.cancelOrder,
);

// [PATCH] Admin/Staff huỷ đơn kèm lý do
router.patch(
  "/:id/admin-cancel",
  canUpdate,
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(AdminCancelOrderSchema),
  orderCtrl.adminCancelOrder,
);

// [PATCH] Ghi chú nội bộ (ADMIN/STAFF)
router.patch(
  "/:id/internal-note",
  canUpdate,
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(InternalNoteSchema),
  orderCtrl.updateInternalNote,
);

// [PATCH] Ghi nhận thanh toán / hoàn tiền (quyền riêng — mặc định chỉ ADMIN)
router.patch(
  "/:id/payment",
  requirePermission(PERMISSIONS.ORDER_PAYMENT),
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(UpdatePaymentSchema),
  orderCtrl.updatePayment,
);

export default router;
