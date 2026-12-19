import { Request, Response } from "express";
import settingService from "./setting.service";
import { ApiResponse } from "@/utils/apiResponse";
import asyncHandler from "@/utils/asyncHandler";
import AppError from "@/utils/appError";
import { activityLogService } from "@/config/container";
import { actorOf } from "@/utils/actor";

// [GET] /settings — công khai (storefront)
export const getPublicSettings = asyncHandler(async (_req: Request, res: Response) => {
  const settings = await settingService.getPublicSettings();
  return res.status(200).json(ApiResponse.success(settings, "Lấy cấu hình thành công"));
});

// [GET] /settings/admin — toàn bộ (ADMIN)
export const getAllSettings = asyncHandler(async (_req: Request, res: Response) => {
  const settings = await settingService.getAllSettings();
  return res.status(200).json(ApiResponse.success(settings, "Lấy cấu hình thành công"));
});

// [PUT] /settings/:key
export const updateSetting = asyncHandler(async (req: Request, res: Response) => {
  const key = req.params.key as string;
  const updated = await settingService.updateSetting(key, req.body);
  const actor = actorOf(req);
  await activityLogService.record({
    type: "SETTING_UPDATED",
    message: `Cập nhật cài đặt "${key}"`,
    actorId: actor.id,
    actorType: actor.type,
    entityType: "setting",
    entityId: key,
  });
  return res.status(200).json(ApiResponse.success(updated, "Cập nhật thành công"));
});

// [POST] /settings/upload-image
export const uploadImage = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw new AppError("Không có file nào được tải lên", 400);
  return res
    .status(200)
    .json(ApiResponse.success({ url: req.file.path, publicId: req.file.filename }, "Upload ảnh thành công"));
});
