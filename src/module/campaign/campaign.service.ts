import AppError from "@/utils/appError";
import { ICampaignRepository, CampaignQuery, computeSalePrice } from "./campaign.repository";
import { IActivityLogService } from "@/module/activity-log/activity-log.service";
import { Actor } from "@/utils/actor";
import { CreateCampaignDto, UpdateCampaignDto } from "./campaign.request";
import { CampaignResponse } from "./campaign.response";
import { IPaginatedResult } from "@/utils/query";
import logger from "@/utils/logger";
import { ACTIVE_SALE_CACHE_KEY } from "./sale-pricing.service";
import {
  getCache,
  setCache,
  deleteCache,
  deleteCacheByPattern,
  CACHE_NULL,
  isCacheNull,
} from "@/utils/cache";

// Trạng thái nào được phép chuyển sang trạng thái nào — chặn các thay đổi vô lý
// (vd hồi sinh campaign đã ENDED, hoặc kích hoạt khi ngày chưa/đã tới).
const ALLOWED_STATUS_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ["SCHEDULED", "ACTIVE"],
  SCHEDULED: ["DRAFT", "ACTIVE", "ENDED"],
  ACTIVE: ["ENDED"],
  ENDED: [],
};

export interface ICampaignService {
  createCampaign(data: CreateCampaignDto, actor?: Actor): Promise<CampaignResponse>;
  getCampaigns(query: CampaignQuery): Promise<IPaginatedResult<CampaignResponse>>;
  getCampaignById(id: string): Promise<CampaignResponse>;
  updateCampaign(id: string, data: UpdateCampaignDto, actor?: Actor): Promise<CampaignResponse>;
  deleteCampaign(id: string, actor?: Actor): Promise<void>;
  restoreCampaign(id: string, actor?: Actor): Promise<CampaignResponse>;
  updateCampaignStatus(id: string, status: string, actor?: Actor): Promise<CampaignResponse>;
  getActiveCampaign(): Promise<CampaignResponse | null>;
  getActiveCampaignItems(page: number, limit: number): Promise<any>;
  syncCampaignStatuses(): Promise<void>;
}

export class CampaignService implements ICampaignService {
  private readonly CACHE_KEY = "campaigns";
  private readonly CACHE_TTL_LIST = 300; // 5 phút — danh sách campaign ít thay đổi
  private readonly CACHE_TTL_DETAIL = 300; // 5 phút
  private readonly CACHE_TTL_ACTIVE = 120; // 2 phút — campaign active cần fresh hơn

  constructor(
    private readonly campaignRepo: ICampaignRepository,
    private readonly activityLog: IActivityLogService,
  ) {}

  private async audit(message: string, entityId: string | null, actor?: Actor, data?: object) {
    await this.activityLog.record({
      type: "CAMPAIGN_CHANGED",
      message,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "campaign",
      entityId,
      data,
    });
  }

  // Server tự tính salePrice từ giá hiện tại; từ chối giảm cố định ≥ giá; chặn chồng chiến dịch
  private async prepareItems<T extends { productId: string; discountType: string; discountValue: number; limitQuantity?: number | null }>(
    items: T[],
    start: Date,
    end: Date,
    excludeCampaignId?: string,
  ): Promise<(T & { salePrice: number })[]> {
    const prices = await this.campaignRepo.getProductPrices(items.map((i) => i.productId));
    const prepared = items.map((item) => {
      const product = prices.get(item.productId);
      if (!product) throw new AppError("Có sản phẩm không tồn tại hoặc đã bị xoá", 400);
      if (item.discountType === "FIXED_AMOUNT" && item.discountValue >= product.price) {
        throw new AppError(`"${product.name}": số tiền giảm phải nhỏ hơn giá bán (${product.price.toLocaleString("vi-VN")}đ)`, 400);
      }
      const salePrice = computeSalePrice(product.price, item.discountType, item.discountValue);
      if (salePrice >= product.price) throw new AppError(`"${product.name}": giá sale phải thấp hơn giá gốc`, 400);
      return { ...item, salePrice };
    });

    const overlaps = await this.campaignRepo.findOverlapping(items.map((i) => i.productId), start, end, excludeCampaignId);
    if (overlaps.length > 0) {
      const first = overlaps[0];
      const name = prices.get(first.productId)?.name ?? first.productId;
      throw new AppError(
        `"${name}" đang thuộc chiến dịch "${first.campaignName}" có thời gian trùng. Một sản phẩm chỉ nằm trong một chiến dịch tại một thời điểm.`,
        409,
      );
    }
    return prepared;
  }

  // [POST] Tạo chiến dịch mới
  async createCampaign(data: CreateCampaignDto, actor?: Actor): Promise<CampaignResponse> {
    const start = new Date(data.startDate);
    const end = new Date(data.endDate);
    if (end <= start) {
      throw new AppError("Ngày kết thúc phải lớn hơn ngày bắt đầu", 400);
    }
    if ((data.status === "ACTIVE" || data.status === "SCHEDULED") && (!data.items || data.items.length === 0)) {
      throw new AppError("Chiến dịch cần ít nhất một sản phẩm trước khi kích hoạt / đặt lịch", 400);
    }
    if (data.status === "ACTIVE") this._validateStatusTransition("DRAFT", "ACTIVE", start, end);
    if (data.status === "SCHEDULED") this._validateStatusTransition("DRAFT", "SCHEDULED", start, end);

    const items = data.items ? await this.prepareItems(data.items, start, end) : undefined;
    const campaign = await this.campaignRepo.create({ ...data, items });

    await this._invalidateListCache();
    await this.audit(`Tạo chiến dịch "${campaign.name}" (${items?.length ?? 0} sản phẩm)`, campaign.id, actor);

    return new CampaignResponse(campaign);
  }

  // [GET] Danh sách tất cả chiến dịch (phân trang, search, filter)
  async getCampaigns(query: CampaignQuery): Promise<IPaginatedResult<CampaignResponse>> {
    const cacheKey = `${this.CACHE_KEY}:list:${JSON.stringify(query)}`;
    const cached = await getCache<IPaginatedResult<CampaignResponse>>(cacheKey);
    if (cached) return cached;

    const result = await this.campaignRepo.findAll(query);
    const response: IPaginatedResult<CampaignResponse> = {
      ...result,
      data: result.data.map((c) => new CampaignResponse(c)),
    };

    await setCache(cacheKey, response, this.CACHE_TTL_LIST);
    return response;
  }

  // [GET] Chi tiết chiến dịch theo ID
  async getCampaignById(id: string): Promise<CampaignResponse> {
    const cacheKey = `${this.CACHE_KEY}:id:${id}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return cached;

    const campaign = await this.campaignRepo.findById(id);
    if (!campaign) throw new AppError("Không tìm thấy chiến dịch", 404);

    const result = new CampaignResponse(campaign);
    await setCache(cacheKey, result, this.CACHE_TTL_DETAIL);
    return result;
  }

  // [PUT] Cập nhật chiến dịch
  async updateCampaign(id: string, data: UpdateCampaignDto, actor?: Actor): Promise<CampaignResponse> {
    const existing = await this.campaignRepo.findById(id);
    if (!existing) throw new AppError("Không tìm thấy chiến dịch", 404);

    // Luôn so sánh trên cặp ngày hiệu lực (mới nếu có, cũ nếu không) — validate
    // đúng ngay cả khi payload chỉ gửi 1 trong 2 field ngày.
    const effectiveStartDate = data.startDate ? new Date(data.startDate) : existing.startDate;
    const effectiveEndDate = data.endDate ? new Date(data.endDate) : existing.endDate;
    if (effectiveEndDate <= effectiveStartDate) {
      throw new AppError("Ngày kết thúc phải lớn hơn ngày bắt đầu", 400);
    }

    if (data.status && data.status !== existing.status) {
      this._validateStatusTransition(existing.status, data.status, effectiveStartDate, effectiveEndDate);
    }

    let items: UpdateCampaignDto["items"];
    if (data.items) {
      this._validateItemsAgainstSold(existing.items, data.items);
      items = await this.prepareItems(data.items, effectiveStartDate, effectiveEndDate, id);
    } else if (data.startDate || data.endDate) {
      // Đổi thời gian → kiểm tra lại chồng lấn với bộ sản phẩm hiện có
      const overlaps = await this.campaignRepo.findOverlapping(
        existing.items.map((i: any) => i.productId),
        effectiveStartDate,
        effectiveEndDate,
        id,
      );
      if (overlaps.length > 0) {
        throw new AppError(`Thời gian mới trùng với chiến dịch "${overlaps[0].campaignName}" trên cùng sản phẩm`, 409);
      }
    }

    const nextStatus = data.status ?? existing.status;
    const itemCount = items ? items.length : existing.items.length;
    if ((nextStatus === "ACTIVE" || nextStatus === "SCHEDULED") && itemCount === 0) {
      throw new AppError("Chiến dịch cần ít nhất một sản phẩm trước khi kích hoạt / đặt lịch", 400);
    }

    const updated = await this.campaignRepo.update(id, { ...data, items });

    await Promise.all([deleteCache(`${this.CACHE_KEY}:id:${id}`), this._invalidateListCache()]);
    await this.audit(`Sửa chiến dịch "${updated.name}"`, id, actor, { fields: Object.keys(data) });

    return new CampaignResponse(updated);
  }

  // [PATCH] Đổi trạng thái nhanh (không cần gửi lại toàn bộ payload)
  async updateCampaignStatus(id: string, status: string, actor?: Actor): Promise<CampaignResponse> {
    const existing = await this.campaignRepo.findById(id);
    if (!existing) throw new AppError("Không tìm thấy chiến dịch", 404);

    if (status !== existing.status) {
      this._validateStatusTransition(existing.status, status, existing.startDate, existing.endDate);
    }
    if ((status === "ACTIVE" || status === "SCHEDULED") && existing.items.length === 0) {
      throw new AppError("Chiến dịch cần ít nhất một sản phẩm trước khi kích hoạt / đặt lịch", 400);
    }

    const updated = await this.campaignRepo.update(id, { status } as UpdateCampaignDto);

    await Promise.all([deleteCache(`${this.CACHE_KEY}:id:${id}`), this._invalidateListCache()]);
    await this.audit(`Chiến dịch "${updated.name}": ${existing.status} → ${status}`, id, actor, { from: existing.status, to: status });

    return new CampaignResponse(updated);
  }

  // [DELETE] Xóa (mềm) chiến dịch
  async deleteCampaign(id: string, actor?: Actor): Promise<void> {
    const existing = await this.campaignRepo.findById(id);
    if (!existing) throw new AppError("Không tìm thấy chiến dịch", 404);

    await this.campaignRepo.delete(id);

    await Promise.all([deleteCache(`${this.CACHE_KEY}:id:${id}`), this._invalidateListCache()]);
    await this.audit(`Xoá chiến dịch "${existing.name}"`, id, actor);
  }

  // [PATCH] Khôi phục chiến dịch đã xóa mềm
  async restoreCampaign(id: string, actor?: Actor): Promise<CampaignResponse> {
    const restored = await this.campaignRepo.restore(id);
    if (!restored) throw new AppError("Không tìm thấy chiến dịch", 404);

    await Promise.all([deleteCache(`${this.CACHE_KEY}:id:${id}`), this._invalidateListCache()]);
    await this.audit(`Khôi phục chiến dịch "${restored.name}"`, id, actor);

    return new CampaignResponse(restored);
  }

  // [GET] Campaign đang active (Public — dùng cho banner trang chủ)
  async getActiveCampaign(): Promise<CampaignResponse | null> {
    const cacheKey = `${this.CACHE_KEY}:active`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return isCacheNull(cached) ? null : cached;

    const active = await this.campaignRepo.findActiveCampaign();
    if (!active) {
      await setCache(cacheKey, CACHE_NULL, this.CACHE_TTL_ACTIVE);
      return null;
    }

    const result = new CampaignResponse(active);
    await setCache(cacheKey, result, this.CACHE_TTL_ACTIVE);
    return result;
  }

  // [GET] Sản phẩm trong campaign active (Public — phân trang)
  async getActiveCampaignItems(page: number, limit: number): Promise<any> {
    const cacheKey = `${this.CACHE_KEY}:active:items:${page}:${limit}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return cached;

    const result = await this.campaignRepo.findActiveCampaignItems(page, limit);
    const totalPages = Math.ceil(result.total / limit);

    const response = {
      campaign: result.campaign ? new CampaignResponse(result.campaign) : null,
      items: result.items.map((i: any) => ({
        id: i.id,
        productId: i.productId,
        discountValue: Number(i.discountValue),
        discountType: i.discountType,
        salePrice: Number(i.salePrice),
        limitQuantity: i.limitQuantity,
        soldQuantity: i.soldQuantity,
        product: i.product,
      })),
      meta: { total: result.total, page: result.page, limit: result.limit, totalPages },
    };

    await setCache(cacheKey, response, this.CACHE_TTL_ACTIVE);
    return response;
  }

  // Cron (BullMQ repeatable job) — tự động chuyển SCHEDULED→ACTIVE→ENDED theo thời gian.
  // Không emit socket (không cần realtime) — client thấy thay đổi qua refetch/staleTime.
  async syncCampaignStatuses(): Promise<void> {
    const [activatedCount, endedCount] = await Promise.all([
      this.campaignRepo.activateDueCampaigns(),
      this.campaignRepo.endExpiredCampaigns(),
    ]);

    if (activatedCount > 0 || endedCount > 0) {
      logger.info(
        `[CampaignSync] Kích hoạt ${activatedCount} chiến dịch, kết thúc ${endedCount} chiến dịch`,
      );
      await this._invalidateListCache();
    }
  }

  // ─── Private helpers ─────────────────────────────────────────────────────────

  private _validateStatusTransition(
    currentStatus: string,
    newStatus: string,
    startDate: Date,
    endDate: Date,
  ): void {
    const allowed = ALLOWED_STATUS_TRANSITIONS[currentStatus] ?? [];
    if (!allowed.includes(newStatus)) {
      throw new AppError(
        `Không thể chuyển trạng thái từ ${currentStatus} sang ${newStatus}`,
        400,
      );
    }

    const now = new Date();
    if (newStatus === "ACTIVE" && (now < new Date(startDate) || now > new Date(endDate))) {
      throw new AppError(
        "Chỉ có thể kích hoạt chiến dịch khi thời gian hiện tại nằm trong khoảng bắt đầu - kết thúc",
        400,
      );
    }
    if (newStatus === "SCHEDULED" && new Date(startDate) <= now) {
      throw new AppError("Ngày bắt đầu phải ở tương lai để đặt lịch", 400);
    }
  }

  private _validateItemsAgainstSold(existingItems: any[], incomingItems: UpdateCampaignDto["items"]): void {
    if (!incomingItems) return;
    const existingByProductId = new Map(existingItems.map((item) => [item.productId, item]));

    for (const incoming of incomingItems) {
      const existing = existingByProductId.get(incoming.productId);
      if (
        existing &&
        existing.soldQuantity > 0 &&
        incoming.limitQuantity != null &&
        incoming.limitQuantity < existing.soldQuantity
      ) {
        throw new AppError(
          `Không thể đặt giới hạn thấp hơn số đã bán (${existing.soldQuantity}) của sản phẩm này`,
          400,
        );
      }
    }
  }

  private async _invalidateListCache(): Promise<void> {
    await Promise.all([
      deleteCacheByPattern(`${this.CACHE_KEY}:list:*`),
      deleteCache(`${this.CACHE_KEY}:active`),
      deleteCacheByPattern(`${this.CACHE_KEY}:active:items:*`),
      deleteCache(ACTIVE_SALE_CACHE_KEY), // Bản đồ giá sale dùng chung cho product/cart/wishlist
      deleteCacheByPattern(`products:*`), // Giá hiệu lực đổi → danh sách/chi tiết sản phẩm đổi
    ]);
  }
}
