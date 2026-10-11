import { z } from "zod";
import { PHONE_SCHEMA } from "@/utils/validation";

const code = z.string().trim().min(1).max(10);
const name = z.string().trim().min(1).max(100);

// Địa chỉ có cấu trúc (tỉnh/huyện/xã) — dùng chung cho sổ địa chỉ và checkout
export const CreateAddressSchema = z
  .object({
    name: z.string().trim().min(2, "Tên người nhận quá ngắn").max(150),
    phone: PHONE_SCHEMA,
    provinceCode: code,
    provinceName: name,
    districtCode: code,
    districtName: name,
    wardCode: code,
    wardName: name,
    streetDetail: z.string().trim().min(3, "Địa chỉ chi tiết quá ngắn").max(300),
    isDefault: z.boolean().optional(),
  })
  .strict();

export const UpdateAddressSchema = CreateAddressSchema.partial();

export type CreateAddressRequest = z.infer<typeof CreateAddressSchema>;
export type UpdateAddressRequest = z.infer<typeof UpdateAddressSchema>;
