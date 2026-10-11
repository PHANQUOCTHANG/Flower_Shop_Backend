import { z } from "zod";

const emptyToNull = (val: unknown) => (val === "" ? null : val);

export const CreateShippingZoneSchema = z.object({
  provinceCode: z.string().trim().min(1).max(10),
  provinceName: z.string().trim().min(1).max(100),
  districtCode: z.preprocess(emptyToNull, z.string().trim().min(1).max(10).nullable()).optional(),
  districtName: z.preprocess(emptyToNull, z.string().trim().min(1).max(100).nullable()).optional(),
  fee: z.coerce.number().min(0, "Phí không được âm"),
  expressFee: z.preprocess(emptyToNull, z.coerce.number().min(0).nullable()).optional(),
  isActive: z.boolean().optional(),
});

export const UpdateShippingZoneSchema = CreateShippingZoneSchema.partial();

export type CreateShippingZoneDto = z.infer<typeof CreateShippingZoneSchema>;
export type UpdateShippingZoneDto = z.infer<typeof UpdateShippingZoneSchema>;
