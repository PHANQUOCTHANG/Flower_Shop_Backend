import { authService, otpService } from "@/config/container";
import { getUserId } from "@/helpers/getUserId";
import asyncHandler from "@/utils/asyncHandler";
import AppError from "@/utils/appError";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import logger from "@/utils/logger";

const isProd = process.env.NODE_ENV === "production";

// Frontend gọi API qua rewrite của Next (cùng origin) nên "lax" là đủ và an toàn hơn "none".
// Đặt COOKIE_SAME_SITE=none nếu frontend gọi thẳng backend khác domain.
const sameSite = ((process.env.COOKIE_SAME_SITE as "lax" | "none" | "strict") || "lax") as "lax" | "none" | "strict";

const getCookieOptions = (expiresAt?: Date) => ({
  httpOnly: true,
  secure: isProd || sameSite === "none",
  sameSite,
  path: "/",
  ...(expiresAt && { expires: expiresAt }),
});

export const clearAuthCookies = (res: Response) => {
  const clearOptions = getCookieOptions();
  res.clearCookie("refreshToken", clearOptions);
  res.clearCookie("session", clearOptions);
  res.clearCookie("role", clearOptions); // cookie cũ (không ký) — xoá cho sạch
};

// Cookie "session": JWT ngắn gọn (vai trò + hạn) ký bằng SESSION_COOKIE_SECRET để
// Next.js proxy xác minh quyền vào /admin mà không tin cookie thô.
const signSessionCookie = (user: { id: string; role: string }, expiresAt: Date): string | null => {
  const secret = process.env.SESSION_COOKIE_SECRET;
  if (!secret) {
    logger.warn("[Auth] SESSION_COOKIE_SECRET chưa cấu hình — không phát cookie session có ký");
    return null;
  }
  return jwt.sign({ sub: user.id, role: user.role }, secret, {
    expiresIn: Math.max(60, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
  });
};

const userAgentOf = (req: Request) => req.get("user-agent") ?? null;

// Hàm bổ trợ để gửi Token và User đồng nhất
const sendAuthResponse = (res: Response, result: any, statusCode: number = 200) => {
  const expiresAt: Date = result.refreshTokenExpiresAt;
  // Không "remember me" → cookie phiên (mất khi đóng trình duyệt)
  const cookieOptions = getCookieOptions(result.rememberMe ? expiresAt : undefined);

  res.cookie("refreshToken", result.refreshToken, cookieOptions);

  const session = signSessionCookie(result.user, expiresAt);
  if (session) res.cookie("session", session, cookieOptions);
  // Tương thích ngược với proxy cũ đọc cookie role (sẽ bỏ khi mọi nơi dùng session)
  res.cookie("role", (result.user?.role ?? "").toUpperCase(), cookieOptions);

  return res.status(statusCode).json({
    status: "success",
    data: {
      accessToken: result.accessToken,
      user: result.user,
    },
  });
};

// POST | /api/auth/register
export const register = asyncHandler(async (req: Request, res: Response) => {
  const result = await authService.register(req.body);
  res.status(201).json({ status: "success", message: result.message });
});

// POST | /api/auth/register/verify
export const verifyRegister = asyncHandler(async (req: Request, res: Response) => {
  const { email, otp } = req.body;
  const result = await authService.verifyRegistration(email, otp);
  sendAuthResponse(res, result, 200);
});

// POST | /api/auth/login
export const login = asyncHandler(async (req: Request, res: Response) => {
  const result = await authService.login(req.body, userAgentOf(req));
  sendAuthResponse(res, result, 200);
});

// POST | /api/auth/admin/login — chỉ ADMIN/STAFF (từ chối trước khi phát token)
export const adminLogin = asyncHandler(async (req: Request, res: Response) => {
  const result = await authService.login(req.body, userAgentOf(req), true);
  sendAuthResponse(res, result, 200);
});

// POST | /api/auth/google — chỉ chấp nhận Google ID token (credential)
export const googleLogin = asyncHandler(async (req: Request, res: Response) => {
  const { token } = req.body;
  if (!token || typeof token !== "string") {
    throw new AppError("Token Google không được bỏ trống", 400);
  }
  const result = await authService.loginWithGoogle(token, userAgentOf(req));
  sendAuthResponse(res, result, 200);
});

// POST | /api/auth/refresh-token
export const refresh = asyncHandler(async (req: Request, res: Response) => {
  const refreshToken = req.cookies?.refreshToken;

  if (!refreshToken) {
    clearAuthCookies(res);
    return res.status(401).json({ status: "error", message: "Refresh token missing" });
  }

  try {
    const result = await authService.refresh(refreshToken, userAgentOf(req));
    sendAuthResponse(res, result, 200);
  } catch (error) {
    // Cookie hỏng/đã thu hồi → xoá để proxy không chuyển hướng vòng lặp
    if (error instanceof AppError && (error.statusCode === 401 || error.statusCode === 403)) {
      clearAuthCookies(res);
    }
    throw error;
  }
});

// POST | /api/auth/logout
export const logout = asyncHandler(async (req: Request, res: Response) => {
  const refreshToken = req.cookies?.refreshToken;
  const accessToken = req.headers.authorization?.split(" ")[1];

  if (refreshToken || accessToken) {
    await authService.logout(refreshToken, accessToken);
  }

  clearAuthCookies(res);
  res.status(200).json({ status: "success", data: null });
});

// GET | /api/auth/me — hồ sơ + quyền của người đang đăng nhập
export const me = asyncHandler(async (req: Request, res: Response) => {
  const data = await authService.me(getUserId(req));
  res.status(200).json({ status: "success", data });
});

// POST | /api/auth/forgot-password/send-otp
// Luôn trả 200 kể cả email không tồn tại — không tiết lộ email có trong hệ thống
export const sendOtp = asyncHandler(async (req: Request, res: Response) => {
  const result = await otpService.send(req.body.email, "RESET_PASSWORD");
  res.status(200).json({
    status: "success",
    message: "Nếu email tồn tại, mã OTP đã được gửi.",
    data: { expiryTime: result.expiryTime },
  });
});

// POST | /api/auth/forgot-password/verify-otp → trả resetToken cho bước đặt lại mật khẩu
export const verifyOtp = asyncHandler(async (req: Request, res: Response) => {
  const { email, otp } = req.body;
  const result = await otpService.verify(email, otp);
  res.status(200).json({
    status: "success",
    message: result.message,
    data: { resetToken: result.verificationToken },
  });
});

// POST | /api/auth/forgot-password/reset-password
export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  await authService.resetPassword(req.body);
  res.status(200).json({
    status: "success",
    message: "Đặt lại mật khẩu thành công. Vui lòng đăng nhập lại.",
  });
});

// POST | /api/auth/change-password
export const changePassword = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  await authService.changePassword(userId, req.body);
  res.status(204).send();
});
