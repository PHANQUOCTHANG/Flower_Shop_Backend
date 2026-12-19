import { Router } from "express";
import * as authCtrl from "@/module/auth/auth.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import {
  registerSchema,
  loginSchema,
  resetPasswordSchema,
  changePasswordSchema,
} from "@/module/auth/auth.request";
import { sendOtpSchema, verifyOtpSchema } from "@/module/auth/otp/otp.request";
import { requireAuth } from "@/middleware/auth.middleware";
import {
  authRateLimiter,
  otpRateLimiter,
  sensitiveActionRateLimiter,
} from "@/middleware/rateLimiter.middleware";

const router = Router();

// POST | /api/auth/register | Đăng ký tài khoản mới
router.post("/register", authRateLimiter, validationMiddleware(registerSchema), authCtrl.register);

// POST | /api/auth/register/verify | Xác thực OTP đăng ký
router.post("/register/verify", otpRateLimiter, validationMiddleware(verifyOtpSchema), authCtrl.verifyRegister);

// POST | /api/auth/login | Đăng nhập
router.post("/login", authRateLimiter, validationMiddleware(loginSchema), authCtrl.login);

// POST | /api/auth/admin/login | Đăng nhập trang quản trị (chỉ ADMIN/STAFF)
router.post("/admin/login", authRateLimiter, validationMiddleware(loginSchema), authCtrl.adminLogin);

// POST | /api/auth/google | Đăng nhập bằng Google (ID token)
router.post("/google", authRateLimiter, authCtrl.googleLogin);

// POST | /api/auth/refresh-token | Làm mới access token
router.post("/refresh-token", sensitiveActionRateLimiter, authCtrl.refresh);

// POST | /api/auth/logout | Đăng xuất
router.post("/logout", authCtrl.logout);

// GET | /api/auth/me | Hồ sơ + quyền
router.get("/me", requireAuth, authCtrl.me);

// POST | /api/auth/forgot-password/send-otp | Gửi OTP
router.post("/forgot-password/send-otp", otpRateLimiter, validationMiddleware(sendOtpSchema), authCtrl.sendOtp);

// POST | /api/auth/forgot-password/verify-otp | Xác thực OTP
router.post("/forgot-password/verify-otp", otpRateLimiter, validationMiddleware(verifyOtpSchema), authCtrl.verifyOtp);

// POST | /api/auth/forgot-password/reset-password | Đặt lại mật khẩu
router.post(
  "/forgot-password/reset-password",
  sensitiveActionRateLimiter,
  validationMiddleware(resetPasswordSchema),
  authCtrl.resetPassword,
);

// POST | /api/auth/change-password | Thay đổi mật khẩu (khi đã đăng nhập)
router.post("/change-password", requireAuth, validationMiddleware(changePasswordSchema), authCtrl.changePassword);

export default router;
