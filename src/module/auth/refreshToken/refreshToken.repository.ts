import { PrismaClient, RefreshToken } from "@prisma/client";

export interface IRefreshTokenRepository {
  create(data: { userId: string; token: string; expiresAt: Date; userAgent?: string | null }): Promise<RefreshToken>;
  findValid(token: string): Promise<RefreshToken | null>;
  findByToken(token: string): Promise<RefreshToken | null>;
  // Xoay vòng: thu hồi token cũ và ghi nhớ token thay thế (cho cửa sổ dung thứ)
  rotate(oldToken: string, newToken: string): Promise<void>;
  revoke(token: string): Promise<void>;
  revokeAllByUser(userId: string): Promise<void>;
  findByUserId(userId: string): Promise<RefreshToken[]>;
  deleteExpired(): Promise<number>;
}

// Số phiên tối đa mỗi người dùng — vượt quá thì thu hồi phiên cũ nhất
const MAX_SESSIONS_PER_USER = 5;

export class RefreshTokenRepository implements IRefreshTokenRepository {
  constructor(private readonly prisma: PrismaClient) {}

  // Tạo token mới cho một phiên; KHÔNG xoá phiên của thiết bị khác
  async create(data: { userId: string; token: string; expiresAt: Date; userAgent?: string | null }): Promise<RefreshToken> {
    const created = await this.prisma.refreshToken.create({
      data: {
        userId: data.userId,
        token: data.token,
        expiresAt: data.expiresAt,
        revoked: false,
        userAgent: data.userAgent?.slice(0, 255) ?? null,
        lastUsedAt: new Date(),
      },
    });

    // Giới hạn số phiên còn hiệu lực
    const active = await this.prisma.refreshToken.findMany({
      where: { userId: data.userId, revoked: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (active.length > MAX_SESSIONS_PER_USER) {
      const toRevoke = active.slice(MAX_SESSIONS_PER_USER).map((t) => t.id);
      await this.prisma.refreshToken.updateMany({
        where: { id: { in: toRevoke } },
        data: { revoked: true },
      });
    }

    return created;
  }

  // Token chưa bị thu hồi và còn hạn
  async findValid(token: string): Promise<RefreshToken | null> {
    return this.prisma.refreshToken.findFirst({
      where: { token, revoked: false, expiresAt: { gt: new Date() } },
    });
  }

  async findByToken(token: string): Promise<RefreshToken | null> {
    return this.prisma.refreshToken.findUnique({ where: { token } });
  }

  async rotate(oldToken: string, newToken: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { token: oldToken },
      data: { revoked: true, replacedByToken: newToken, replacedAt: new Date(), lastUsedAt: new Date() },
    });
  }

  async revoke(token: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { token },
      data: { revoked: true },
    });
  }

  async revokeAllByUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true },
    });
  }

  async findByUserId(userId: string): Promise<RefreshToken[]> {
    return this.prisma.refreshToken.findMany({ where: { userId } });
  }

  // Dọn token hết hạn / đã thu hồi quá 7 ngày
  async deleteExpired(): Promise<number> {
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const result = await this.prisma.refreshToken.deleteMany({
      where: {
        OR: [{ expiresAt: { lt: new Date() } }, { revoked: true, updatedAt: { lt: weekAgo } }],
      },
    });
    return result.count;
  }
}
