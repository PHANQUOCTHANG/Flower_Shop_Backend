import { Router, Request, Response } from "express";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import { requireAuth } from "@/middleware/auth.middleware";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { firstString } from "@/utils/validation";
import { reportService } from "@/config/container";

const router = Router();

router.use(requireAuth, requirePermission(PERMISSIONS.REPORT_VIEW));

// GET /reports/overview?from=YYYY-MM-DD&to=YYYY-MM-DD (giờ VN, mặc định 30 ngày gần nhất)
router.get(
  "/overview",
  asyncHandler(async (req: Request, res: Response) => {
    const data = await reportService.overview(firstString(req.query.from), firstString(req.query.to));
    return res.status(200).json(ApiResponse.success(data));
  }),
);

// GET /reports/export?from=&to= — CSV (BOM UTF-8, mở được bằng Excel)
router.get(
  "/export",
  asyncHandler(async (req: Request, res: Response) => {
    const from = firstString(req.query.from);
    const to = firstString(req.query.to);
    const csv = await reportService.exportCsv(from, to);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="bao-cao-${from ?? "30d"}-${to ?? "now"}.csv"`);
    return res.status(200).send(csv);
  }),
);

export default router;
