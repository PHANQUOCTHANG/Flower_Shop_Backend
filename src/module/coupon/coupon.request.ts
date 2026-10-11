import { z } from "zod";

const emptyToNull = (val: unknown) => (val === "" ? null : val);

const couponFields = {
  code: z
    .string()
    .trim()
    .toUpperCase()
    .min(3, "Mã tối thiểu 3 ký tự")
    .max(30)
    .regex(/^[A-Z0-9_-]+$/, "Mã chỉ gồm chữ, số, gạch ngang/gạch dưới"),
  description: z.preprocess(emptyToNull, z.string().trim().max(255).nullable()),
  type: z.enum(["PERCENTAGE", "FIXED_AMOUNT", "FREE_SHIPPING"]),
  value: z.coerce.number().min(0),
  maxDiscount: z.preprocess(emptyToNull, z.coerce.number().min(0).nullable()),
  minOrderValue: z.preprocess(emptyToNull, z.coerce.number().min(0).nullable()),
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  usageLimit: z.preprocess(emptyToNull, z.coerce.number().int().min(1).nullable()),
  perUserLimit: z.coerce.number().int().min(1).max(100),
  firstOrderOnly: z.boolean(),
  excludeSaleItems: z.boolean(),
  isActive: z.boolean(),
};

const rules = (data: { type?: string; value?: number; startDate?: Date; endDate?: Date }, ctx: z.RefinementCtx) => {
  if (data.type === "PERCENTAGE" && data.value !== undefined && (data.value <= 0 || data.value > 100)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "Phần trăm giảm phải trong khoảng 1–100" });
  }
  if (data.type === "FIXED_AMOUNT" && data.value !== undefined && data.value <= 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "Số tiền giảm phải lớn hơn 0" });
  }
  if (data.startDate && data.endDate && data.endDate <= data.startDate) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["endDate"], message: "Ngày kết thúc phải sau ngày bắt đầu" });
  }
};

export const CreateCouponSchema = z
  .object({
    code: couponFields.code,
    description: couponFields.description.optional(),
    type: couponFields.type,
    value: couponFields.value,
    maxDiscount: couponFields.maxDiscount.optional(),
    minOrderValue: couponFields.minOrderValue.optional(),
    startDate: couponFields.startDate,
    endDate: couponFields.endDate,
    usageLimit: couponFields.usageLimit.optional(),
    perUserLimit: couponFields.perUserLimit.default(1),
    firstOrderOnly: couponFields.firstOrderOnly.default(false),
    excludeSaleItems: couponFields.excludeSaleItems.default(false),
    isActive: couponFields.isActive.default(true),
  })
  .superRefine(rules);

export const UpdateCouponSchema = z.object(couponFields).partial().superRefine(rules);

export const ValidateCouponSchema = z.object({
  code: z.string().trim().min(1).max(30),
});

export type CreateCouponDto = z.infer<typeof CreateCouponSchema>;
export type UpdateCouponDto = z.infer<typeof UpdateCouponSchema>;
