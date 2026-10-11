import { Router } from "express";
import { Request, Response } from "express";
import { z } from "zod";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import { deliveryService } from "@/config/container";
import AppError from "@/utils/appError";

const router = Router();

const DateQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

// [GET] /delivery/slots?date=YYYY-MM-DD — khung giờ còn nhận cho một ngày (công khai)
router.get(
  "/slots",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = DateQuery.safeParse(req.query);
    if (!parsed.success) throw new AppError("Ngày không hợp lệ (YYYY-MM-DD)", 422);
    if (parsed.data.date) {
      return res.status(200).json(ApiResponse.success(await deliveryService.getAvailability(parsed.data.date)));
    }
    return res.status(200).json(ApiResponse.success(await deliveryService.getUpcomingDays(10)));
  }),
);

export default router;
