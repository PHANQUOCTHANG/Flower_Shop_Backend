import { Router, Request, Response } from "express";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import validationMiddleware from "@/middleware/validate.middleware";
import { requireAuth } from "@/middleware/auth.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { IdParamSchema } from "@/utils/validation";
import { shippingService } from "@/config/container";
import { CreateShippingZoneSchema, UpdateShippingZoneSchema } from "./shipping.request";

const router = Router();

// Công khai: danh sách vùng đang hỗ trợ (để khách biết shop giao tới đâu)
router.get(
  "/zones",
  asyncHandler(async (_req: Request, res: Response) => {
    const zones = await shippingService.listZones();
    return res.status(200).json(ApiResponse.success(zones.filter((z) => z.isActive)));
  }),
);

// Quản trị
router.use(requireAuth, requirePermission(PERMISSIONS.SHIPPING_WRITE));

router.get(
  "/admin/zones",
  asyncHandler(async (_req: Request, res: Response) => {
    return res.status(200).json(ApiResponse.success(await shippingService.listZones()));
  }),
);

router.post(
  "/admin/zones",
  validationMiddleware(CreateShippingZoneSchema),
  asyncHandler(async (req: Request, res: Response) => {
    return res.status(201).json(ApiResponse.success(await shippingService.createZone(req.body), "Đã thêm vùng giao hàng"));
  }),
);

router.patch(
  "/admin/zones/:id",
  validationMiddleware(IdParamSchema, "params"),
  validationMiddleware(UpdateShippingZoneSchema),
  asyncHandler(async (req: Request, res: Response) => {
    return res
      .status(200)
      .json(ApiResponse.success(await shippingService.updateZone(req.params.id as string, req.body), "Đã cập nhật"));
  }),
);

router.delete(
  "/admin/zones/:id",
  validationMiddleware(IdParamSchema, "params"),
  asyncHandler(async (req: Request, res: Response) => {
    await shippingService.deleteZone(req.params.id as string);
    return res.status(200).json(ApiResponse.success(null, "Đã xoá vùng giao hàng"));
  }),
);

export default router;
