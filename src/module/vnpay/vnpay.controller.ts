import { Request, Response } from "express";
import { vnpayService, orderService } from "@/config/container";
import asyncHandler from "@/utils/asyncHandler";
import logger from "@/utils/logger";
import { getClientUrl } from "@/module/auth/email/email.service";

const resultPage = (orderId: string | undefined, extra: Record<string, string>) => {
  const params = new URLSearchParams({ ...(orderId ? { id: orderId } : {}), ...extra });
  return `${getClientUrl()}/order-completed?${params.toString()}`;
};

/**
 * [GET] /api/v1/vnpay/return
 * VNPay chuyển hướng trình duyệt khách về đây sau khi thanh toán.
 * Trang kết quả đọc trạng thái thật từ API — query string chỉ để điều hướng.
 */
export const vnpayReturn = asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as Record<string, string>;
  const result = vnpayService.verifyReturnUrl(query);

  if (!result.isValid) {
    logger.warn(`[VNPay Return] Checksum không hợp lệ — txnRef: ${result.txnRef}`);
    return res.redirect(resultPage(undefined, { gateway: "vnpay", result: "invalid" }));
  }

  if (result.responseCode === "00") {
    const confirm = await orderService.confirmOnlinePayment("vnpay", result.txnRef, result.amount, result.transactionNo, query);
    logger.info(`[VNPay Return] txnRef=${result.txnRef} → ${confirm.outcome}`);
    return res.redirect(resultPage(confirm.order?.id, { gateway: "vnpay" }));
  }

  // Thất bại / khách huỷ: đánh dấu giao dịch FAILED, giữ đơn để thanh toán lại
  await orderService.markPaymentFailed(result.txnRef, query);
  const payment = await orderService.getOrderIdByTxnRef(result.txnRef);
  logger.warn(`[VNPay Return] Thanh toán thất bại — txnRef: ${result.txnRef}, code: ${result.responseCode}`);
  return res.redirect(resultPage(payment ?? undefined, { gateway: "vnpay", result: "failed", code: result.responseCode }));
});

/**
 * [GET] /api/v1/vnpay/ipn
 * Mã trả về theo chuẩn VNPay: 00 thành công, 01 không tìm thấy đơn, 02 đã xác nhận,
 * 04 sai số tiền, 97 sai chữ ký, 99 lỗi khác.
 */
export const vnpayIpn = asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as Record<string, string>;
  const result = vnpayService.verifyIpn(query);

  if (!result.isValid) {
    logger.warn(`[VNPay IPN] Checksum không hợp lệ — txnRef: ${result.txnRef}`);
    return res.status(200).json({ RspCode: "97", Message: "Checksum failed" });
  }

  if (result.responseCode !== "00") {
    await orderService.markPaymentFailed(result.txnRef, query);
    logger.warn(`[VNPay IPN] Giao dịch thất bại — txnRef: ${result.txnRef}, code: ${result.responseCode}`);
    return res.status(200).json({ RspCode: "00", Message: "Confirm Success" });
  }

  try {
    const confirm = await orderService.confirmOnlinePayment("vnpay", result.txnRef, result.amount, result.transactionNo, query);
    logger.info(`[VNPay IPN] txnRef=${result.txnRef} → ${confirm.outcome}`);
    switch (confirm.outcome) {
      case "SUCCESS":
      case "PAID_AFTER_CANCEL":
        return res.status(200).json({ RspCode: "00", Message: "Success" });
      case "ALREADY_CONFIRMED":
        return res.status(200).json({ RspCode: "02", Message: "Order already confirmed" });
      case "NOT_FOUND":
        return res.status(200).json({ RspCode: "01", Message: "Order not found" });
      case "AMOUNT_MISMATCH":
        return res.status(200).json({ RspCode: "04", Message: "Invalid amount" });
    }
  } catch (error: any) {
    logger.error(`[VNPay IPN] Lỗi xử lý — txnRef: ${result.txnRef}: ${error.message}`);
    return res.status(200).json({ RspCode: "99", Message: "Unknown error" });
  }
});
