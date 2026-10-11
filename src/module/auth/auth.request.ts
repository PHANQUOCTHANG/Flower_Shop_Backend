import { z } from "zod";
import { PASSWORD_SCHEMA, PHONE_SCHEMA } from "@/utils/validation";

// [UserRole] Enum từ Prisma: CUSTOMER | ADMIN | STAFF
const UserRoleEnum = z.enum(["CUSTOMER", "ADMIN", "STAFF"]);

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Định dạng email không hợp lệ")
  .max(150, "Email tối đa 150 ký tự");

// Request Đăng ký tài khoản
export const registerSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Họ tên quá ngắn")
    .max(150, "Họ tên không được vượt quá 150 ký tự"),
  email: emailSchema,
  password: PASSWORD_SCHEMA,
  phone: PHONE_SCHEMA.optional(),
});

// Request Đăng nhập
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Mật khẩu không được để trống"),
  // Trang admin gửi role mong muốn để chặn khách hàng đăng nhập vào khung quản trị;
  // backend KHÔNG dùng giá trị này để cấp quyền (quyền lấy từ DB).
  role: UserRoleEnum.optional(),
  // Ghi nhớ đăng nhập: true = refreshToken 14 ngày, false = 24 giờ
  rememberMe: z.boolean().optional(),
});

// Request Đặt lại mật khẩu: bắt buộc resetToken nhận được sau khi xác thực OTP
export const resetPasswordSchema = z.object({
  resetToken: z.string().min(20, "Phiên đặt lại mật khẩu không hợp lệ"),
  newPassword: PASSWORD_SCHEMA,
});

// Request Thay đổi mật khẩu (khi người dùng đã đăng nhập)
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Mật khẩu hiện tại không được để trống"),
    newPassword: PASSWORD_SCHEMA,
    confirmPassword: z.string().min(1, "Xác nhận mật khẩu không được để trống"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Mật khẩu mới và xác nhận mật khẩu không trùng khớp",
    path: ["confirmPassword"],
  });

export type RegisterRequest = z.infer<typeof registerSchema>;
export type LoginRequest = z.infer<typeof loginSchema>;
export type ResetPasswordRequest = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>;
