import { Request, Response } from "express";
import { zalopayService, orderService } from "@/config/container";
import asyncHandler from "@/utils/asyncHandler";
import logger from "@/utils/logger";

/**
 * [POST] /api/v1/zalopay/callback
 * ZaloPay gọi server-to-server. Luôn trả {return_code, return_message}:
 * 1 = đã xử lý (kể cả trùng), 2 = từ chối (sai mac/số tiền), 0 = lỗi tạm thời (ZaloPay gọi lại).
 */
export const zalopayCallback = asyncHandler(async (req: Request, res: Response) => {
  const result = zalopayService.verifyCallback(req.body);

  if (!result.isValid) {
    logger.warn(`[ZaloPay Callback] Mac không hợp lệ hoặc payload sai định dạng`);
    return res.status(200).json({ return_code: -1, return_message: "mac not equal" });
  }

  try {
    const confirm = await orderService.confirmOnlinePayment("zalopay", result.appTransId, result.amount, result.zpTransId, result.raw);
    logger.info(`[ZaloPay Callback] appTransId=${result.appTransId} → ${confirm.outcome}`);
    switch (confirm.outcome) {
      case "SUCCESS":
      case "PAID_AFTER_CANCEL":
      case "ALREADY_CONFIRMED":
        return res.status(200).json({ return_code: 1, return_message: "success" });
      case "NOT_FOUND":
      case "AMOUNT_MISMATCH":
        return res.status(200).json({ return_code: 2, return_message: "order rejected" });
    }
  } catch (error: any) {
    logger.error(`[ZaloPay Callback] Lỗi xử lý — appTransId: ${result.appTransId}: ${error.message}`);
    return res.status(200).json({ return_code: 0, return_message: "temporary error" });
  }
});
