import { Request, Response } from "express";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import { userService } from "@/config/container";
import { normalizeQuery } from "@/utils/query";
import { getUserId } from "@/helpers/getUserId";
import { firstString } from "@/utils/validation";
import AppError from "@/utils/appError";

// [POST] /api/v1/users - Tạo người dùng mới
export const createUser = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.create(req.body);

  return res
    .status(201)
    .json(ApiResponse.success(data, "Tạo người dùng thành công"));
});

// [GET] /api/v1/users - Lấy danh sách người dùng (phân trang)
export const getUsers = asyncHandler(async (req: Request, res: Response) => {
  const role = firstString(req.query.role)?.toUpperCase();
  const query = {
    ...normalizeQuery(req.query),
    ...(role && ["CUSTOMER", "ADMIN", "STAFF"].includes(role) ? { role } : {}),
  };
  const result = await userService.findAll(query);

  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/users/:id - Lấy chi tiết người dùng
export const getUser = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.findById(req.params.id as string);

  return res.status(200).json(ApiResponse.success(data));
});

// [PATCH] /api/v1/users/:id - Cập nhật thông tin người dùng
export const updateUser = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.update(req.params.id as string, req.body, getUserId(req));

  return res.status(200).json(ApiResponse.success(data, "Cập nhật thành công"));
});

// [DELETE] /api/v1/users/:id - Xóa mềm người dùng
export const deleteUser = asyncHandler(async (req: Request, res: Response) => {
  await userService.delete(req.params.id as string, getUserId(req));

  return res.status(200).json(ApiResponse.success(null, "Đã xóa người dùng"));
});

// [GET] /api/v1/users/me - Hồ sơ của chính người dùng đang đăng nhập
export const getMe = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.findById(getUserId(req));
  return res.status(200).json(ApiResponse.success(data));
});

// [PATCH] /api/v1/users/me - Tự cập nhật họ tên / số điện thoại
export const updateMe = asyncHandler(async (req: Request, res: Response) => {
  const data = await userService.updateProfile(getUserId(req), req.body);
  return res.status(200).json(ApiResponse.success(data, "Cập nhật hồ sơ thành công"));
});

// [POST] /api/v1/users/me/avatar - Đổi ảnh đại diện (multipart field "avatar")
export const updateMyAvatar = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file?.path) throw new AppError("Vui lòng chọn ảnh đại diện", 400);
  const data = await userService.updateAvatar(getUserId(req), req.file.path);
  return res.status(200).json(ApiResponse.success(data, "Đổi ảnh đại diện thành công"));
});
