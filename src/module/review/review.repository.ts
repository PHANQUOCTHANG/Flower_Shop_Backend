import { PrismaClient, Prisma, OrderStatus } from "@prisma/client";

export interface ReviewMediaInput {
  url: string;
  publicId: string;
  type: "image" | "video";
}

export interface ReviewListQuery {
  page?: number;
  limit?: number;
  rating?: number;
  productId?: string;
  isVisible?: boolean;
  hasReply?: boolean;
  search?: string;
}

const REVIEW_INCLUDE = {
  user: { select: { id: true, fullName: true, avatar: true } },
  media: true,
  product: { select: { id: true, name: true, slug: true, thumbnailUrl: true } },
} satisfies Prisma.ReviewInclude;

export type ReviewWithRelations = Prisma.ReviewGetPayload<{ include: typeof REVIEW_INCLUDE }>;

export interface IReviewRepository {
  // Dòng đơn đủ điều kiện đánh giá: thuộc user, đơn đã hoàn tất
  findReviewableOrderItem(orderItemId: string, userId: string): Promise<{
    id: string;
    orderId: string;
    productId: string;
    orderStatus: OrderStatus;
    orderUserId: string;
    productName: string | null;
  } | null>;
  // Tạo review + media, đánh dấu dòng đơn đã đánh giá, cập nhật ratingAvg/ratingCount — một transaction
  create(userId: string, data: { orderItemId: string; orderId: string; productId: string; rating: number; content?: string; media?: ReviewMediaInput[] }): Promise<ReviewWithRelations>;
  findByProductId(productId: string, query: Record<string, unknown>): Promise<any>;
  findByProductSlug(slug: string, query: Record<string, unknown>): Promise<any>;
  findById(id: string): Promise<ReviewWithRelations | null>;
  // Xoá mềm + cập nhật lại thống kê sản phẩm — một transaction
  softDelete(id: string): Promise<void>;
  setVisibility(id: string, isVisible: boolean): Promise<ReviewWithRelations>;
  reply(id: string, reply: string | null, repliedById: string): Promise<ReviewWithRelations>;
  listAdmin(query: ReviewListQuery): Promise<{ data: ReviewWithRelations[]; total: number; page: number; limit: number; totalPages: number }>;
  // Các dòng đơn của user chưa đánh giá (đơn hoàn tất)
  findPendingForUser(userId: string): Promise<any[]>;
}

export class ReviewRepository implements IReviewRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findReviewableOrderItem(orderItemId: string, userId: string) {
    const item = await this.prisma.orderItem.findUnique({
      where: { id: orderItemId },
      select: {
        id: true,
        orderId: true,
        productId: true,
        productName: true,
        order: { select: { status: true, userId: true } },
      },
    });
    if (!item || item.order.userId !== userId) return null;
    return {
      id: item.id,
      orderId: item.orderId,
      productId: item.productId,
      orderStatus: item.order.status,
      orderUserId: item.order.userId,
      productName: item.productName,
    };
  }

  async create(
    userId: string,
    data: { orderItemId: string; orderId: string; productId: string; rating: number; content?: string; media?: ReviewMediaInput[] },
  ): Promise<ReviewWithRelations> {
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.review.create({
        data: {
          rating: data.rating,
          content: data.content || null,
          productId: data.productId,
          orderId: data.orderId,
          orderItemId: data.orderItemId,
          userId,
          media: { create: data.media ?? [] },
        },
        include: REVIEW_INCLUDE,
      });
      await tx.orderItem.update({ where: { id: data.orderItemId }, data: { isReview: true } });
      await this.refreshProductStats(tx, data.productId);
      return review;
    });
  }

  private async refreshProductStats(tx: Prisma.TransactionClient, productId: string) {
    const agg = await tx.review.aggregate({
      where: { productId, isVisible: true, deletedAt: null },
      _avg: { rating: true },
      _count: { _all: true },
    });
    await tx.product.update({
      where: { id: productId },
      data: {
        ratingAvg: Math.round((agg._avg.rating ?? 0) * 10) / 10,
        ratingCount: agg._count._all,
      },
    });
  }

  private async listByWhere(where: Prisma.ReviewWhereInput, query: Record<string, unknown>) {
    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Number(query.limit) || 10, 50);
    const rating = Number(query.rating);
    const filtered: Prisma.ReviewWhereInput = { ...where, ...(rating >= 1 && rating <= 5 ? { rating } : {}) };
    const sort = String(query.sort || "newest");
    const orderBy: Prisma.ReviewOrderByWithRelationInput[] =
      sort === "highest" ? [{ rating: "desc" }, { createdAt: "desc" }]
      : sort === "lowest" ? [{ rating: "asc" }, { createdAt: "desc" }]
      : sort === "media" ? [{ media: { _count: "desc" } }, { createdAt: "desc" }]
      : [{ createdAt: "desc" }];

    const [data, total, aggregate, starGroups] = await Promise.all([
      this.prisma.review.findMany({
        where: filtered,
        include: REVIEW_INCLUDE,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
      }),
      this.prisma.review.count({ where: filtered }),
      this.prisma.review.aggregate({ where, _avg: { rating: true }, _count: { _all: true } }),
      this.prisma.review.groupBy({ by: ["rating"], where, _count: { rating: true } }),
    ]);

    const starCounts = [5, 4, 3, 2, 1].map((star) => ({
      star,
      count: starGroups.find((g) => g.rating === star)?._count.rating ?? 0,
    }));

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      stats: { avgRating: Math.round((aggregate._avg.rating ?? 0) * 10) / 10, totalReviews: aggregate._count._all, starCounts },
    };
  }

  async findByProductId(productId: string, query: Record<string, unknown>) {
    return this.listByWhere({ productId, isVisible: true, deletedAt: null }, query);
  }

  async findByProductSlug(slug: string, query: Record<string, unknown>) {
    return this.listByWhere({ product: { slug }, isVisible: true, deletedAt: null }, query);
  }

  async findById(id: string): Promise<ReviewWithRelations | null> {
    return this.prisma.review.findFirst({ where: { id, deletedAt: null }, include: REVIEW_INCLUDE });
  }

  async softDelete(id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const review = await tx.review.update({
        where: { id },
        data: { deletedAt: new Date(), isVisible: false },
        select: { productId: true, orderItemId: true },
      });
      // Cho phép đánh giá lại dòng đơn này
      if (review.orderItemId) {
        await tx.orderItem.update({ where: { id: review.orderItemId }, data: { isReview: false } }).catch(() => null);
        await tx.review.update({ where: { id }, data: { orderItemId: null } });
      }
      await this.refreshProductStats(tx, review.productId);
    });
  }

  async setVisibility(id: string, isVisible: boolean): Promise<ReviewWithRelations> {
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.review.update({ where: { id }, data: { isVisible }, include: REVIEW_INCLUDE });
      await this.refreshProductStats(tx, review.productId);
      return review;
    });
  }

  async reply(id: string, reply: string | null, repliedById: string): Promise<ReviewWithRelations> {
    return this.prisma.review.update({
      where: { id },
      data: reply ? { reply, repliedAt: new Date(), repliedById } : { reply: null, repliedAt: null, repliedById: null },
      include: REVIEW_INCLUDE,
    });
  }

  async listAdmin(query: ReviewListQuery) {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 20, 100);
    const where: Prisma.ReviewWhereInput = {
      deletedAt: null,
      ...(query.rating && { rating: query.rating }),
      ...(query.productId && { productId: query.productId }),
      ...(query.isVisible !== undefined && { isVisible: query.isVisible }),
      ...(query.hasReply === true && { reply: { not: null } }),
      ...(query.hasReply === false && { reply: null }),
      ...(query.search && {
        OR: [
          { content: { contains: query.search, mode: "insensitive" } },
          { product: { name: { contains: query.search, mode: "insensitive" } } },
          { user: { fullName: { contains: query.search, mode: "insensitive" } } },
        ],
      }),
    };
    const [data, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        include: REVIEW_INCLUDE,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.review.count({ where }),
    ]);
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async findPendingForUser(userId: string) {
    return this.prisma.orderItem.findMany({
      where: { isReview: false, order: { userId, status: OrderStatus.COMPLETED } },
      select: {
        id: true,
        orderId: true,
        productId: true,
        productName: true,
        productThumbnail: true,
        quantity: true,
        order: { select: { orderCode: true, updatedAt: true } },
        product: { select: { name: true, slug: true, thumbnailUrl: true } },
      },
      orderBy: { order: { updatedAt: "desc" } },
      take: 50,
    });
  }
}
