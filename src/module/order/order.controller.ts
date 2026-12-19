import { Request, Response } from "express";
import { orderService } from "@/config/container";
import { ApiResponse } from "@/utils/apiResponse";
import { normalizeQuery } from "@/utils/query";
import asyncHandler from "@/utils/asyncHandler";
import { getUserId } from "@/helpers/getUserId";
import { normalizeQueryOrder, OrderQuery } from "@/module/order/order.type";
import { TransitionActor } from "./order.repository";

const clientIp = (req: Request): string => {
  const forwarded = req.headers["x-forwarded-for"];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0];
  return (first || req.ip || "127.0.0.1").trim();
};

const actorOf = (req: Request): TransitionActor => ({
  type: req.user?.role === "ADMIN" || req.user?.role === "STAFF" ? "ADMIN" : "CUSTOMER",
  id: req.user?.userId ?? null,
});

// [POST] /api/v1/orders/preview - Xem trước tiền (tạm tính, phí giao, phụ thu, mã giảm giá)
export const preview = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const data = await orderService.preview(userId, req.body);
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json(ApiResponse.success(data));
});

// [PATCH] /api/v1/orders/:id/internal-note - Ghi chú nội bộ (nhân viên)
export const updateInternalNote = asyncHandler(async (req: Request, res: Response) => {
  const data = await orderService.updateInternalNote(req.params.id as string, req.body.internalNote ?? null);
  return res.status(200).json(ApiResponse.success(data, "Đã lưu ghi chú nội bộ"));
});

// [POST] /api/v1/orders - Đặt hàng (đồng bộ, mọi phương thức)
export const checkout = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const headerKey = req.header("Idempotency-Key")?.trim();
  const dto = { ...req.body, idempotencyKey: req.body.idempotencyKey ?? headerKey ?? undefined };

  const result = await orderService.checkout(userId, dto, clientIp(req));

  return res.status(result.reused ? 200 : 201).json({
    status: "success",
    message: result.paymentUrl
      ? "Đơn hàng đang chờ thanh toán"
      : "Đặt hàng thành công",
    data: {
      orderId: result.order.id,
      orderCode: result.order.orderCode,
      status: result.order.status,
      paymentMethod: result.order.paymentMethod,
      totalPrice: result.order.totalPrice,
      paymentUrl: result.paymentUrl,
      saleFallbackProductIds: result.saleFallbackProductIds,
      reused: result.reused,
    },
  });
});

// [POST] /api/v1/orders/:id/pay - Thanh toán lại đơn online đang chờ
export const retryPayment = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const result = await orderService.retryPayment(req.params.id as string, userId, clientIp(req));
  return res.status(200).json(ApiResponse.success(result, "Đã tạo lại liên kết thanh toán"));
});

// [GET] /api/v1/orders/:id/status - Trạng thái gọn cho trang kết quả (polling)
export const getOrderStatus = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const data = await orderService.getStatus(req.params.id as string, userId, req.user?.role ?? "CUSTOMER");
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json(ApiResponse.success(data));
});

// [GET] /api/v1/orders/me - Lịch sử đơn hàng
export const getMyOrders = asyncHandler(async (req: Request, res: Response) => {
  const query: OrderQuery = normalizeQueryOrder(req.query);
  const userId = getUserId(req);
  const result = await orderService.findByUserId(userId, query);
  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/orders/:id - Chi tiết đơn hàng
export const getOrderDetail = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const data = await orderService.findById(req.params.id as string, userId, req.user?.role);
  // Ghi chú nội bộ chỉ dành cho nhân viên
  if (req.user?.role !== "ADMIN" && req.user?.role !== "STAFF") delete data.internalNote;
  return res.status(200).json(ApiResponse.success(data));
});

// [GET] /api/v1/orders/summary - Tổng quan đầu trang (đếm theo trạng thái + hôm nay)
export const getSummary = asyncHandler(async (_req: Request, res: Response) => {
  const data = await orderService.getSummary();
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json(ApiResponse.success(data));
});

// [GET] /api/v1/orders/export - CSV theo bộ lọc hiện tại
export const exportOrders = asyncHandler(async (req: Request, res: Response) => {
  const query: OrderQuery = normalizeQueryOrder(req.query);
  const csv = await orderService.exportCsv(query);
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="don-hang-${stamp}.csv"`);
  return res.status(200).send(csv);
});

// [GET] /api/v1/orders - Danh sách đơn hàng (admin)
export const getAllOrders = asyncHandler(async (req: Request, res: Response) => {
  const query: OrderQuery = normalizeQueryOrder(req.query);
  const result = await orderService.findAll(query);
  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/orders/customers/list - Danh sách khách hàng (admin)
export const getAllCustomers = asyncHandler(async (req: Request, res: Response) => {
  const query = normalizeQuery(req.query);
  const tier = Array.isArray(req.query.tier) ? String(req.query.tier[0]) : (req.query.tier as string | undefined);
  const status = Array.isArray(req.query.status) ? String(req.query.status[0]) : (req.query.status as string | undefined);
  const result = await orderService.findAllCustomers({ ...query, tier, status });
  return res.status(200).json(ApiResponse.paginate(result));
});

// [PATCH] /api/v1/orders/:id - Cập nhật trạng thái (admin)
export const updateOrderStatus = asyncHandler(async (req: Request, res: Response) => {
  const data = await orderService.updateStatus(req.params.id as string, req.body.status, actorOf(req));
  return res.status(200).json(ApiResponse.success(data, "Cập nhật trạng thái thành công"));
});

// [PATCH] /api/v1/orders/:id/cancel - Khách hàng hủy đơn hàng
export const cancelOrder = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const data = await orderService.cancelOrder(req.params.id as string, userId, req.body?.reason);
  return res.status(200).json(ApiResponse.success(data, "Hủy đơn hàng thành công"));
});

// [PATCH] /api/v1/orders/:id/admin-cancel - Admin/Staff huỷ đơn kèm lý do
export const adminCancelOrder = asyncHandler(async (req: Request, res: Response) => {
  const data = await orderService.adminCancelOrder(req.params.id as string, req.body.reason, actorOf(req));
  return res.status(200).json(ApiResponse.success(data, "Đã huỷ đơn hàng"));
});

// [PATCH] /api/v1/orders/:id/payment - Admin ghi nhận đã thu tiền / đã hoàn tiền
export const updatePayment = asyncHandler(async (req: Request, res: Response) => {
  const data = await orderService.updatePayment(req.params.id as string, req.body, actorOf(req));
  return res.status(200).json(ApiResponse.success(data, "Cập nhật thanh toán thành công"));
});

// [GET] /api/v1/orders/dashboard - Thống kê dashboard (admin)
export const getDashboard = asyncHandler(async (_req: Request, res: Response) => {
  const data = await orderService.getDashboardStats();
  return res.status(200).json(ApiResponse.success(data));
});
