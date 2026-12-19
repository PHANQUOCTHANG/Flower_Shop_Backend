import { PrismaClient, Product, Prisma } from "@prisma/client";
import { IPaginatedResult } from "@/utils/query";
import { ProductQuery } from "@/module/product/product.type";
import { getSearchPattern } from "@/utils/searchUtils";

export interface IProductRepository {
  create(data: any): Promise<Product>;
  findAll(query: ProductQuery, includeStatusCounts?: boolean): Promise<IPaginatedResult<Product>>;
  findById(id: string): Promise<Product | null>;
  // includeHidden = true: trả cả sản phẩm ẩn/nháp (admin, kiểm tra trùng slug)
  findBySlug(slug: string, includeHidden?: boolean): Promise<Product | null>;
  countReferences(id: string): Promise<{ orderItems: number; reviews: number }>;
  findBySku(sku: string): Promise<Product | null>;
  countCategories(ids: string[]): Promise<number>;
  bulkUpdate(ids: string[], action: string, value?: string | boolean): Promise<number>;
  updateById(id: string, data: any): Promise<Product | null>;
  softDelete(id: string): Promise<void>;
  findGroupedByCategory(
    limit: number,
  ): Promise<{ category: any; products: Product[] }[]>;
  // Thùng rác (sản phẩm đã xóa mềm)
  findTrash(query: ProductQuery): Promise<IPaginatedResult<Product>>;
  findTrashedById(id: string): Promise<Product | null>;
  hardDelete(id: string): Promise<void>;
  restore(id: string): Promise<Product | null>;
}

export class ProductRepository implements IProductRepository {
  constructor(private readonly prisma: PrismaClient) {}

  // Tạo SKU duy nhất tự động
  private async generateSKU(productName: string): Promise<string> {
    // Lấy 3 chữ cái đầu tiên làm tiền tố
    const prefix = productName
      .substring(0, 3)
      .toUpperCase()
      .replace(/[^A-Z]/g, "");

    // Sequence thay cho đếm số sản phẩm (đếm bị trùng khi đã xoá sản phẩm)
    const [{ nextval }] = await this.prisma.$queryRaw<{ nextval: bigint }[]>`SELECT nextval('product_sku_seq')`;
    const sequentialNum = String(Number(nextval)).padStart(6, "0");

    let sku = `${prefix || "PRD"}${sequentialNum}`;
    let isUnique = false;
    let attempts = 0;

    // Kiểm tra tính duy nhất, tránh trùng SKU
    while (!isUnique && attempts < 5) {
      const exists = await this.prisma.product.count({ where: { sku } });

      if (exists === 0) {
        isUnique = true;
      } else {
        // Thêm hậu tố ngẫu nhiên nếu SKU bị trùng
        const randomSuffix = Math.random()
          .toString(36)
          .substring(2, 5)
          .toUpperCase();
        sku = `${prefix || "PRD"}${sequentialNum}${randomSuffix}`;
        attempts++;
      }
    }

    return sku;
  }

  // Tạo sản phẩm mới với hình ảnh và danh mục
  async create(data: any): Promise<Product> {
    const { categoryIds, images, ...productData } = data;

    // Sinh SKU nếu không được cung cấp
    if (!productData.sku) {
      productData.sku = await this.generateSKU(productData.name);
    }

    return this.prisma.product.create({
      data: {
        ...productData,
        // Liên kết sản phẩm với danh mục
        categories: categoryIds
          ? {
              create: categoryIds.map((catId: string) => ({
                categoryId: catId,
              })),
            }
          : undefined,
        // Lưu và liên kết hình ảnh
        images: images ? { create: images } : undefined,
      },
      include: {
        images: true,
        categories: true,
      },
    });
  }

  // Áp dụng các bộ lọc dùng chung giữa danh sách sản phẩm và thùng rác
  private applyCommonFilters(
    where: Prisma.ProductWhereInput,
    query: ProductQuery,
  ): void {
    // Tìm kiếm theo tên và SKU (không phân biệt hoa thường và dấu)
    if (query.search) {
      const normalizedSearch = getSearchPattern(query.search);
      where.OR = [
        { name: { contains: normalizedSearch, mode: "insensitive" } },
        { sku: { contains: query.search, mode: "insensitive" } },
      ];
    }

    // Lọc theo danh mục (so khớp chính xác slug — "hoa" không được khớp mọi slug chứa "hoa")
    if (query.category) {
      (where as any).categories = {
        some: {
          category: {
            slug: { equals: query.category, mode: "insensitive" },
            deletedAt: null,
          },
        },
      };
    }

    // Lọc theo khoảng giá
    if (query.priceMin !== undefined) {
      (where as any).price = { ...(where as any).price, gte: query.priceMin };
    }
    if (query.priceMax !== undefined) {
      (where as any).price = { ...(where as any).price, lte: query.priceMax };
    }
  }

  // Xác định thứ tự sắp xếp từ tham số sort
  private resolveOrderBy(sort?: string): any {
    switch (sort) {
      case "oldest":
        return { createdAt: "asc" };
      case "price-asc":
        return { price: "asc" };
      case "price-desc":
        return { price: "desc" };
      case "best-selling":
        return [{ soldCount: "desc" }, { createdAt: "desc" }];
      case "rating":
        return [{ ratingAvg: "desc" }, { ratingCount: "desc" }, { createdAt: "desc" }];
      default:
        return { createdAt: "desc" };
    }
  }

  // Lấy danh sách sản phẩm với phân trang và lọc
  async findAll(
    query: ProductQuery,
    includeStatusCounts = false,
  ): Promise<IPaginatedResult<Product>> {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 10, 100);

    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
    };

    // Lọc theo trạng thái (service đã ép "active" cho khách)
    if (query.status === "all") {
      // Bỏ qua lọc để admin xem tất cả
    } else if (query.status) {
      where.status = query.status;
    } else {
      where.status = "active";
    }

    this.applyCommonFilters(where, query);

    // Truy vấn song song để tối ưu hiệu năng
    const [data, total, statusCounts] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: this.resolveOrderBy(query.sort),
        include: {
          images: { where: { isPrimary: true }, take: 1 },
          categories: { include: { category: true } },
        },
      }),
      this.prisma.product.count({ where }),
      includeStatusCounts ? this.getStatusCounts() : Promise.resolve(undefined),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      ...(statusCounts ? { statusCounts } : {}),
    };
  }

  // Số dòng đơn / đánh giá đang tham chiếu sản phẩm — dùng để chặn xoá cứng
  async findBySku(sku: string): Promise<Product | null> {
    return this.prisma.product.findFirst({ where: { sku } });
  }

  async countCategories(ids: string[]): Promise<number> {
    return this.prisma.category.count({ where: { id: { in: ids }, deletedAt: null } });
  }

  // Thao tác hàng loạt — trả về số sản phẩm bị ảnh hưởng
  async bulkUpdate(ids: string[], action: string, value?: string | boolean): Promise<number> {
    const where: Prisma.ProductWhereInput = { id: { in: ids }, deletedAt: null };
    switch (action) {
      case "set_status": {
        const r = await this.prisma.product.updateMany({ where, data: { status: String(value) } });
        return r.count;
      }
      case "set_available": {
        const r = await this.prisma.product.updateMany({ where, data: { isAvailable: !!value } });
        return r.count;
      }
      case "soft_delete": {
        const r = await this.prisma.product.updateMany({ where, data: { deletedAt: new Date() } });
        return r.count;
      }
      case "add_category": {
        const existing = await this.prisma.product.findMany({ where, select: { id: true } });
        const r = await this.prisma.productCategory.createMany({
          data: existing.map((p) => ({ productId: p.id, categoryId: String(value) })),
          skipDuplicates: true,
        });
        return r.count;
      }
      case "remove_category": {
        const r = await this.prisma.productCategory.deleteMany({
          where: { productId: { in: ids }, categoryId: String(value) },
        });
        return r.count;
      }
      default:
        return 0;
    }
  }

  async countReferences(id: string): Promise<{ orderItems: number; reviews: number }> {
    const [orderItems, reviews] = await Promise.all([
      this.prisma.orderItem.count({ where: { productId: id } }),
      this.prisma.review.count({ where: { productId: id } }),
    ]);
    return { orderItems, reviews };
  }

  // Lấy danh sách sản phẩm trong thùng rác (đã xóa mềm) với phân trang và lọc
  async findTrash(query: ProductQuery): Promise<IPaginatedResult<Product>> {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 10, 100);

    const where: Prisma.ProductWhereInput = {
      deletedAt: { not: null },
    };

    this.applyCommonFilters(where, query);

    const [data, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: this.resolveOrderBy(query.sort),
        include: {
          images: { where: { isPrimary: true }, take: 1 },
          categories: { include: { category: true } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  // Tìm sản phẩm đã xóa mềm theo ID (dành cho thao tác khôi phục/xóa vĩnh viễn)
  async findTrashedById(id: string): Promise<Product | null> {
    return this.prisma.product.findFirst({
      where: { id, deletedAt: { not: null } },
      include: {
        images: true,
        categories: { include: { category: true } },
      },
    }) as Promise<Product | null>;
  }

  // Đếm số sản phẩm theo trạng thái
  private async getStatusCounts(): Promise<Record<string, number>> {
    const results = await this.prisma.product.groupBy({
      by: ["status"],
      where: { deletedAt: null },
      _count: true,
    });

    const statusCounts: Record<string, number> = {};
    results.forEach((result) => {
      statusCounts[result.status] = result._count;
    });

    return statusCounts;
  }

  // Tìm sản phẩm theo ID (dành cho admin)
  async findById(id: string): Promise<Product | null> {
    return this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: {
        images: { orderBy: { sortOrder: "asc" } },
        categories: { include: { category: true } },
      },
    }) as Promise<Product | null>;
  }

  // Tìm sản phẩm theo slug (khách hàng: chỉ sản phẩm đang bán)
  async findBySlug(slug: string, includeHidden = false): Promise<Product | null> {
    return this.prisma.product.findFirst({
      where: { slug, deletedAt: null, ...(includeHidden ? {} : { status: "active" }) },
      include: {
        images: { orderBy: { sortOrder: "asc" } },
        categories: { include: { category: true } },
      },
    }) as Promise<Product | null>;
  }

  // Cập nhật sản phẩm
  async updateById(id: string, data: any): Promise<Product | null> {
    const { categoryIds, images, ...productData } = data;

    try {
      return await this.prisma.product.update({
        where: { id },
        data: {
          ...productData,
          // Đồng bộ danh mục
          categories: categoryIds
            ? {
                deleteMany: {},
                create: categoryIds.map((catId: string) => ({
                  categoryId: catId,
                })),
              }
            : undefined,
          // Đồng bộ hình ảnh
          images: images
            ? {
                deleteMany: {},
                create: images,
              }
            : undefined,
        },
        include: {
          images: true,
          categories: true,
        },
      });
    } catch (error: any) {
      // Bắt lỗi "Record to update not found" của Prisma
      if (error.code === "P2025") return null;
      throw error;
    }
  }

  // Xóa mềm sản phẩm
  // Xoá mềm — giữ nguyên status để khôi phục trả về đúng trạng thái trước đó
  async softDelete(id: string): Promise<void> {
    await this.prisma.product.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  // Xóa vĩnh viễn sản phẩm khỏi DB (chỉ dùng từ thùng rác)
  async hardDelete(id: string): Promise<void> {
    try {
      await this.prisma.product.delete({ where: { id } });
    } catch (error: any) {
      // Sản phẩm đã bị xóa trước đó, coi như thành công
      if (error.code === "P2025") return;
      throw error;
    }
  }

  // Khôi phục sản phẩm từ thùng rác
  async restore(id: string): Promise<Product | null> {
    try {
      return await this.prisma.product.update({
        where: { id },
        data: { deletedAt: null },
      });
    } catch (error: any) {
      if (error.code === "P2025") return null;
      throw error;
    }
  }

  // Lấy danh sách sản phẩm gom theo danh mục
  async findGroupedByCategory(
    limit: number = 20,
  ): Promise<{ category: any; products: Product[] }[]> {
    // 1. Lấy tất cả danh mục đang hoạt động (có thể chỉ lấy những danh mục có sản phẩm tùy rules, bài này lấy hết)
    const categories = await this.prisma.category.findMany({
      orderBy: { createdAt: "desc" },
    });

    // 2. Fetch parallel top X products cho mỗi category
    const results = await Promise.all(
      categories.map(async (category) => {
        const products = await this.prisma.product.findMany({
          where: {
            deletedAt: null,
            status: "active",
            categories: {
              some: { categoryId: category.id },
            },
          },
          orderBy: { createdAt: "desc" },
          take: limit,
          include: {
            images: { where: { isPrimary: true }, take: 1 },
            categories: { include: { category: true } },
          },
        });

        return {
          category,
          products,
        };
      }),
    );

    // Xóa các mảng trống để giao diện mượt
    return results.filter((group) => group.products.length > 0);
  }
}
