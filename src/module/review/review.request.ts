import { z } from "zod";
import { UUID_SCHEMA } from "@/utils/validation";

// Tạo đánh giá — gắn với một dòng đơn đã hoàn tất (mỗi dòng đánh giá một lần).
// z.coerce vì form-data gửi text fields dưới dạng string.
export const CreateReviewSchema = z.object({
  orderItemId: UUID_SCHEMA,
  rating: z.coerce
    .number()
    .int()
    .min(1, "Đánh giá thấp nhất là 1 sao")
    .max(5, "Đánh giá cao nhất là 5 sao"),
  content: z.string().trim().max(1000, "Nội dung đánh giá không quá 1000 ký tự").optional(),
});

// Admin: ẩn / hiện
export const UpdateReviewVisibilitySchema = z.object({
  isVisible: z.boolean(),
});

// Admin: phản hồi của shop (chuỗi rỗng = xoá phản hồi)
export const ReplyReviewSchema = z.object({
  reply: z.string().trim().max(1000, "Phản hồi không quá 1000 ký tự"),
});

export type CreateReviewDto = z.infer<typeof CreateReviewSchema>;
export type UpdateReviewVisibilityDto = z.infer<typeof UpdateReviewVisibilitySchema>;
export type ReplyReviewDto = z.infer<typeof ReplyReviewSchema>;
