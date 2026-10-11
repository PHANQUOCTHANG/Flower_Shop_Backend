import { z } from "zod";

// Schema hình ảnh sản phẩm
const productImageSchema = z.object({
  imageUrl: z.string().url("Link ảnh không hợp lệ"),
  publicId: z.string().min(1).optional().nullable(),
  width: z.number().int().nullable().optional(),
  height: z.number().int().nullable().optional(),
  isPrimary: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});

// Chuỗi rỗng từ FormData → null (cho phép admin xoá trống giá so sánh, SKU, mô tả)
const emptyToNull = (val: unknown) => (val === "" ? null : val);

// Chuẩn hoá mảng id từ FormData (một giá trị → mảng, bỏ chuỗi rỗng)
const toIdArray = (val: unknown) => {
  if (val == null || val === "") return [];
  const arr = Array.isArray(val) ? val : [val];
  return arr.filter((v) => typeof v === "string" && v.length > 0);
};

// "true"/"1" → true, còn lại false (z.coerce.boolean biến "false" thành true)
const formBoolean = z.preprocess(
  (val) => val === true || val === "true" || val === "1",
  z.boolean(),
);

// Các trường cơ bản — KHÔNG có .default() để schema update không ghi đè
// giá trị client không gửi (lỗi 0.18: PATCH thiếu status → sản phẩm tự publish).
const productFields = {
  name: z
    .string()
    .trim()
    .min(2, "Tên tối thiểu 2 ký tự")
    .max(255, "Tên tối đa 255 ký tự"),
  shortDescription: z.preprocess(emptyToNull, z.string().max(500).nullable()),
  description: z.preprocess(emptyToNull, z.string().max(20_000, "Mô tả quá dài").nullable()),
  price: z.coerce.number().positive("Giá phải lớn hơn 0"),
  comparePrice: z.preprocess(
    emptyToNull,
    z.coerce.number().positive("Giá so sánh phải lớn hơn 0").nullable(),
  ),
  sku: z.preprocess(emptyToNull, z.string().trim().max(100).nullable()),
  thumbnailUrl: z.string().url().nullable(),
  thumbnailPublicId: z.string().max(255).nullable(),
  thumbnailWidth: z.number().int().nullable(),
  thumbnailHeight: z.number().int().nullable(),
  status: z.enum(["active", "hidden", "draft"]),
  categoryIds: z.preprocess(toIdArray, z.array(z.string().uuid("ID danh mục không hợp lệ"))),
  images: z.array(productImageSchema),
  metaTitle: z.preprocess(emptyToNull, z.string().max(255).nullable()),
  metaDescription: z.preprocess(emptyToNull, z.string().max(500).nullable()),
  // GĐ3: còn hàng / tồn kho (null = không theo dõi tồn)
  isAvailable: formBoolean,
  stockQuantity: z.preprocess(emptyToNull, z.coerce.number().int().min(0, "Tồn kho không được âm").nullable()),
};

// Giá so sánh (giá gốc trước giảm) phải lớn hơn giá bán
const comparePriceRule = (data: { price?: number; comparePrice?: number | null }) =>
  data.comparePrice == null || data.price == null || data.comparePrice > data.price;

export const CreateProductSchema = z
  .object({
    name: productFields.name,
    shortDescription: productFields.shortDescription.optional(),
    description: productFields.description.optional(),
    price: productFields.price,
    comparePrice: productFields.comparePrice.optional(),
    sku: productFields.sku.optional(),
    thumbnailUrl: productFields.thumbnailUrl.optional(),
    thumbnailPublicId: productFields.thumbnailPublicId.optional(),
    thumbnailWidth: productFields.thumbnailWidth.optional(),
    thumbnailHeight: productFields.thumbnailHeight.optional(),
    status: productFields.status.default("active"),
    categoryIds: productFields.categoryIds.optional(),
    images: productFields.images.optional(),
    metaTitle: productFields.metaTitle.optional(),
    metaDescription: productFields.metaDescription.optional(),
    isAvailable: productFields.isAvailable.optional(),
    stockQuantity: productFields.stockQuantity.optional(),
  })
  .refine(comparePriceRule, {
    message: "Giá so sánh phải lớn hơn giá bán",
    path: ["comparePrice"],
  });

export const UpdateProductSchema = z
  .object({
    ...productFields,
    thumbnailEmpty: formBoolean,
    deletedImageIds: z.preprocess(toIdArray, z.array(z.string())),
    // Thứ tự cuối cùng của toàn bộ ảnh gallery (cũ lẫn mới) sau khi admin kéo-thả
    // sắp xếp. Mỗi phần tử là id thật của ProductImage (ảnh cũ giữ lại) hoặc
    // "new:<index>" — index tính theo thứ tự file trong field "images".
    imageOrder: z.preprocess(toIdArray, z.array(z.string())),
    primaryImageId: z.string().nullable(),
  })
  .partial()
  .refine(comparePriceRule, {
    message: "Giá so sánh phải lớn hơn giá bán",
    path: ["comparePrice"],
  });

export const ProductIdParamSchema = z.object({
  id: z.string().uuid("ID sản phẩm phải là UUID hợp lệ"),
});

export type CreateProductDto = z.infer<typeof CreateProductSchema>;
export type UpdateProductDto = z.infer<typeof UpdateProductSchema>;
