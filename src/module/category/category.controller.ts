import { Request, Response } from "express";
import { categoryService } from "@/config/container";
import { ApiResponse } from "@/utils/apiResponse";
import asyncHandler from "@/utils/asyncHandler";
import { isStaffRole } from "@/middleware/auth.middleware";
import { firstString } from "@/utils/validation";
import { actorOf } from "@/utils/actor";

// [POST] /api/v1/categories - Tạo danh mục mới
export const createCategory = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
  if (req.file) {
    req.body.thumbnailUrl = req.file.path;
    req.body.thumbnailPublicId = req.file.filename;
  }
  const data = await categoryService.create(req.body, actorOf(req));
  return res.status(201).json(ApiResponse.success(data, "Tạo danh mục thành công"));
});

// [GET] /api/v1/categories - Danh sách (khách chỉ thấy active, theo sortOrder)
export const getCategories = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
  const result = await categoryService.findAll(req.query, isStaffRole(req.user?.role));
  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/categories/tree - Cây danh mục
export const getTree = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
  const data = await categoryService.findTree(isStaffRole(req.user?.role));
  return res.status(200).json(ApiResponse.success(data));
});

// [GET] /api/v1/categories/slug/:slug
export const getBySlug = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
  const data = await categoryService.findBySlug(req.params.slug as string);
  return res.status(200).json(ApiResponse.success(data));
});

// [PATCH] /api/v1/categories/reorder
export const reorder = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
  await categoryService.reorder(req.body.items, actorOf(req));
  return res.status(200).json(ApiResponse.success(null, "Đã lưu thứ tự danh mục"));
});

// [PATCH] /api/v1/categories/:id - Cập nhật danh mục
export const updateCategory = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
  const { thumbnailEmpty = false, ...updateBody } = req.body;
  if (req.file) {
    updateBody.thumbnailUrl = req.file.path;
    updateBody.thumbnailPublicId = req.file.filename;
  } else if (thumbnailEmpty) {
    updateBody.thumbnailUrl = null;
    updateBody.thumbnailPublicId = null;
  }
  const data = await categoryService.update(req.params.id as string, updateBody, actorOf(req));
  return res.status(200).json(ApiResponse.success(data, "Cập nhật danh mục thành công"));
});

// [DELETE] /api/v1/categories/:id?moveTo=<id>|detach=true
export const deleteCategory = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
  await categoryService.delete(
    req.params.id as string,
    { moveTo: firstString(req.query.moveTo), detach: firstString(req.query.detach) === "true" },
    actorOf(req),
  );
  return res.status(200).json(ApiResponse.success(null, "Đã xóa danh mục thành công"));
});
