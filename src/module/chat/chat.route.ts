import { Router } from "express";
import * as chatController from "./chat.controller";
import validationMiddleware from "@/middleware/validate.middleware";
import { SendMessageSchema, SendAIMessageSchema, ChatIdParamSchema, UpdateChatSchema } from "./chat.request";
import { requirePermission, PERMISSIONS } from "@/config/permissions";
import { uploadChatMedia } from "@/middleware/upload.middleware";
import { chatRateLimiter, uploadRateLimiter } from "@/middleware/rateLimiter.middleware";

const router = Router();
const STAFF = requirePermission(PERMISSIONS.CHAT_MANAGE);

// --- ROUTES CHO USER ---

// Lấy thông tin phòng chat với admin
router.get("/me", chatController.getMyChat);

// Gửi tin nhắn cho admin (hỗ trợ kèm file)
router.post("/me/messages", chatRateLimiter, validationMiddleware(SendMessageSchema), chatController.userSendMessage);

// Khách đánh dấu đã đọc tin nhân viên gửi
router.patch("/me/read", chatController.userMarkAsRead);

// Chat với AI (đặt TRƯỚC /:id để không bị route conflict)
router.get("/ai/me", chatController.getMyAIChat);
router.post(
  "/ai/messages",
  chatRateLimiter,
  validationMiddleware(SendAIMessageSchema), // Schema riêng cho AI: tối đa 500 ký tự
  chatController.userSendMessageToAI,
);

// Upload media cho chat (cả user và admin) — giới hạn theo người dùng
router.post("/upload", uploadRateLimiter, uploadChatMedia, chatController.uploadChatMedia);

// --- ROUTES CHO NHÂN VIÊN (ADMIN/STAFF) ---

// Lấy danh sách inbox (không bao gồm AI chat — đã filter ở repository)
router.get("/admin/list", STAFF, chatController.getAdminChatList);

// Phản hồi tin nhắn (hỗ trợ kèm file)
router.post(
  "/:id/messages",
  STAFF,
  chatRateLimiter,
  validationMiddleware(ChatIdParamSchema, "params"),
  validationMiddleware(SendMessageSchema),
  chatController.adminSendMessage,
);

// Đánh dấu đã đọc
router.patch("/:id/read", STAFF, validationMiddleware(ChatIdParamSchema, "params"), chatController.markAsRead);

// Nhận phụ trách / đóng / mở lại hội thoại
router.patch(
  "/:id",
  STAFF,
  validationMiddleware(ChatIdParamSchema, "params"),
  validationMiddleware(UpdateChatSchema),
  chatController.updateChat,
);

// Xem lịch sử tin nhắn (chủ hội thoại hoặc nhân viên — kiểm quyền ở service)
router.get("/:id/messages", validationMiddleware(ChatIdParamSchema, "params"), chatController.getChatHistory);

export default router;
