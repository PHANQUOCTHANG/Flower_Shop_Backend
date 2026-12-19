import { Request, Response } from "express";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import { userService, orderService } from "@/config/container";
import { normalizeQuery } from "@/utils/query";
import { getUserId } from "@/helpers/getUserId";
import { firstString } from "@/utils/validation";
import AppError from "@/utils/appError";
import { actorOf } from "@/utils/actor";

// [POST] /api/v1/users - Tạo người dùng / nhân viên (nhân viên nhận email mời đặt mật khẩu)
export const createUser = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.create(req.body, actorOf(req));
  return res.status(201).json(ApiResponse.success(data, "Tạo người dùng thành công"));
});

// [GET] /api/v1/users - Danh sách người dùng (lọc vai trò / trạng thái)
export const getUsers = asyncHandler(async (req: Request, res: Response) => {
  const role = firstString(req.query.role)?.toUpperCase();
  const status = firstString(req.query.status);
  const query = {
    ...normalizeQuery(req.query),
    ...(role && ["CUSTOMER", "ADMIN", "STAFF"].includes(role) ? { role } : {}),
    ...(status === "active" || status === "blocked" ? { status } : {}),
  };
  const result = await userService.findAll(query);
  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/users/customers - Danh sách khách hàng kèm tổng chi / số đơn / hạng
export const getCustomers = asyncHandler(async (req: Request, res: Response) => {
  const result = await orderService.findAllCustomers({
    ...normalizeQuery(req.query),
    tier: firstString(req.query.tier),
    status: firstString(req.query.status),
  });
  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/users/:id/summary - Hồ sơ khách + thống kê + địa chỉ + đơn gần đây
export const getCustomerSummary = asyncHandler(async (req: Request, res: Response) => {
  const data = await orderService.getCustomerSummary(req.params.id as string);
  return res.status(200).json(ApiResponse.success(data));
});

// [PATCH] /api/v1/users/:id/block - Khoá / mở khoá (thu hồi phiên)
export const blockUser = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.update(
    req.params.id as string,
    { blocked: req.body.blocked, blockedReason: req.body.blocked ? req.body.reason ?? null : null },
    getUserId(req),
  );
  return res.status(200).json(ApiResponse.success(data, req.body.blocked ? "Đã khoá tài khoản" : "Đã mở khoá tài khoản"));
});

// [PATCH] /api/v1/users/:id/internal-note - Ghi chú nội bộ về khách
export const updateInternalNote = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.updateInternalNote(req.params.id as string, req.body.internalNote);
  return res.status(200).json(ApiResponse.success(data, "Đã lưu ghi chú"));
});

// [POST] /api/v1/users/:id/resend-invite - Gửi lại email mời đặt mật khẩu cho nhân viên
export const resendInvite = asyncHandler(async (req: Request, res: Response) => {
  await userService.resendInvite(req.params.id as string);
  return res.status(200).json(ApiResponse.success(null, "Đã gửi lại email hướng dẫn đặt mật khẩu"));
});

// [GET] /api/v1/users/:id
export const getUser = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.findById(req.params.id as string);
  return res.status(200).json(ApiResponse.success(data));
});

// [PATCH] /api/v1/users/:id
export const updateUser = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.update(req.params.id as string, req.body, getUserId(req));
  return res.status(200).json(ApiResponse.success(data, "Cập nhật thành công"));
});

// [DELETE] /api/v1/users/:id
export const deleteUser = asyncHandler(async (req: Request, res: Response) => {
  await userService.delete(req.params.id as string, getUserId(req));
  return res.status(200).json(ApiResponse.success(null, "Đã xóa người dùng"));
});

// [GET] /api/v1/users/me
export const getMe = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.findById(getUserId(req));
  return res.status(200).json(ApiResponse.success(data));
});

// [PATCH] /api/v1/users/me
export const updateMe = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.updateProfile(getUserId(req), req.body);
  return res.status(200).json(ApiResponse.success(data, "Cập nhật hồ sơ thành công"));
});

// [POST] /api/v1/users/me/avatar
export const updateMyAvatar = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file?.path) throw new AppError("Vui lòng chọn ảnh đại diện", 400);
  const data = await userService.updateAvatar(getUserId(req), req.file.path);
  return res.status(200).json(ApiResponse.success(data, "Đổi ảnh đại diện thành công"));
});
