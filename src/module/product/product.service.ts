import slugify from "slugify";
import AppError from "@/utils/appError";
import { IProductRepository } from "./product.repository";
import { ProductResponseDto } from "./product.response";
import { CreateProductDto, UpdateProductDto } from "./product.request";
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
  create(dto: CreateProductDto): Promise<ProductResponseDto>;
  // isAdmin = true mới được lọc theo status nháp/ẩn; khách luôn chỉ thấy active
  findAll(query: ProductQuery, isAdmin?: boolean): Promise<any>;
  findById(id: string): Promise<ProductResponseDto>;
  // Trang công khai: chỉ trả sản phẩm đang bán
  findBySlug(slug: string, isAdmin?: boolean): Promise<ProductResponseDto>;
  update(id: string, dto: UpdateProductDto): Promise<ProductResponseDto>;
  delete(id: string): Promise<void>;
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
  ) {}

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
  async create(dto: CreateProductDto): Promise<ProductResponseDto> {
    // Tự động tạo slug chuẩn SEO từ tên sản phẩm
    const slug = slugify(dto.name, { lower: true, strict: true });

    // Kiểm tra slug có trùng lặp không (kể cả sản phẩm ẩn/nháp — slug là unique ở DB)
    const existed = await this.productRepo.findBySlug(slug, true);
    if (existed) {
      throw new AppError("Sản phẩm với tên này đã tồn tại", 409);
    }

    // Ghi dữ liệu vào DB (mô tả HTML được lọc chống XSS)
    const product = await this.productRepo.create({
      ...dto,
      description: sanitizeProductHtml(dto.description),
      shortDescription: stripHtml(dto.shortDescription),
      slug,
    });

    // Xóa cache danh sách, trang chủ và AI knowledge cache
    await Promise.all([
      deleteCacheByPattern(`${this.CACHE_KEY}:list:*`),
      deleteCacheByPattern(`${this.CACHE_KEY}:grouped:*`),
      AIService.invalidateKnowledgeCache(),
    ]);

    return ProductResponseDto.from(product);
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
  async update(id: string, dto: UpdateProductDto): Promise<ProductResponseDto> {
    // Kiểm tra sản phẩm có tồn tại
    const exists = await this.productRepo.findById(id);
    if (!exists) {
      throw new AppError("Sản phẩm không tồn tại", 404);
    }

    const updateData: any = { ...dto };
    if (dto.description !== undefined) {
      updateData.description = sanitizeProductHtml(dto.description);
    }
    if (dto.shortDescription !== undefined) {
      updateData.shortDescription = stripHtml(dto.shortDescription);
    }

    // Cập nhật slug nếu tên sản phẩm thay đổi
    if (dto.name && dto.name !== exists.name) {
      const newSlug = slugify(dto.name, { lower: true, strict: true });
      const clash = await this.productRepo.findBySlug(newSlug, true);
      if (clash && clash.id !== id) {
        throw new AppError("Sản phẩm với tên này đã tồn tại", 409);
      }
      updateData.slug = newSlug;
    }

    // Thực hiện cập nhật
    const updated = await this.productRepo.updateById(id, updateData);
    if (!updated) {
      throw new AppError("Cập nhật sản phẩm thất bại", 500);
    }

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

  // Xóa mềm sản phẩm
  async delete(id: string): Promise<void> {
    // Kiểm tra sản phẩm có tồn tại
    const exists = await this.productRepo.findById(id);
    if (!exists) {
      throw new AppError("Sản phẩm không tồn tại để xóa", 404);
    }

    // Đánh dấu xóa mềm
    await this.productRepo.softDelete(id);

    await this.invalidateProductCache(id, exists.slug);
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
