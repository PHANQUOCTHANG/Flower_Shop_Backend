import { z } from "zod";
import { UserRole, AuthProvider } from "@prisma/client";
import { PASSWORD_SCHEMA, PHONE_SCHEMA } from "@/utils/validation";

// Các trường cơ bản — KHÔNG có .default() để schema update không tự chèn giá trị
// mặc định vào những trường client không gửi (lỗi 0.18: sửa tên admin → bị hạ quyền).
const userFields = {
  fullName: z
    .string()
    .trim()
    .min(2, "Họ tên tối thiểu 2 ký tự")
    .max(150, "Họ tên tối đa 150 ký tự"),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Email không đúng định dạng")
    .max(150, "Email tối đa 150 ký tự"),
  phone: PHONE_SCHEMA.nullable(),
  password: PASSWORD_SCHEMA,
  role: z.nativeEnum(UserRole),
  provider: z.nativeEnum(AuthProvider),
  providerId: z.string().max(255).nullable(),
  avatar: z.string().url("Avatar phải là URL hợp lệ").nullable(),
};

// Admin tạo người dùng/nhân viên
export const CreateUserSchema = z
  .object({
    fullName: userFields.fullName,
    email: userFields.email,
    phone: userFields.phone.optional(),
    password: userFields.password.optional(),
    role: userFields.role.default(UserRole.CUSTOMER),
    provider: userFields.provider.default(AuthProvider.LOCAL),
    providerId: userFields.providerId.optional(),
    avatar: userFields.avatar.optional(),
  })
  .superRefine((data, ctx) => {
    // Nhân viên (ADMIN/STAFF) tự đặt mật khẩu qua email mời; khách tạo tay cần mật khẩu
    const isStaff = data.role === UserRole.ADMIN || data.role === UserRole.STAFF;
    if (data.provider === AuthProvider.LOCAL && !data.password && !isStaff) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Mật khẩu bắt buộc khi đăng ký bằng email",
        path: ["password"],
      });
    }
  });

// Khoá / mở khoá tài khoản (kèm lý do, thu hồi phiên)
export const BlockUserSchema = z.object({
  blocked: z.boolean(),
  reason: z.string().trim().max(500).optional(),
});

// Ghi chú nội bộ về khách
export const CustomerNoteSchema = z.object({
  internalNote: z.string().trim().max(2000),
});

// Admin cập nhật người dùng — chỉ các trường gửi lên mới được đổi
export const UpdateUserSchema = z
  .object({
    fullName: userFields.fullName,
    phone: userFields.phone,
    role: userFields.role,
    avatar: userFields.avatar,
    password: userFields.password,
    // Khoá / mở khoá tài khoản
    blocked: z.boolean(),
    blockedReason: z.string().trim().max(500).nullable(),
  })
  .partial()
  .strict();

// Người dùng tự cập nhật hồ sơ
export const UpdateProfileSchema = z
  .object({
    fullName: userFields.fullName,
    phone: userFields.phone,
  })
  .partial()
  .strict();

export const IdParamSchema = z.object({
  id: z.string().uuid("ID phải là UUID hợp lệ"),
});

export type CreateUserRequestDto = z.infer<typeof CreateUserSchema>;
export type UpdateUserRequestDto = z.infer<typeof UpdateUserSchema>;
export type UpdateProfileRequestDto = z.infer<typeof UpdateProfileSchema>;
