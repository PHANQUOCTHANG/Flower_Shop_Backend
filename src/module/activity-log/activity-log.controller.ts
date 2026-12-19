import { Request, Response } from "express";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import { getUserId } from "@/helpers/getUserId";
import { firstString } from "@/utils/validation";
import { activityLogService } from "@/config/container";
import { ACTIVITY_LOG_TYPES } from "./activity-log.service";

const parseDate = (value?: string) => {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

// GET /activity-logs — trạng thái đã đọc tính theo người đang xem
export const getAll = asyncHandler(async (req: Request, res: Response) => {
  const to = parseDate(firstString(req.query.to));
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(firstString(req.query.to) ?? "")) to.setHours(23, 59, 59, 999);
  const result = await activityLogService.findAll(
    {
      page: Number(firstString(req.query.page)) || 1,
      limit: Number(firstString(req.query.limit)) || 20,
      type: firstString(req.query.type),
      actorId: firstString(req.query.actorId),
      entityType: firstString(req.query.entityType),
      entityId: firstString(req.query.entityId),
      from: parseDate(firstString(req.query.from)),
      to,
      unreadOnly: firstString(req.query.unreadOnly) === "true",
    },
    getUserId(req),
  );
  return res.status(200).json(ApiResponse.paginate(result));
});

// GET /activity-logs/types — nhãn tiếng Việt cho bộ lọc
export const getTypes = asyncHandler(async (_req: Request, res: Response) => {
  return res.status(200).json(ApiResponse.success(ACTIVITY_LOG_TYPES));
});

// GET /activity-logs/unread-count
export const getUnreadCount = asyncHandler(async (req: Request, res: Response) => {
  const count = await activityLogService.countUnread(getUserId(req));
  return res.status(200).json(ApiResponse.success({ count }));
});

// PATCH /activity-logs/:id/read
export const markAsRead = asyncHandler(async (req: Request, res: Response) => {
  const ok = await activityLogService.markAsRead(String(req.params.id), getUserId(req));
  if (!ok) return res.status(404).json({ status: "error", message: "Không tìm thấy log" });
  return res.status(200).json(ApiResponse.success({ id: req.params.id, isReadByMe: true }));
});

// PATCH /activity-logs/read-all
export const markAllAsRead = asyncHandler(async (req: Request, res: Response) => {
  const updated = await activityLogService.markAllAsRead(getUserId(req));
  return res.status(200).json(ApiResponse.success({ updated }));
});
