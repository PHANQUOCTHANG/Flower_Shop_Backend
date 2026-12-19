import { PrismaClient, Category, Prisma } from "@prisma/client";
import { BaseQuery, IPaginatedResult } from "@/utils/query";
import { getSearchPattern } from "@/utils/searchUtils";

export type CategoryWithCount = Category & { productCount: number };

export interface ICategoryRepository {
  create(data: Prisma.CategoryCreateInput): Promise<Category>;
  // onlyActive: khách chỉ thấy danh mục đang hiển thị, sắp theo sortOrder
  findAll(query: BaseQuery, onlyActive?: boolean): Promise<IPaginatedResult<CategoryWithCount>>;
  findAllFlat(onlyActive: boolean): Promise<CategoryWithCount[]>;
  findById(id: string): Promise<Category | null>;
  findBySlug(slug: string, onlyActive?: boolean): Promise<Category | null>;
  updateById(id: string, data: Prisma.CategoryUpdateInput): Promise<Category | null>;
  softDelete(id: string): Promise<void>;
  countChildren(id: string): Promise<number>;
  countProducts(id: string): Promise<number>;
  // Chuyển sản phẩm sang danh mục khác (bỏ qua sản phẩm đã có ở đích)
  moveProducts(fromId: string, toId: string): Promise<number>;
  detachProducts(id: string): Promise<number>;
  reorder(items: { id: string; sortOrder: number; parentId?: string | null }[]): Promise<void>;
}

export class CategoryRepository implements ICategoryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(data: Prisma.CategoryCreateInput): Promise<Category> {
    return this.prisma.category.create({ data });
  }

  private withCount(rows: (Category & { _count: { products: number } })[]): CategoryWithCount[] {
    return rows.map(({ _count, ...c }) => ({ ...c, productCount: _count.products }));
  }

  async findAll(query: BaseQuery, onlyActive = false): Promise<IPaginatedResult<CategoryWithCount>> {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 100, 100);

    const where: Prisma.CategoryWhereInput = {
      deletedAt: null,
      ...(onlyActive && { status: "active" }),
      ...(query.search && {
        name: { contains: getSearchPattern(query.search), mode: "insensitive" },
      }),
    };

    let orderBy: Prisma.CategoryOrderByWithRelationInput[] = [{ sortOrder: "asc" }, { createdAt: "asc" }];
    switch (query.sort) {
      case "newest":
        orderBy = onlyActive ? orderBy : [{ createdAt: "desc" }];
        break;
      case "oldest":
        orderBy = [{ createdAt: "asc" }];
        break;
      case "name-asc":
        orderBy = [{ name: "asc" }];
        break;
      case "name-desc":
        orderBy = [{ name: "desc" }];
        break;
    }

    const [rows, total] = await Promise.all([
      this.prisma.category.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: { _count: { select: { products: { where: { product: { deletedAt: null } } } } } },
      }),
      this.prisma.category.count({ where }),
    ]);

    return { data: this.withCount(rows), total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async findAllFlat(onlyActive: boolean): Promise<CategoryWithCount[]> {
    const rows = await this.prisma.category.findMany({
      where: { deletedAt: null, ...(onlyActive && { status: "active" }) },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: { _count: { select: { products: { where: { product: { deletedAt: null, status: "active" } } } } } },
    });
    return this.withCount(rows);
  }

  async findById(id: string): Promise<Category | null> {
    return this.prisma.category.findFirst({ where: { id, deletedAt: null } });
  }

  async findBySlug(slug: string, onlyActive = false): Promise<Category | null> {
    return this.prisma.category.findFirst({ where: { slug, deletedAt: null, ...(onlyActive && { status: "active" }) } });
  }

  async updateById(id: string, data: Prisma.CategoryUpdateInput): Promise<Category | null> {
    try {
      return await this.prisma.category.update({ where: { id }, data });
    } catch (error: any) {
      if (error.code === "P2025") return null;
      throw error;
    }
  }

  async softDelete(id: string): Promise<void> {
    await this.prisma.category.update({
      where: { id },
      data: { deletedAt: new Date(), status: "hidden" },
    });
  }

  async countChildren(id: string): Promise<number> {
    return this.prisma.category.count({ where: { parentId: id, deletedAt: null } });
  }

  async countProducts(id: string): Promise<number> {
    return this.prisma.productCategory.count({ where: { categoryId: id, product: { deletedAt: null } } });
  }

  async moveProducts(fromId: string, toId: string): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const links = await tx.productCategory.findMany({ where: { categoryId: fromId }, select: { productId: true } });
      if (links.length === 0) return 0;
      await tx.productCategory.createMany({
        data: links.map((l) => ({ productId: l.productId, categoryId: toId })),
        skipDuplicates: true,
      });
      await tx.productCategory.deleteMany({ where: { categoryId: fromId } });
      return links.length;
    });
  }

  async detachProducts(id: string): Promise<number> {
    const r = await this.prisma.productCategory.deleteMany({ where: { categoryId: id } });
    return r.count;
  }

  async reorder(items: { id: string; sortOrder: number; parentId?: string | null }[]): Promise<void> {
    await this.prisma.$transaction(
      items.map((it) =>
        this.prisma.category.update({
          where: { id: it.id },
          data: {
            sortOrder: it.sortOrder,
            ...(it.parentId !== undefined && { parentId: it.parentId }),
          },
        }),
      ),
    );
  }
}
