import { z } from "zod";
import { OrderStatus } from "@prisma/client";
import { PHONE_SCHEMA } from "@/utils/validation";

export const PAYMENT_METHOD_VALUES = ["bank", "cod", "vnpay", "zalopay"] as const;

// Đặt hàng: server tính tiền từ giỏ hàng — client KHÔNG gửi items/totalPrice/paymentStatus
export const CheckoutSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Tên người nhận không được để trống")
      .max(150, "Tên người nhận tối đa 150 ký tự"),

    shippingAddress: z
      .string()
      .trim()
      .min(5, "Địa chỉ giao hàng quá ngắn")
      .max(500, "Địa chỉ giao hàng tối đa 500 ký tự"),

    shippingPhone: PHONE_SCHEMA,

    paymentMethod: z.enum(PAYMENT_METHOD_VALUES).default("cod"),

    note: z.string().trim().max(500, "Lời chúc / ghi chú tối đa 500 ký tự").optional(),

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

export type CheckoutDto = z.infer<typeof CheckoutSchema>;
export type UpdateOrderStatusDto = z.infer<typeof UpdateOrderStatusSchema>;
export type CancelOrderDto = z.infer<typeof CancelOrderSchema>;
export type UpdatePaymentDto = z.infer<typeof UpdatePaymentSchema>;
