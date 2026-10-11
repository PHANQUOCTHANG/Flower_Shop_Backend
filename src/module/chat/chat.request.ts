import { z } from "zod";

// [Schema] Validate UUID cho ID trên URL (Params)
export const ChatIdParamSchema = z.object({
  id: z.string().uuid("ID cuộc hội thoại không hợp lệ"),
});

// Chỉ chấp nhận media đã upload lên Cloudinary của shop (chống chèn link ngoài)
const cloudinaryUrl = z
  .string()
  .url()
  .max(2000)
  .refine((value) => {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    if (!cloudName) return value.startsWith("https://res.cloudinary.com/");
    return value.startsWith(`https://res.cloudinary.com/${cloudName}/`);
  }, "Tệp đính kèm phải được tải lên qua hệ thống");

const mediaFields = {
  mediaUrl: cloudinaryUrl.optional(),
  mediaPublicId: z.string().max(255).optional(),
  mediaType: z.enum(["image", "video", "file"]).optional(),
  mediaName: z.string().max(255).optional(),
  mediaSize: z.number().int().min(0).max(50 * 1024 * 1024).optional(),
};

const requireContentOrMedia = (data: { content?: string; mediaUrl?: string }) =>
  !!data.content || !!data.mediaUrl;

// Schema gửi tin nhắn (dùng chung cho User và Admin chat thật)
export const SendMessageSchema = z
  .object({
    content: z.string().trim().max(2000, "Tin nhắn tối đa 2000 ký tự").optional(),
    ...mediaFields,
  })
  .refine(requireContentOrMedia, { message: "Tin nhắn phải có nội dung hoặc đính kèm media" });

// Schema gửi tin nhắn cho AI — content tối đa 500 ký tự để tiết kiệm token
export const SendAIMessageSchema = z
  .object({
    content: z.string().trim().max(500, "Tin nhắn cho AI tối đa 500 ký tự").optional(),
    ...mediaFields,
  })
  .refine(requireContentOrMedia, { message: "Tin nhắn phải có nội dung hoặc đính kèm media" });

// Schema cập nhật hội thoại (nhân viên): nhận phụ trách / đóng / mở lại
export const UpdateChatSchema = z
  .object({
    status: z.enum(["open", "closed"]).optional(),
    assignToMe: z.boolean().optional(),
  })
  .refine((d) => d.status !== undefined || d.assignToMe !== undefined, {
    message: "Không có thay đổi nào",
  });

export type SendMessageDto = z.infer<typeof SendMessageSchema>;
export type SendAIMessageDto = z.infer<typeof SendAIMessageSchema>;
export type UpdateChatDto = z.infer<typeof UpdateChatSchema>;
