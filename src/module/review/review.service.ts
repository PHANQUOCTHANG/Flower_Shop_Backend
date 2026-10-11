import AppError from "@/utils/appError";
import { IReviewRepository, ReviewListQuery, ReviewMediaInput } from "./review.repository";
import { IReviewImageService } from "./review.image.service";
import { CreateReviewDto } from "./review.request";
import { ReviewResponseDto } from "./review.response";
import { getCache, setCache, deleteCacheByPattern } from "@/utils/cache";
import { OrderStatus } from "@prisma/client";
import logger from "@/utils/logger";

interface CreateReviewInput extends CreateReviewDto {
  media?: ReviewMediaInput[];
}

export interface IReviewService {
  createReview(userId: string, input: CreateReviewInput): Promise<ReviewResponseDto>;
  getProductReviews(productId: string, query: Record<string, unknown>): Promise<any>;
  getProductReviewsBySlug(slug: string, query: Record<string, unknown>): Promise<any>;
  getPendingForUser(userId: string): Promise<any[]>;
  deleteReview(userId: string, reviewId: string, userRole: string): Promise<void>;
  // Quản trị
  listAdmin(query: ReviewListQuery): Promise<any>;
  setVisibility(reviewId: string, isVisible: boolean): Promise<ReviewResponseDto>;
  reply(reviewId: string, reply: string, actorId: string): Promise<ReviewResponseDto>;
}

export class ReviewService implements IReviewService {
  private readonly CACHE_KEY = "reviews";
  private readonly CACHE_TTL = 180;

  constructor(
    private readonly reviewRepo: IReviewRepository,
    private readonly reviewImages: IReviewImageService,
  ) {}

  async createReview(userId: string, input: CreateReviewInput): Promise<ReviewResponseDto> {
    const item = await this.reviewRepo.findReviewableOrderItem(input.orderItemId, userId);
    if (!item) throw new AppError("Không tìm thấy sản phẩm trong đơn hàng của bạn", 404);
    if (item.orderStatus !== OrderStatus.COMPLETED) {
      throw new AppError("Chỉ đánh giá được sau khi đơn hàng đã giao thành công", 403);
    }

    let review;
    try {
      review = await this.reviewRepo.create(userId, {
        orderItemId: item.id,
        orderId: item.orderId,
        productId: item.productId,
        rating: input.rating,
        content: input.content,
        media: input.media,
      });
    } catch (error: any) {
      // orderItemId unique → dòng đơn này đã được đánh giá
      if (error?.code === "P2002") throw new AppError("Bạn đã đánh giá sản phẩm này trong đơn hàng này rồi", 409);
      throw error;
    }

    await this.invalidate(item.productId);
    return ReviewResponseDto.from(review);
  }

  async getProductReviews(productId: string, query: Record<string, unknown>) {
    const cacheKey = `${this.CACHE_KEY}:product:${productId}:${JSON.stringify(query)}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return cached;

    const result = await this.reviewRepo.findByProductId(productId, query);
    const response = { ...result, data: ReviewResponseDto.fromList(result.data) };
    await setCache(cacheKey, response, this.CACHE_TTL);
    return response;
  }

  async getProductReviewsBySlug(slug: string, query: Record<string, unknown>) {
    const cacheKey = `${this.CACHE_KEY}:slug:${slug}:${JSON.stringify(query)}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return cached;

    const result = await this.reviewRepo.findByProductSlug(slug, query);
    const response = { ...result, data: ReviewResponseDto.fromList(result.data) };
    await setCache(cacheKey, response, this.CACHE_TTL);
    return response;
  }

  async getPendingForUser(userId: string) {
    const items = await this.reviewRepo.findPendingForUser(userId);
    return items.map((i: any) => ({
      orderItemId: i.id,
      orderId: i.orderId,
      orderCode: i.order?.orderCode,
      completedAt: i.order?.updatedAt ? new Date(i.order.updatedAt).toISOString() : null,
      productId: i.productId,
      productName: i.productName || i.product?.name || "Sản phẩm",
      productSlug: i.product?.slug ?? "",
      thumbnail: i.productThumbnail || i.product?.thumbnailUrl || null,
      quantity: i.quantity,
    }));
  }

  async deleteReview(userId: string, reviewId: string, userRole: string): Promise<void> {
    const review = await this.reviewRepo.findById(reviewId);
    if (!review) throw new AppError("Đánh giá không tồn tại", 404);
    if (review.userId !== userId && userRole === "CUSTOMER") {
      throw new AppError("Bạn không có quyền xóa đánh giá này", 403);
    }

    await this.reviewRepo.softDelete(reviewId);

    // Xoá media trên Cloudinary (không chặn luồng nếu lỗi)
    const publicIds = (review.media ?? []).map((m: any) => m.publicId).filter(Boolean);
    if (publicIds.length > 0) {
      this.reviewImages.deleteMultiple(publicIds).catch((e) => logger.warn(`[Review] Không xoá được media: ${e.message}`));
    }

    await this.invalidate(review.productId);
  }

  async listAdmin(query: ReviewListQuery) {
    const result = await this.reviewRepo.listAdmin(query);
    return { ...result, data: ReviewResponseDto.fromList(result.data, { admin: true }) };
  }

  async setVisibility(reviewId: string, isVisible: boolean): Promise<ReviewResponseDto> {
    const review = await this.reviewRepo.findById(reviewId);
    if (!review) throw new AppError("Đánh giá không tồn tại", 404);
    const updated = await this.reviewRepo.setVisibility(reviewId, isVisible);
    await this.invalidate(review.productId);
    return ReviewResponseDto.from(updated, { admin: true });
  }

  async reply(reviewId: string, reply: string, actorId: string): Promise<ReviewResponseDto> {
    const review = await this.reviewRepo.findById(reviewId);
    if (!review) throw new AppError("Đánh giá không tồn tại", 404);
    const updated = await this.reviewRepo.reply(reviewId, reply.trim() || null, actorId);
    await this.invalidate(review.productId);
    return ReviewResponseDto.from(updated, { admin: true });
  }

  private async invalidate(productId: string) {
    await Promise.all([
      deleteCacheByPattern("products:*"),
      deleteCacheByPattern(`${this.CACHE_KEY}:product:${productId}:*`),
      deleteCacheByPattern(`${this.CACHE_KEY}:slug:*`),
    ]);
  }
}
