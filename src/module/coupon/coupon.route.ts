import { Router, Request, Response } from "express";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import validationMiddleware from "@/middleware/validate.middleware";
import { requireAuth } from "@/middleware/auth.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { IdParamSchema, firstString } from "@/utils/validation";
import { couponService } from "@/config/container";
import { CreateCouponSchema, UpdateCouponSchema } from "./coupon.request";
import { actorOf } from "@/utils/actor";

const router = Router();

router.use(requireAuth, requirePermission(PERMISSIONS.COUPON_WRITE));

router.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const status = firstString(req.query.status);
    const result = await couponService.list({
      page: Number(firstString(req.query.page)) || 1,
      limit: Number(firstString(req.query.limit)) || 20,
      search: firstString(req.query.search),
      status: status === "active" || status === "inactive" || status === "expired" ? status : undefined,
    });
    return res.status(200).json(ApiResponse.paginate(result));
  }),
);

router.post(
  "/",
  validationMiddleware(CreateCouponSchema),
  asyncHandler(async (req: Request, res: Response) => {
    return res.status(201).json(ApiResponse.success(await couponService.create(req.body, actorOf(req)), "Đã tạo mã giảm giá"));
  }),
);

router.patch(
  "/:id",
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(UpdateCouponSchema),
  asyncHandler(async (req: Request, res: Response) => {
    return res.status(200).json(ApiResponse.success(await couponService.update(req.params.id as string, req.body, actorOf(req)), "Đã cập nhật"));
  }),
);

router.delete(
  "/:id",
  validationMiddleware(IdParamSchema, "params"),
  asyncHandler(async (req: Request, res: Response) => {
    await couponService.remove(req.params.id as string, actorOf(req));
    return res.status(200).json(ApiResponse.success(null, "Đã xoá / vô hiệu hoá mã giảm giá"));
  }),
);

export default router;
