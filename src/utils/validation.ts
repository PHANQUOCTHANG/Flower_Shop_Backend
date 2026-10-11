import { z } from "zod";

// Một bộ quy tắc dùng chung cho toàn hệ thống (đăng ký, checkout, địa chỉ, admin tạo user)

// Số điện thoại Việt Nam: 0xxxxxxxxx hoặc +84xxxxxxxxx (đầu số 3/5/7/8/9)
export const PHONE_REGEX = /^(0|\+84)[35789][0-9]{8}$/;

export const PHONE_SCHEMA = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s.-]/g, ""))
  .pipe(z.string().regex(PHONE_REGEX, "Số điện thoại không hợp lệ (Ví dụ: 0912345678)"));

// Mật khẩu: tối thiểu 8 ký tự, có chữ và số
export const PASSWORD_SCHEMA = z
  .string()
  .min(8, "Mật khẩu phải có ít nhất 8 ký tự")
  .max(255, "Mật khẩu tối đa 255 ký tự")
  .regex(/[A-Za-z]/, "Mật khẩu phải có ít nhất một chữ cái")
  .regex(/[0-9]/, "Mật khẩu phải có ít nhất một chữ số");

export const UUID_SCHEMA = z.string().uuid("ID không hợp lệ");

export const IdParamSchema = z.object({ id: UUID_SCHEMA });

// Tham số query dạng chuỗi có thể bị gửi nhiều lần (?search=a&search=b) → lấy giá trị đầu
export const firstString = (value: unknown): string | undefined => {
  if (Array.isArray(value)) value = value[0];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
};
