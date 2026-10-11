import { Server } from "socket.io";
import { Server as HttpServer } from "http";
import { verifyToken } from "@/utils/jwt";
import logger from "@/utils/logger";
import { getCache } from "@/utils/cache";
import prisma from "@/lib/prisma";

let io: Server;

export const initSocket = (httpServer: HttpServer) => {
  const allowedOrigins = process.env.CLIENT_URL
    ? process.env.CLIENT_URL.split(",").map((o) => o.trim())
    : ["http://localhost:3000", "http://localhost:5173", "https://flower-jade-delta.vercel.app"];

  logger.info(`[Socket] Initializing with CORS origins: ${allowedOrigins.join(", ")}`);

  io = new Server(httpServer, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
      methods: ["GET", "POST"],
      allowedHeaders: ["Authorization", "Content-Type"],
    },
    transports: ["websocket", "polling"],
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth.token;
    try {
      const payload = verifyToken(token);

      // Token đã đăng xuất (blacklist) → từ chối
      const blacklisted = await getCache<string>(`auth:blacklist:${token}`);
      if (blacklisted) throw new Error("Token revoked");

      // Tài khoản bị khoá/xoá → không cho kết nối realtime
      const user = await prisma.user.findFirst({
        where: { id: payload.userId, deletedAt: null },
        select: { blockedAt: true, isActive: true, role: true },
      });
      if (!user || user.blockedAt || !user.isActive) throw new Error("Account disabled");

      socket.data.userId = payload.userId;
      // Lấy role từ DB để token cũ không giữ quyền đã bị hạ
      socket.data.role = user.role;

      // Ngắt kết nối khi access token hết hạn để client bắt tay lại bằng token mới
      if (payload.exp) {
        const ttlMs = payload.exp * 1000 - Date.now();
        if (ttlMs > 0) {
          const timer = setTimeout(() => socket.disconnect(true), ttlMs);
          socket.on("disconnect", () => clearTimeout(timer));
        }
      }

      next();
    } catch (error) {
      logger.warn(`[Socket Auth] Auth failed: ${error instanceof Error ? error.message : error}`);
      next(new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const { userId, role } = socket.data;

    // Order notifications room
    socket.join(`user:${userId}`);

    // Admin join inbox room để nhận thông báo tin mới từ mọi user
    if (role === "ADMIN" || role === "STAFF") {
      socket.join("chat:admin");
      logger.info(`[Socket] ${userId} (${role}) joined chat:admin room`);
    }

    logger.info(`[Socket] Connected: ${userId} | role: ${role} | id: ${socket.id}`);

    // User/Admin join vào room của một cuộc hội thoại cụ thể — phải là chủ hội thoại
    // hoặc nhân viên; nếu không thì bỏ qua (không lộ tin nhắn người khác).
    socket.on("chat:join", async (chatId: string) => {
      if (!chatId || typeof chatId !== "string") return;
      try {
        const isStaff = role === "ADMIN" || role === "STAFF";
        const chat = await prisma.chat.findUnique({
          where: { id: chatId },
          select: { userId: true },
        });
        if (!chat || (chat.userId !== userId && !isStaff)) {
          logger.warn(`[Socket] ${userId} denied joining chat room ${chatId}`);
          socket.emit("chat:join_denied", { chatId });
          return;
        }
        socket.join(`chat:${chatId}`);
        logger.info(`[Socket] ${userId} joined chat room: ${chatId}`);
      } catch (error) {
        logger.error(`[Socket] chat:join error: ${error}`);
      }
    });

    // Rời room chat (khi đóng cửa sổ chat)
    socket.on("chat:leave", (chatId: string) => {
      if (!chatId) return;
      socket.leave(`chat:${chatId}`);
      logger.info(`[Socket] ${userId} left chat room: ${chatId}`);
    });

    // Đang nhập — không cần HTTP, socket trực tiếp là đủ
    socket.on("chat:typing", (data: { chatId: string; isTyping: boolean }) => {
      if (!data?.chatId) return;
      // Chỉ chuyển tiếp khi đã được phép vào phòng
      if (!socket.rooms.has(`chat:${data.chatId}`)) return;
      // Broadcast cho người còn lại trong room, không gửi lại chính mình
      socket.to(`chat:${data.chatId}`).emit("chat:typing", {
        fromUserId: userId,
        isTyping: data.isTyping,
      });
    });

    socket.on("disconnect", (reason) => {
      logger.info(`[Socket] Disconnected: ${userId} | reason: ${reason}`);
    });
  });

  return io;
};

export const getIO = () => {
  if (!io) throw new Error("Socket.io chưa được khởi tạo");
  return io;
};
