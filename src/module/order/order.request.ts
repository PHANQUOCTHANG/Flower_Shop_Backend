import { z } from "zod";
import { OrderStatus } from "@prisma/client";
import { PHONE_SCHEMA } from "@/utils/validation";

export const PAYMENT_METHOD_VALUES = ["bank", "cod", "vnpay", "zalopay"] as const;

const code = z.string().trim().min(1).max(10);
const unitName = z.string().trim().min(1).max(100);
const optionalText = (max: number) => z.string().trim().max(max).optional();

// Địa chỉ có cấu trúc — bắt buộc ở checkout (phí ship tính theo tỉnh/quận)
const structuredAddress = {
  provinceCode: code,
  provinceName: unitName,
  districtCode: code,
  districtName: unitName,
  wardCode: code,
  wardName: unitName,
  streetDetail: z.string().trim().min(3, "Địa chỉ chi tiết quá ngắn").max(300),
};

// Thông tin chung cho xem trước và đặt hàng
const orderFields = {
  // Người nhận
  name: z.string().trim().min(1, "Tên người nhận không được để trống").max(150),
  shippingPhone: PHONE_SCHEMA,
  ...structuredAddress,

  // Người đặt (mặc định lấy từ hồ sơ nếu không gửi)
  senderName: optionalText(150),
  senderPhone: PHONE_SCHEMA.optional(),
  isAnonymous: z.boolean().optional().default(false),
  callBeforeDelivery: z.boolean().optional().default(true),

  // Thiệp & ghi chú
  cardMessage: optionalText(500),
  note: optionalText(500),

  // Giao hàng
  deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày giao không hợp lệ (YYYY-MM-DD)"),
  deliverySlot: z.string().trim().min(1, "Vui lòng chọn khung giờ giao").max(30),

  paymentMethod: z.enum(PAYMENT_METHOD_VALUES).default("cod"),
  couponCode: z.string().trim().max(30).optional(),
};

// Xem trước: địa chỉ/ngày giao có thể chưa đầy đủ → mọi trường tuỳ chọn
export const PreviewOrderSchema = z
  .object({
    provinceCode: code.optional(),
    districtCode: code.optional(),
    deliveryDate: orderFields.deliveryDate.optional(),
    deliverySlot: z.string().trim().max(30).optional(),
    paymentMethod: z.enum(PAYMENT_METHOD_VALUES).optional().default("cod"),
    couponCode: orderFields.couponCode,
  })
  .strict();

// Đặt hàng: server tính tiền từ giỏ hàng — client KHÔNG gửi items/totalPrice/paymentStatus
export const CheckoutSchema = z
  .object({
    ...orderFields,
    // Khoá chống đặt trùng do client sinh (crypto.randomUUID). Có thể gửi qua header.
    idempotencyKey: z.string().trim().min(8).max(64).optional(),
  })
  .strict();

// Chuẩn hoá input về UPPERCASE trước khi validate với Prisma enum
const toUpperCase = (val: unknown) => (typeof val === "string" ? val.toUpperCase() : val);

// Admin đổi trạng thái (theo state machine) — paymentStatus đổi qua endpoint riêng
export const UpdateOrderStatusSchema = z
  .object({
    status: z.preprocess(toUpperCase, z.nativeEnum(OrderStatus)),
  })
  .strict();

// Huỷ đơn (khách hoặc admin)
export const CancelOrderSchema = z.object({
  reason: z.string().trim().max(500, "Lý do tối đa 500 ký tự").optional(),
});

export const AdminCancelOrderSchema = z.object({
  reason: z.string().trim().min(3, "Vui lòng nhập lý do huỷ").max(500),
});

// Admin ghi nhận thanh toán / hoàn tiền thủ công
export const UpdatePaymentSchema = z.object({
  action: z.enum(["mark_paid", "mark_refunded"]),
  note: z.string().trim().max(500).optional(),
});

// Ghi chú nội bộ của nhân viên
export const InternalNoteSchema = z.object({
  internalNote: z.string().trim().max(2000),
});

export type PreviewOrderDto = z.infer<typeof PreviewOrderSchema>;
export type CheckoutDto = z.infer<typeof CheckoutSchema>;
export type UpdateOrderStatusDto = z.infer<typeof UpdateOrderStatusSchema>;
export type CancelOrderDto = z.infer<typeof CancelOrderSchema>;
export type UpdatePaymentDto = z.infer<typeof UpdatePaymentSchema>;
