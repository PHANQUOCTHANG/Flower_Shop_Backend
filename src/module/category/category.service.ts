import slugify from "slugify";
import AppError from "@/utils/appError";
import { ICategoryRepository } from "./category.repository";
import { CategoryResponseDto } from "./category.response";
import { CreateCategoryDto, UpdateCategoryDto, ReorderCategoriesDto } from "./category.request";
import { getCache, setCache, deleteCache, deleteCacheByPattern } from "@/utils/cache";
import { AIService } from "@/module/chat/ai.service";
import { IActivityLogService } from "@/module/activity-log/activity-log.service";
import { Actor } from "@/utils/actor";

export interface DeleteCategoryOptions {
  // Chuyển sản phẩm sang danh mục này trước khi xoá
  moveTo?: string;
  // Hoặc gỡ liên kết sản phẩm (sản phẩm không còn thuộc danh mục nào)
  detach?: boolean;
}

export interface ICategoryService {
  create(dto: CreateCategoryDto, actor?: Actor): Promise<CategoryResponseDto>;
  // isAdmin: thấy cả danh mục ẩn; khách chỉ thấy active theo sortOrder
  findAll(query?: any, isAdmin?: boolean): Promise<any>;
  findTree(isAdmin?: boolean): Promise<CategoryResponseDto[]>;
  findById(id: string): Promise<CategoryResponseDto>;
  findBySlug(slug: string): Promise<CategoryResponseDto>;
  update(id: string, dto: UpdateCategoryDto, actor?: Actor): Promise<CategoryResponseDto>;
  delete(id: string, options?: DeleteCategoryOptions, actor?: Actor): Promise<void>;
  reorder(items: ReorderCategoriesDto["items"], actor?: Actor): Promise<void>;
}

export class CategoryService implements ICategoryService {
  private readonly CACHE_KEY = "categories";
  private readonly CACHE_TTL_LIST = 900;
  private readonly CACHE_TTL_DETAIL = 1800;

  constructor(
    private readonly categoryRepo: ICategoryRepository,
    private readonly activityLog: IActivityLogService,
  ) {}

  private async uniqueSlug(name: string, excludeId?: string): Promise<string> {
    const root = slugify(name, { lower: true, strict: true }) || "danh-muc";
    let candidate = root;
    for (let i = 2; i < 1000; i++) {
      const existed = await this.categoryRepo.findBySlug(candidate);
      if (!existed || existed.id === excludeId) return candidate;
      candidate = `${root}-${i}`;
    }
    return `${root}-${Date.now()}`;
  }

  // Danh mục đổi → danh sách sản phẩm (lọc theo danh mục, nhóm trang chủ) cũng đổi
  private async invalidateAll(id?: string, slug?: string) {
    await Promise.all([
      deleteCacheByPattern(`${this.CACHE_KEY}:*`),
      deleteCacheByPattern("products:list:*"),
      deleteCacheByPattern("products:grouped:*"),
      AIService.invalidateKnowledgeCache(),
      ...(id ? [deleteCache(`${this.CACHE_KEY}:id:${id}`)] : []),
      ...(slug ? [deleteCache(`${this.CACHE_KEY}:slug:${slug}`)] : []),
    ]);
  }

  private async audit(message: string, entityId: string | null, actor?: Actor, data?: object) {
    await this.activityLog.record({
      type: "CATEGORY_CHANGED",
      message,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "category",
      entityId,
      data,
    });
  }

  async create(dto: CreateCategoryDto, actor?: Actor): Promise<CategoryResponseDto> {
    if (dto.parentId) {
      const parent = await this.categoryRepo.findById(dto.parentId);
      if (!parent) throw new AppError("Danh mục cha không tồn tại", 400);
    }
    const slug = await this.uniqueSlug(dto.name);
    const { parentId, ...rest } = dto;
    const category = await this.categoryRepo.create({
      ...rest,
      slug,
      parent: parentId ? { connect: { id: parentId } } : undefined,
    } as any);

    await this.invalidateAll();
    await this.audit(`Tạo danh mục "${category.name}"`, category.id, actor);
    return CategoryResponseDto.from(category);
  }

  async findAll(query: any, isAdmin = false): Promise<any> {
    const cacheKey = `${this.CACHE_KEY}:all:${isAdmin ? "admin" : "public"}:${JSON.stringify(query)}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return cached;

    const result = await this.categoryRepo.findAll(query, !isAdmin);
    const response = { ...result, data: CategoryResponseDto.fromList(result.data) };
    await setCache(cacheKey, response, this.CACHE_TTL_LIST);
    return response;
  }

  async findTree(isAdmin = false): Promise<CategoryResponseDto[]> {
    const cacheKey = `${this.CACHE_KEY}:tree:${isAdmin ? "admin" : "public"}`;
    const cached = await getCache<CategoryResponseDto[]>(cacheKey);
    if (cached) return cached;
    const flat = await this.categoryRepo.findAllFlat(!isAdmin);
    const tree = CategoryResponseDto.toTree(flat);
    await setCache(cacheKey, tree, this.CACHE_TTL_LIST);
    return tree;
  }

  async findById(id: string): Promise<CategoryResponseDto> {
    const category = await this.categoryRepo.findById(id);
    if (!category) throw new AppError("Không tìm thấy danh mục", 404);
    return CategoryResponseDto.from(category);
  }

  async findBySlug(slug: string): Promise<CategoryResponseDto> {
    const cacheKey = `${this.CACHE_KEY}:slug:${slug}`;
    const cached = await getCache<CategoryResponseDto>(cacheKey);
    if (cached) return cached;
    const category = await this.categoryRepo.findBySlug(slug, true);
    if (!category) throw new AppError("Không tìm thấy danh mục", 404);
    const dto = CategoryResponseDto.from(category);
    await setCache(cacheKey, dto, this.CACHE_TTL_DETAIL);
    return dto;
  }

  async update(id: string, dto: UpdateCategoryDto, actor?: Actor): Promise<CategoryResponseDto> {
    const exists = await this.categoryRepo.findById(id);
    if (!exists) throw new AppError("Danh mục không tồn tại", 404);

    const { thumbnailEmpty: _thumbnailEmpty, parentId, ...fields } = dto as any;
    const updateData: any = { ...fields };

    // Đổi tên → slug mới có hậu tố khi trùng (danh mục ít được chia sẻ link nên vẫn đổi theo tên)
    if (dto.name && dto.name !== exists.name) {
      updateData.slug = await this.uniqueSlug(dto.name, id);
    }

    if (parentId !== undefined) {
      if (parentId === null) {
        updateData.parent = { disconnect: true };
      } else {
        if (parentId === id) throw new AppError("Không thể chọn chính nó làm danh mục trực thuộc", 400);
        // Chặn vòng lặp: đi ngược chuỗi cha của parentId mới, gặp chính nó thì từ chối
        let cursor: string | null = parentId;
        const visited = new Set<string>();
        while (cursor && !visited.has(cursor)) {
          visited.add(cursor);
          if (cursor === id) throw new AppError("Không thể chọn danh mục con làm danh mục cha", 400);
          const parent = await this.categoryRepo.findById(cursor);
          if (!parent) throw new AppError("Danh mục cha không tồn tại", 400);
          cursor = parent.parentId ?? null;
        }
        updateData.parent = { connect: { id: parentId } };
      }
    }

    const updated = await this.categoryRepo.updateById(id, updateData);
    if (!updated) throw new AppError("Cập nhật thất bại", 500);

    await this.invalidateAll(id, exists.slug);
    await this.audit(`Sửa danh mục "${updated.name}"`, id, actor, { fields: Object.keys(dto) });
    return CategoryResponseDto.from(updated);
  }

  async delete(id: string, options: DeleteCategoryOptions = {}, actor?: Actor): Promise<void> {
    const exists = await this.categoryRepo.findById(id);
    if (!exists) throw new AppError("Danh mục không tồn tại", 404);

    const children = await this.categoryRepo.countChildren(id);
    if (children > 0) {
      throw new AppError(`Danh mục còn ${children} danh mục con. Hãy chuyển hoặc xoá danh mục con trước.`, 409);
    }

    const products = await this.categoryRepo.countProducts(id);
    if (products > 0) {
      if (options.moveTo) {
        if (options.moveTo === id) throw new AppError("Danh mục đích không hợp lệ", 400);
        const target = await this.categoryRepo.findById(options.moveTo);
        if (!target) throw new AppError("Danh mục đích không tồn tại", 400);
        await this.categoryRepo.moveProducts(id, options.moveTo);
      } else if (options.detach) {
        await this.categoryRepo.detachProducts(id);
      } else {
        const err = new AppError(
          `Danh mục đang có ${products} sản phẩm. Chọn danh mục để chuyển sang (moveTo) hoặc xác nhận gỡ liên kết (detach=true).`,
          409,
        );
        (err as any).details = { productCount: products };
        throw err;
      }
    }

    await this.categoryRepo.softDelete(id);
    await this.invalidateAll(id, exists.slug);
    await this.audit(
      `Xoá danh mục "${exists.name}"${products > 0 ? ` (${products} sản phẩm ${options.moveTo ? "đã chuyển" : "đã gỡ liên kết"})` : ""}`,
      id,
      actor,
      { productCount: products, moveTo: options.moveTo ?? null },
    );
  }

  async reorder(items: ReorderCategoriesDto["items"], actor?: Actor): Promise<void> {
    // Không cho đặt cha là chính nó
    for (const it of items) if (it.parentId === it.id) throw new AppError("Danh mục không thể là cha của chính nó", 400);
    await this.categoryRepo.reorder(items);
    await this.invalidateAll();
    await this.audit(`Sắp xếp lại ${items.length} danh mục`, null, actor);
  }
}
