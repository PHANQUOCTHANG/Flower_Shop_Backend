import { ActivityLog, PrismaClient, Prisma } from "@prisma/client";

export interface ActivityLogQuery {
  page?: number;
  limit?: number;
  type?: string;
  actorId?: string;
  entityType?: string;
  entityId?: string;
  from?: Date;
  to?: Date;
  unreadOnly?: boolean;
}

export interface ActivityLogCreate {
  type: string;
  message: string;
  data?: object;
  actorId?: string | null;
  actorType?: "CUSTOMER" | "ADMIN" | "SYSTEM";
  entityType?: string | null;
  entityId?: string | null;
}

export type ActivityLogWithRead = ActivityLog & { isReadByMe: boolean; actorName?: string | null };

export interface IActivityLogRepository {
  create(data: ActivityLogCreate): Promise<ActivityLog>;
  // Danh sách kèm trạng thái đã đọc của chính người xem
  findAll(query: ActivityLogQuery, viewerId: string): Promise<{
    data: ActivityLogWithRead[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }>;
  markAsRead(id: string, viewerId: string): Promise<boolean>;
  markAllAsRead(viewerId: string): Promise<number>;
  countUnread(viewerId: string): Promise<number>;
  deleteOlderThan(date: Date): Promise<number>;
}

export class ActivityLogRepository implements IActivityLogRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(data: ActivityLogCreate): Promise<ActivityLog> {
    return this.prisma.activityLog.create({
      data: {
        type: data.type,
        message: data.message,
        data: (data.data as Prisma.InputJsonValue) ?? undefined,
        actorId: data.actorId ?? null,
        actorType: data.actorType ?? "SYSTEM",
        entityType: data.entityType ?? null,
        entityId: data.entityId ?? null,
      },
    });
  }

  async findAll(query: ActivityLogQuery, viewerId: string) {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    const where: Prisma.ActivityLogWhereInput = {
      ...(query.type && { type: query.type }),
      ...(query.actorId && { actorId: query.actorId }),
      ...(query.entityType && { entityType: query.entityType }),
      ...(query.entityId && { entityId: query.entityId }),
      ...((query.from || query.to) && {
        createdAt: { ...(query.from && { gte: query.from }), ...(query.to && { lte: query.to }) },
      }),
      ...(query.unreadOnly && { reads: { none: { userId: viewerId } } }),
    };

    const [rows, total] = await Promise.all([
      this.prisma.activityLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        include: { reads: { where: { userId: viewerId }, select: { userId: true } } },
      }),
      this.prisma.activityLog.count({ where }),
    ]);

    // Tên người thực hiện (một truy vấn cho cả trang)
    const actorIds = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
    const actors = actorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, fullName: true } })
      : [];
    const actorName = new Map(actors.map((a) => [a.id, a.fullName]));

    const data: ActivityLogWithRead[] = rows.map(({ reads, ...log }) => ({
      ...log,
      isReadByMe: reads.length > 0,
      actorName: log.actorId ? actorName.get(log.actorId) ?? null : null,
    }));

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async markAsRead(id: string, viewerId: string): Promise<boolean> {
    const exists = await this.prisma.activityLog.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return false;
    await this.prisma.activityLogRead.upsert({
      where: { logId_userId: { logId: id, userId: viewerId } },
      update: {},
      create: { logId: id, userId: viewerId },
    });
    return true;
  }

  async markAllAsRead(viewerId: string): Promise<number> {
    const unread = await this.prisma.activityLog.findMany({
      where: { reads: { none: { userId: viewerId } } },
      select: { id: true },
      take: 2000,
    });
    if (unread.length === 0) return 0;
    const result = await this.prisma.activityLogRead.createMany({
      data: unread.map((l) => ({ logId: l.id, userId: viewerId })),
      skipDuplicates: true,
    });
    return result.count;
  }

  async countUnread(viewerId: string): Promise<number> {
    return this.prisma.activityLog.count({ where: { reads: { none: { userId: viewerId } } } });
  }

  async deleteOlderThan(date: Date): Promise<number> {
    const result = await this.prisma.activityLog.deleteMany({ where: { createdAt: { lt: date } } });
    return result.count;
  }
}
