import { Request, Response } from "express";
import { reviewService, reviewImageService } from "@/config/container";
import { ApiResponse } from "@/utils/apiResponse";
import asyncHandler from "@/utils/asyncHandler";
import { getUserId } from "@/helpers/getUserId";
import { firstString } from "@/utils/validation";

// [POST] /api/v1/reviews — khách gửi đánh giá (upload + tạo trong cùng request)
export const createReview = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const files = req.files as Express.Multer.File[] | undefined;
  const media = files && files.length > 0 ? reviewImageService.convertUploadedFilesToMedia(files) : undefined;

  const data = await reviewService.createReview(userId, { ...req.body, ...(media && { media }) });
  return res.status(201).json(ApiResponse.success(data, "Đánh giá của bạn đã được ghi lại"));
});

// [GET] /api/v1/reviews/product/:productId
export const getProductReviews = asyncHandler(async (req: Request, res: Response) => {
  const { productId } = req.params as { productId: string };
  const result = await reviewService.getProductReviews(productId, req.query as Record<string, unknown>);
  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/reviews/product/slug/:slug
export const getReviewsByProductSlug = asyncHandler(async (req: Request, res: Response) => {
  const { slug } = req.params as { slug: string };
  const result = await reviewService.getProductReviewsBySlug(slug, req.query as Record<string, unknown>);
  return res.status(200).json(ApiResponse.paginate(result));
});

// [GET] /api/v1/reviews/me/pending — các sản phẩm đã mua chưa đánh giá
export const getMyPending = asyncHandler(async (req: Request, res: Response) => {
  const data = await reviewService.getPendingForUser(getUserId(req));
  return res.status(200).json(ApiResponse.success(data));
});

// [DELETE] /api/v1/reviews/:id
export const deleteReview = asyncHandler(async (req: Request, res: Response) => {
  const userId = getUserId(req);
  await reviewService.deleteReview(userId, req.params.id as string, req.user?.role || "CUSTOMER");
  return res.status(200).json(ApiResponse.success(null, "Xóa đánh giá thành công"));
});

// [GET] /api/v1/reviews/admin — danh sách quản trị
export const listAdmin = asyncHandler(async (req: Request, res: Response) => {
  const visible = firstString(req.query.isVisible);
  const hasReply = firstString(req.query.hasReply);
  const result = await reviewService.listAdmin({
    page: Number(firstString(req.query.page)) || 1,
    limit: Number(firstString(req.query.limit)) || 20,
    rating: Number(firstString(req.query.rating)) || undefined,
    productId: firstString(req.query.productId),
    isVisible: visible === "true" ? true : visible === "false" ? false : undefined,
    hasReply: hasReply === "true" ? true : hasReply === "false" ? false : undefined,
    search: firstString(req.query.search),
  });
  return res.status(200).json(ApiResponse.paginate(result));
});

// [PATCH] /api/v1/reviews/:id/visibility
export const setVisibility = asyncHandler(async (req: Request, res: Response) => {
  const data = await reviewService.setVisibility(req.params.id as string, req.body.isVisible);
  return res.status(200).json(ApiResponse.success(data, req.body.isVisible ? "Đã hiện đánh giá" : "Đã ẩn đánh giá"));
});

// [PATCH] /api/v1/reviews/:id/reply
export const reply = asyncHandler(async (req: Request, res: Response) => {
  const data = await reviewService.reply(req.params.id as string, req.body.reply, getUserId(req));
  return res.status(200).json(ApiResponse.success(data, "Đã lưu phản hồi"));
});
