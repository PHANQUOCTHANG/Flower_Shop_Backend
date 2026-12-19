import { z } from "zod";

const emptyToNull = (val: unknown) => (val === "" ? null : val);

// Các trường cơ bản — không có .default() (xem lỗi 0.18)
const categoryFields = {
  name: z.string().trim().min(2, "Tên danh mục tối thiểu 2 ký tự").max(150),
  description: z.preprocess(emptyToNull, z.string().max(2000).nullable()),
  parentId: z.preprocess(
    emptyToNull,
    z.string().uuid("Parent ID phải là UUID hợp lệ").nullable(),
  ),
  thumbnailUrl: z.string().url("Link ảnh không hợp lệ").nullable(),
  sortOrder: z.coerce.number().int().min(0),
  status: z.enum(["active", "hidden"]),
  metaTitle: z.preprocess(emptyToNull, z.string().max(255).nullable()),
  metaDescription: z.preprocess(emptyToNull, z.string().max(500).nullable()),
};

export const CreateCategorySchema = z.object({
  name: categoryFields.name,
  description: categoryFields.description.optional(),
  parentId: categoryFields.parentId.optional(),
  thumbnailUrl: categoryFields.thumbnailUrl.optional(),
  sortOrder: categoryFields.sortOrder.default(0),
  status: categoryFields.status.default("active"),
  metaTitle: categoryFields.metaTitle.optional(),
  metaDescription: categoryFields.metaDescription.optional(),
});

export const UpdateCategorySchema = z
  .object({
    ...categoryFields,
    thumbnailEmpty: z.preprocess(
      (val) => val === true || val === "true" || val === "1",
      z.boolean(),
    ),
  })
  .partial();

export const CategoryIdParamSchema = z.object({
  id: z.string().uuid("ID danh mục phải là UUID hợp lệ"),
});

// Kéo thả: thứ tự + cha mới của từng danh mục
export const ReorderCategoriesSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().uuid(),
        sortOrder: z.number().int().min(0),
        parentId: z.string().uuid().nullable().optional(),
      }),
    )
    .min(1)
    .max(500),
});

export type ReorderCategoriesDto = z.infer<typeof ReorderCategoriesSchema>;

export type CreateCategoryDto = z.infer<typeof CreateCategorySchema>;
export type UpdateCategoryDto = z.infer<typeof UpdateCategorySchema>;
