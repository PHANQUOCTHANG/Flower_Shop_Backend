import slugify from "slugify";
import AppError from "@/utils/appError";
import { IProductRepository } from "./product.repository";
import { ProductResponseDto } from "./product.response";
import { CreateProductDto, UpdateProductDto, BulkProductDto } from "./product.request";
import { ICampaignRepository } from "@/module/campaign/campaign.repository";
import { IActivityLogService } from "@/module/activity-log/activity-log.service";
import { Actor } from "@/utils/actor";
import { ProductQuery } from "@/module/product/product.type";
import { IImageService } from "@/module/product/image.service";
import {
  getCache,
  setCache,
  deleteCache,
  deleteCacheByPattern,
  CACHE_NULL,
  isCacheNull,
} from "@/utils/cache";
import { AIService } from "@/module/chat/ai.service";
import { sanitizeProductHtml, stripHtml } from "@/utils/sanitizeHtml";
import { ISalePricingService } from "@/module/campaign/sale-pricing.service";

export interface IProductService {
  create(dto: CreateProductDto, actor?: Actor): Promise<ProductResponseDto>;
  // isAdmin = true mới được lọc theo status nháp/ẩn; khách luôn chỉ thấy active
  findAll(query: ProductQuery, isAdmin?: boolean): Promise<any>;
  findById(id: string): Promise<ProductResponseDto>;
  // Trang công khai: chỉ trả sản phẩm đang bán
  findBySlug(slug: string, isAdmin?: boolean): Promise<ProductResponseDto>;
  update(id: string, dto: UpdateProductDto, actor?: Actor): Promise<ProductResponseDto>;
  delete(id: string, actor?: Actor): Promise<void>;
  // Thao tác hàng loạt (đổi trạng thái, còn hàng, danh mục, xoá mềm)
  bulkUpdate(dto: BulkProductDto, actor?: Actor): Promise<{ affected: number }>;
  // Nhân bản thành bản nháp (không sao chép ảnh — admin tải ảnh mới)
  duplicate(id: string, actor?: Actor): Promise<ProductResponseDto>;
  findGroupedByCategory(limit: number): Promise<any>;
  // Thùng rác (sản phẩm đã xóa mềm)
  findTrash(query: ProductQuery): Promise<any>;
  hardDelete(id: string): Promise<void>;
  restore(id: string): Promise<ProductResponseDto>;
}

export class ProductService implements IProductService {
  private readonly CACHE_KEY = "products";
  private readonly CACHE_TTL_LIST = 600; // 10 phút - danh sách sản phẩm (ít thay đổi)
  private readonly CACHE_TTL_DETAIL = 900; // 15 phút - chi tiết sản phẩm (rất ít thay đổi)
  private readonly CACHE_TTL_SEARCH = 300; // 5 phút - tìm kiếm/lọc (hay thay đổi)
  private readonly CACHE_TTL_NOT_FOUND = 30; // 30 giây - chống penetration cho id/slug không tồn tại

  constructor(
    private readonly productRepo: IProductRepository,
    private readonly imageService: IImageService,
    private readonly salePricing: ISalePricingService,
    private readonly campaignRepo: ICampaignRepository,
    private readonly activityLog: IActivityLogService,
  ) {}

  // Slug duy nhất: thêm hậu tố -2, -3... khi trùng (kể cả sản phẩm ẩn / đã xoá mềm)
  private async uniqueSlug(base: string, excludeId?: string): Promise<string> {
    const root = slugify(base, { lower: true, strict: true }) || "san-pham";
    let candidate = root;
    for (let i = 2; i < 1000; i++) {
      const existed = await this.productRepo.findBySlug(candidate, true);
      if (!existed || existed.id === excludeId) return candidate;
      candidate = `${root}-${i}`;
    }
    return `${root}-${Date.now()}`;
  }

  private async assertCategoriesExist(categoryIds?: string[]) {
    if (!categoryIds || categoryIds.length === 0) return;
    const count = await this.productRepo.countCategories(categoryIds);
    if (count !== new Set(categoryIds).size) throw new AppError("Có danh mục không tồn tại hoặc đã bị xoá", 400);
  }

  // Xóa toàn bộ cache liên quan tới một sản phẩm cụ thể
  private async invalidateProductCache(id: string, slug: string) {
    await Promise.all([
      deleteCache(`${this.CACHE_KEY}:id:${id}`),
      deleteCache(`${this.CACHE_KEY}:slug:public:${slug}`),
      deleteCache(`${this.CACHE_KEY}:slug:admin:${slug}`),
      deleteCacheByPattern(`${this.CACHE_KEY}:list:*`),
      deleteCacheByPattern(`${this.CACHE_KEY}:grouped:*`),
      AIService.invalidateKnowledgeCache(),
    ]);
  }

  // Tạo sản phẩm mới
  async create(dto: CreateProductDto, actor?: Actor): Promise<ProductResponseDto> {
    await this.assertCategoriesExist(dto.categoryIds);
    // Slug chuẩn SEO, tự thêm hậu tố khi trùng (kể cả sản phẩm ẩn/nháp — slug là unique ở DB)
    const slug = await this.uniqueSlug(dto.name);

    if (dto.sku) {
      const skuClash = await this.productRepo.findBySku(dto.sku);
      if (skuClash) throw new AppError(`Mã SKU "${dto.sku}" đã được dùng cho sản phẩm "${skuClash.name}"`, 409);
    }

    let product;
    try {
      product = await this.productRepo.create({
        ...dto,
        description: sanitizeProductHtml(dto.description),
        shortDescription: stripHtml(dto.shortDescription),
        slug,
      });
    } catch (error: any) {
      if (error?.code === "P2002") throw new AppError("Tên hoặc mã SKU đã tồn tại", 409);
      throw error;
    }

    await Promise.all([
      deleteCacheByPattern(`${this.CACHE_KEY}:list:*`),
      deleteCacheByPattern(`${this.CACHE_KEY}:grouped:*`),
      AIService.invalidateKnowledgeCache(),
    ]);

    await this.activityLog.record({
      type: "PRODUCT_CREATED",
      message: `Tạo sản phẩm "${product.name}" (${Number(product.price).toLocaleString("vi-VN")}đ)`,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "product",
      entityId: product.id,
    });

    return ProductResponseDto.from(product);
  }

  async bulkUpdate(dto: BulkProductDto, actor?: Actor): Promise<{ affected: number }> {
    if (dto.action === "add_category" || dto.action === "remove_category") {
      await this.assertCategoriesExist([String(dto.value)]);
    }
    const affected = await this.productRepo.bulkUpdate(dto.ids, dto.action, dto.value);
    await Promise.all([
      deleteCacheByPattern(`${this.CACHE_KEY}:*`),
      AIService.invalidateKnowledgeCache(),
    ]);
    const label: Record<BulkProductDto["action"], string> = {
      set_status: `đổi trạng thái → ${String(dto.value)}`,
      set_available: dto.value ? "đánh dấu còn hàng" : "đánh dấu hết hàng",
      add_category: "thêm vào danh mục",
      remove_category: "gỡ khỏi danh mục",
      soft_delete: "chuyển vào thùng rác",
    };
    await this.activityLog.record({
      type: "PRODUCT_BULK_UPDATED",
      message: `${label[dto.action]} ${affected} sản phẩm`,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "product",
      data: { ids: dto.ids, action: dto.action, value: dto.value },
    });
    return { affected };
  }

  async duplicate(id: string, actor?: Actor): Promise<ProductResponseDto> {
    const source = await this.productRepo.findById(id);
    if (!source) throw new AppError("Sản phẩm không tồn tại", 404);
    const name = `${source.name} (bản sao)`;
    const slug = await this.uniqueSlug(name);
    const copy = await this.productRepo.create({
      name,
      slug,
      shortDescription: source.shortDescription,
      description: source.description,
      price: source.price,
      comparePrice: source.comparePrice,
      status: "draft",
      isAvailable: source.isAvailable,
      stockQuantity: source.stockQuantity,
      metaTitle: source.metaTitle,
      metaDescription: source.metaDescription,
      categoryIds: ((source as any).categories ?? []).map((c: any) => c.categoryId),
    });
    await deleteCacheByPattern(`${this.CACHE_KEY}:list:*`);
    await this.activityLog.record({
      type: "PRODUCT_CREATED",
      message: `Nhân bản sản phẩm "${source.name}" → "${name}"`,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "product",
      entityId: copy.id,
    });
    return ProductResponseDto.from(copy);
  }

  // Lấy danh sách sản phẩm (hỗ trợ phân trang, tìm kiếm, lọc)
  async findAll(query: ProductQuery, isAdmin = false): Promise<any> {
    // Khách chỉ được xem sản phẩm đang bán, không nhận statusCounts
    const effectiveQuery: ProductQuery = isAdmin
      ? query
      : { ...query, status: "active" };

    // Tạo cache key từ query parameters (tách khoá admin/khách để không lẫn dữ liệu)
    const cacheKey = `${this.CACHE_KEY}:list:${isAdmin ? "admin" : "public"}:${JSON.stringify(effectiveQuery)}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return this.withSale(cached);

    // Lấy từ DB nếu không có cache
    const result = await this.productRepo.findAll(effectiveQuery, isAdmin);
    const response = {
      ...result,
      data: ProductResponseDto.fromList(result.data),
    };

    // Xác định TTL dựa trên tính chất của query
    let ttl = this.CACHE_TTL_LIST;
    if (query.search || (query.category && query.category.length > 0)) {
      ttl = this.CACHE_TTL_SEARCH; // Tìm kiếm/lọc: cache ngắn hơn
    }

    // Lưu cache (KHÔNG kèm giá sale — ghép sau để hết chiến dịch là hết giá ngay)
    await setCache(cacheKey, response, ttl);

    return this.withSale(response);
  }

  // Ghép giá sale hiệu lực vào kết quả danh sách
  private async withSale(response: { data: ProductResponseDto[] } & Record<string, unknown>) {
    return { ...response, data: await this.salePricing.decorate(response.data) };
  }

  // Lấy chi tiết sản phẩm theo ID
  async findById(id: string): Promise<ProductResponseDto> {
    // Kiểm tra cache trước
    const cacheKey = `${this.CACHE_KEY}:id:${id}`;
    const cached = await getCache<ProductResponseDto | typeof CACHE_NULL>(cacheKey);
    if (cached) {
      if (isCacheNull(cached)) throw new AppError("Không tìm thấy sản phẩm", 404);
      return this.salePricing.decorateOne(cached as ProductResponseDto);
    }

    // Lấy từ DB nếu không có trong cache
    const product = await this.productRepo.findById(id);
    if (!product) {
      await setCache(cacheKey, CACHE_NULL, this.CACHE_TTL_NOT_FOUND);
      throw new AppError("Không tìm thấy sản phẩm", 404);
    }

    const response = ProductResponseDto.from(product);

    // Lưu cache (15 phút - chi tiết sản phẩm ít thay đổi)
    await setCache(cacheKey, response, this.CACHE_TTL_DETAIL);

    return this.salePricing.decorateOne(response);
  }

  // Lấy sản phẩm theo slug (dành cho khách hàng)
  async findBySlug(slug: string, isAdmin = false): Promise<ProductResponseDto> {
    // Kiểm tra cache
    const cacheKey = `${this.CACHE_KEY}:slug:${isAdmin ? "admin" : "public"}:${slug}`;
    const cached = await getCache<ProductResponseDto | typeof CACHE_NULL>(cacheKey);
    if (cached) {
      if (isCacheNull(cached)) throw new AppError("Không tìm thấy sản phẩm", 404);
      return this.salePricing.decorateOne(cached as ProductResponseDto);
    }

    // Truy vấn từ DB (khách: chỉ sản phẩm active)
    const product = await this.productRepo.findBySlug(slug, isAdmin);
    if (!product) {
      await setCache(cacheKey, CACHE_NULL, this.CACHE_TTL_NOT_FOUND);
      throw new AppError("Không tìm thấy sản phẩm", 404);
    }

    const response = ProductResponseDto.from(product);

    // Cập nhật cache (15 phút - chi tiết sản phẩm ít thay đổi)
    await setCache(cacheKey, response, this.CACHE_TTL_DETAIL);

    return this.salePricing.decorateOne(response);
  }

  // Cập nhật sản phẩm
  async update(id: string, dto: UpdateProductDto, actor?: Actor): Promise<ProductResponseDto> {
    const exists = await this.productRepo.findById(id);
    if (!exists) {
      throw new AppError("Sản phẩm không tồn tại", 404);
    }
    await this.assertCategoriesExist(dto.categoryIds);

    const updateData: any = { ...dto };
    if (dto.description !== undefined) {
      updateData.description = sanitizeProductHtml(dto.description);
    }
    if (dto.shortDescription !== undefined) {
      updateData.shortDescription = stripHtml(dto.shortDescription);
    }

    // Slug KHÔNG tự đổi theo tên (giữ link đã chia sẻ); chỉ đổi khi admin gửi slug mới
    if (dto.slug && dto.slug !== exists.slug) {
      updateData.slug = await this.uniqueSlug(dto.slug, id);
    } else {
      delete updateData.slug;
    }

    if (dto.sku && dto.sku !== exists.sku) {
      const skuClash = await this.productRepo.findBySku(dto.sku);
      if (skuClash && skuClash.id !== id) {
        throw new AppError(`Mã SKU "${dto.sku}" đã được dùng cho sản phẩm "${skuClash.name}"`, 409);
      }
    }

    let updated;
    try {
      updated = await this.productRepo.updateById(id, updateData);
    } catch (error: any) {
      if (error?.code === "P2002") throw new AppError("Tên hoặc mã SKU đã tồn tại", 409);
      throw error;
    }
    if (!updated) {
      throw new AppError("Cập nhật sản phẩm thất bại", 500);
    }

    // Giá đổi trong lúc có chiến dịch → tính lại giá sale theo % / số tiền giảm
    const priceChanged = dto.price !== undefined && Number(dto.price) !== Number(exists.price);
    if (priceChanged) {
      await this.campaignRepo.recomputeSalePricesForProduct(id, Number(dto.price)).catch(() => null);
    }

    await this.activityLog.record({
      type: priceChanged ? "PRODUCT_PRICE_CHANGED" : "PRODUCT_UPDATED",
      message: priceChanged
        ? `Đổi giá "${updated.name}": ${Number(exists.price).toLocaleString("vi-VN")}đ → ${Number(dto.price).toLocaleString("vi-VN")}đ`
        : `Sửa sản phẩm "${updated.name}"`,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "product",
      entityId: id,
      data: priceChanged ? { from: Number(exists.price), to: Number(dto.price) } : { fields: Object.keys(dto) },
    });

    // Xóa cache liên quan và cache của AI
    const cacheInvalidations = [
      deleteCache(`${this.CACHE_KEY}:id:${id}`), // Cache chi tiết ID
      deleteCache(`${this.CACHE_KEY}:slug:public:${exists.slug}`), // Cache chi tiết slug cũ
      deleteCache(`${this.CACHE_KEY}:slug:admin:${exists.slug}`),
      deleteCacheByPattern(`${this.CACHE_KEY}:list:*`), // Cache danh sách (giá/thông tin thay đổi)
      deleteCacheByPattern(`${this.CACHE_KEY}:grouped:*`), // Cache hiển thị nhóm danh mục trang chủ
      AIService.invalidateKnowledgeCache(),
    ];

    // Nếu slug thay đổi, xóa cache slug mới
    if (updateData.slug) {
      cacheInvalidations.push(
        deleteCache(`${this.CACHE_KEY}:slug:public:${updateData.slug}`),
        deleteCache(`${this.CACHE_KEY}:slug:admin:${updateData.slug}`),
      );
    }

    await Promise.all(cacheInvalidations);

    return ProductResponseDto.from(updated);
  }

  // Xóa mềm sản phẩm (giữ nguyên status để khôi phục đúng trạng thái cũ)
  async delete(id: string, actor?: Actor): Promise<void> {
    const exists = await this.productRepo.findById(id);
    if (!exists) {
      throw new AppError("Sản phẩm không tồn tại để xóa", 404);
    }

    await this.productRepo.softDelete(id);
    await this.invalidateProductCache(id, exists.slug);
    await this.activityLog.record({
      type: "PRODUCT_DELETED",
      message: `Chuyển sản phẩm "${exists.name}" vào thùng rác`,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "product",
      entityId: id,
    });
  }

  // Lấy danh sách sản phẩm trong thùng rác (đã xóa mềm)
  async findTrash(query: ProductQuery): Promise<any> {
    const result = await this.productRepo.findTrash(query);
    return {
      ...result,
      data: ProductResponseDto.fromList(result.data),
    };
  }

  // Xóa vĩnh viễn sản phẩm khỏi DB — chỉ áp dụng cho sản phẩm đang ở thùng rác
  async hardDelete(id: string): Promise<void> {
    const exists = await this.productRepo.findTrashedById(id);
    if (!exists) {
      throw new AppError("Sản phẩm không tồn tại trong thùng rác", 404);
    }

    // Sản phẩm đã từng được mua/đánh giá → chỉ được ẩn, không xoá vĩnh viễn
    const references = await this.productRepo.countReferences(id);
    if (references.orderItems > 0 || references.reviews > 0) {
      throw new AppError(
        "Sản phẩm đã có trong đơn hàng hoặc đánh giá, chỉ có thể ẩn chứ không xoá vĩnh viễn.",
        409,
      );
    }

    // Thu thập toàn bộ publicId ảnh (thumbnail + gallery) để dọn trên Cloudinary
    const publicIds = [
      ...(exists.thumbnailPublicId ? [exists.thumbnailPublicId] : []),
      ...((exists as any).images ?? [])
        .map((img: any) => img.publicId)
        .filter(Boolean),
    ];

    await this.productRepo.hardDelete(id);

    if (publicIds.length > 0) {
      // Không chặn thao tác xóa nếu dọn ảnh trên Cloudinary thất bại
      await this.imageService.deleteMultiple(publicIds).catch(() => {});
    }

    await this.invalidateProductCache(id, exists.slug);
  }

  // Khôi phục sản phẩm từ thùng rác
  async restore(id: string): Promise<ProductResponseDto> {
    const exists = await this.productRepo.findTrashedById(id);
    if (!exists) {
      throw new AppError("Sản phẩm không tồn tại trong thùng rác", 404);
    }

    const restored = await this.productRepo.restore(id);
    if (!restored) {
      throw new AppError("Khôi phục sản phẩm thất bại", 500);
    }

    await this.invalidateProductCache(id, exists.slug);

    return ProductResponseDto.from(restored);
  }

  // Lấy sản phẩm nhóm theo danh mục
  async findGroupedByCategory(limit: number): Promise<any> {
    const cacheKey = `${this.CACHE_KEY}:grouped:${limit}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return this.decorateGroups(cached);

    const result = await this.productRepo.findGroupedByCategory(limit);
    
    const response = result.map(group => ({
      category: group.category,
      products: ProductResponseDto.fromList(group.products)
    }));

    await setCache(cacheKey, response, this.CACHE_TTL_LIST);
    return this.decorateGroups(response);
  }

  private async decorateGroups(groups: { category: any; products: ProductResponseDto[] }[]) {
    const map = await this.salePricing.getActiveSaleMap();
    if (map.size === 0) return groups;
    return Promise.all(
      groups.map(async (g) => ({ ...g, products: await this.salePricing.decorate(g.products) })),
    );
  }
}
