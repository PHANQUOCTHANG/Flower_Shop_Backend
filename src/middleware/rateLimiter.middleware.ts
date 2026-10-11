import { rateLimit, ipKeyGenerator, Options } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import type { Request, Response } from "express";
import redisClient from "@/config/redis";
import logger from "@/utils/logger";

// ─── Store dùng chung (Redis) cho các limiter nhạy cảm ───────────────────────
// Nhiều instance backend / restart không làm mất bộ đếm. Nếu Redis lỗi thì
// passOnStoreError cho request đi qua thay vì làm sập API.
const makeRedisStore = (prefix: string) => {
  try {
    return new RedisStore({
      prefix: `rl:${prefix}:`,
      // node-redis v4/v5: sendCommand nhận mảng tham số
      sendCommand: (...args: string[]) => redisClient.sendCommand(args) as Promise<any>,
    });
  } catch (error: any) {
    logger.warn(`[RateLimit] Không tạo được Redis store (${error.message}) — dùng bộ nhớ trong`);
    return undefined;
  }
};

// ipKeyGenerator gộp IPv6 theo /56 để một khách không có vô hạn địa chỉ (yêu cầu của express-rate-limit)
const ipOf = (req: Request): string => (req.ip ? ipKeyGenerator(req.ip) : "unknown");
const emailOf = (req: Request): string => String(req.body?.email ?? "").trim().toLowerCase();
const userOf = (req: Request): string => req.user?.userId ?? ipOf(req);

const jsonHandler = (message: string) => (_req: Request, res: Response) => {
  res.status(429).json({
    success: false,
    statusCode: 429,
    message,
    retryAfter: res.getHeader("Retry-After"),
  });
};

const base = (opts: Partial<Options> & { message: string; prefix?: string; shared?: boolean }) => {
  const { message, prefix, shared, ...rest } = opts;
  return rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: true,
    handler: jsonHandler(message),
    ...(shared && prefix ? { store: makeRedisStore(prefix) } : {}),
    ...rest,
  });
};

// 1. Toàn cục — giữ trong RAM để tiết kiệm quota Redis
export const globalRateLimiter = base({
  windowMs: 60 * 1000,
  limit: 300,
  message: "Hệ thống đang quá tải, vui lòng quay lại sau ít phút.",
});

// 2. Đăng nhập / đăng ký: theo email + IP (chặn dò mật khẩu một tài khoản từ nhiều IP)
export const authRateLimiter = base({
  windowMs: 5 * 60 * 1000,
  limit: 10,
  shared: true,
  prefix: "auth",
  keyGenerator: (req) => `${emailOf(req)}|${ipOf(req)}`,
  message: "Bạn đã thử quá nhiều lần, vui lòng chờ 5 phút trước khi thử lại.",
});

// 3. Gửi/xác thực OTP: theo email
export const otpRateLimiter = base({
  windowMs: 5 * 60 * 1000,
  limit: 5,
  shared: true,
  prefix: "otp",
  keyGenerator: (req) => emailOf(req) || ipOf(req),
  message: "Bạn đã yêu cầu mã OTP quá nhiều lần. Vui lòng chờ 5 phút.",
});

// 4. Đặt lại mật khẩu / làm mới token: theo IP
export const sensitiveActionRateLimiter = base({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  shared: true,
  prefix: "sensitive",
  keyGenerator: ipOf,
  message: "Thao tác quá nhiều lần, vui lòng thử lại sau.",
});

// 5. Đặt hàng: theo người dùng
export const checkoutRateLimiter = base({
  windowMs: 60 * 1000,
  limit: 5,
  shared: true,
  prefix: "checkout",
  keyGenerator: userOf,
  message: "Bạn đặt hàng quá nhanh, vui lòng thử lại sau.",
});

// 6. Thao tác API (giỏ hàng, đánh giá): theo người dùng
export const apiActionRateLimiter = base({
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: userOf,
  message: "Thao tác quá nhanh, vui lòng thử lại sau giây lát.",
});

// 7. Gửi tin nhắn chat: theo người dùng
export const chatRateLimiter = base({
  windowMs: 60 * 1000,
  limit: 40,
  keyGenerator: userOf,
  message: "Bạn gửi tin quá nhanh, vui lòng chờ một chút.",
});

// 8. Upload file: theo người dùng (20 file / giờ)
export const uploadRateLimiter = base({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  shared: true,
  prefix: "upload",
  keyGenerator: userOf,
  message: "Bạn đã tải lên quá nhiều tệp, vui lòng thử lại sau 1 giờ.",
});
