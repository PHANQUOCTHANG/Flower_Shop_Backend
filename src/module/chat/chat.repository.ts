import { BaseQuery } from "@/utils/query";
import { PrismaClient, Chat, Message } from "@prisma/client";
import { AIService } from "@/module/chat/ai.service";
import { getSearchPattern } from "@/utils/searchUtils";

export interface IChatRepository {
  getOrCreateChat(userId: string, adminId?: string | null): Promise<Chat>;
  createMessage(data: {
    chatId: string;
    senderId: string;
    senderRole: string;
    content?: string;
    mediaUrl?: string;
    mediaPublicId?: string;
    mediaType?: string;
    mediaName?: string;
    mediaSize?: number;
  }): Promise<Message>;
  getMessages(chatId: string, query: any): Promise<any>;
  findAll(query: ChatListQuery): Promise<any>;
  findById(chatId: string): Promise<Chat | null>;
  // readerRole "admin": đánh dấu tin của khách đã đọc; "user": tin của nhân viên đã đọc
  markMessagesAsRead(chatId: string, readerRole?: "admin" | "user"): Promise<number>;
  updateChat(chatId: string, data: { status?: string; adminId?: string | null }): Promise<Chat>;
  countUnreadForUser(userId: string): Promise<number>;
}

export interface ChatListQuery extends BaseQuery {
  status?: "open" | "closed";
  assignedTo?: string;
  unreadOnly?: boolean;
}

export class ChatRepository implements IChatRepository {
  constructor(private readonly prisma: PrismaClient) {}

  // Mỗi khách đúng một hội thoại mỗi loại (unique userId+kind) — upsert nên 2 request
  // song song không tạo 2 hội thoại
  async getOrCreateChat(
    userId: string,
    adminId: string | null = null,
  ): Promise<Chat> {
    const kind = adminId === AIService.AI_ID ? "AI" : "SHOP";
    return this.prisma.chat.upsert({
      where: { userId_kind: { userId, kind } },
      update: {},
      create: { userId, adminId: kind === "AI" ? AIService.AI_ID : null, kind, status: "open" },
    });
  }

  async findById(chatId: string): Promise<Chat | null> {
    return this.prisma.chat.findUnique({ where: { id: chatId } });
  }

  async createMessage(data: {
    chatId: string;
    senderId: string;
    senderRole: string;
    content?: string;
    mediaUrl?: string;
    mediaPublicId?: string;
    mediaType?: string;
    mediaName?: string;
    mediaSize?: number;
  }): Promise<Message> {
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.message.create({ data });

      await tx.chat.update({
        where: { id: data.chatId },
        data: {
          lastMessageAt: new Date(),
          // Chỉ cập nhật adminId khi người gửi là admin thật (không phải AI)
          ...(data.senderRole === "admin" && data.senderId !== AIService.AI_ID
            ? { adminId: data.senderId }
            : {}),
        },
      });

      return message;
    });
  }

  // Tin nhắn: cursor (createdAt của tin cũ nhất đã có) để tải thêm; không có cursor →
  // trang đầu. Trả về trang mới nhất → cũ hơn, đảo lại theo thời gian cho client.
  async getMessages(chatId: string, query: any) {
    const limit = Math.min(Number(query.limit) || 20, 100);
    const cursor = query.cursor ? new Date(String(query.cursor)) : null;
    const validCursor = cursor && !Number.isNaN(cursor.getTime()) ? cursor : null;

    const [messages, total] = await Promise.all([
      this.prisma.message.findMany({
        where: { chatId, ...(validCursor && { createdAt: { lt: validCursor } }) },
        orderBy: { createdAt: "desc" },
        take: limit + 1, // lấy dư 1 để biết còn nữa không
      }),
      this.prisma.message.count({ where: { chatId } }),
    ]);

    const hasMore = messages.length > limit;
    const pageItems = hasMore ? messages.slice(0, limit) : messages;
    const oldest = pageItems[pageItems.length - 1];

    return {
      data: [...pageItems].reverse(),
      nextCursor: hasMore && oldest ? oldest.createdAt.toISOString() : null,
      hasMore,
      total,
      limit,
    };
  }

  async findAll(query: ChatListQuery) {
    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Number(query.limit) || 20, 50);

    const where: any = {
      messages: { some: {} },
      kind: "SHOP", // Hội thoại AI không vào inbox nhân viên
      ...(query.status && { status: query.status }),
      ...(query.assignedTo && { adminId: query.assignedTo }),
      ...(query.unreadOnly && { messages: { some: { senderRole: "user", isRead: false } } }),
    };

    if (query.search) {
      const normalizedSearch = getSearchPattern(query.search);
      where.user = {
        OR: [
          { fullName: { contains: normalizedSearch, mode: "insensitive" } },
          { email: { contains: query.search, mode: "insensitive" } },
          { phone: { contains: query.search } },
        ],
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.chat.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: { select: { id: true, fullName: true, avatar: true, email: true } },
          admin: { select: { id: true, fullName: true } },
          messages: { orderBy: { createdAt: "desc" }, take: 1 },
          // Số tin của khách chưa đọc
          _count: { select: { messages: { where: { senderRole: "user", isRead: false } } } },
        },
        orderBy: { lastMessageAt: "desc" },
      }),
      this.prisma.chat.count({ where }),
    ]);

    return {
      data: data.map(({ _count, ...chat }) => ({ ...chat, unreadCount: _count.messages })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async markMessagesAsRead(chatId: string, readerRole: "admin" | "user" = "admin"): Promise<number> {
    const result = await this.prisma.message.updateMany({
      where: {
        chatId,
        isRead: false,
        // Nhân viên đọc → tin của khách; khách đọc → tin của nhân viên/AI
        senderRole: readerRole === "admin" ? { notIn: ["admin", "ai"] } : { in: ["admin", "ai"] },
      },
      data: { isRead: true },
    });
    return result.count;
  }

  async updateChat(chatId: string, data: { status?: string; adminId?: string | null }): Promise<Chat> {
    return this.prisma.chat.update({ where: { id: chatId }, data });
  }

  async countUnreadForUser(userId: string): Promise<number> {
    return this.prisma.message.count({
      where: { isRead: false, senderRole: "admin", chat: { userId, kind: "SHOP" } },
    });
  }
}
