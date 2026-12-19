import { Category } from "@prisma/client";

export class CategoryResponseDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  parentId: string | null;
  thumbnailUrl: string | null;
  sortOrder: number;
  status: string;
  metaTitle: string | null;
  metaDescription: string | null;
  // Số sản phẩm (khi truy vấn kèm _count)
  productCount?: number;
  children?: CategoryResponseDto[];
  createdAt: string;
  updatedAt: string;

  constructor(category: Category & { productCount?: number }) {
    this.id = category.id;
    this.name = category.name;
    this.slug = category.slug;
    this.description = category.description ?? null;
    this.parentId = category.parentId ?? null;
    this.thumbnailUrl = category.thumbnailUrl;
    this.sortOrder = category.sortOrder;
    this.status = category.status;
    this.metaTitle = category.metaTitle ?? null;
    this.metaDescription = category.metaDescription ?? null;
    if (category.productCount !== undefined) this.productCount = category.productCount;
    this.createdAt = category.createdAt.toISOString();
    this.updatedAt = category.updatedAt.toISOString();
  }

  static from(c: Category & { productCount?: number }): CategoryResponseDto {
    return new CategoryResponseDto(c);
  }

  static fromList(cs: (Category & { productCount?: number })[]): CategoryResponseDto[] {
    return cs.map((c) => new CategoryResponseDto(c));
  }

  // Dựng cây từ danh sách phẳng (đã sắp theo sortOrder)
  static toTree(cs: (Category & { productCount?: number })[]): CategoryResponseDto[] {
    const nodes = new Map<string, CategoryResponseDto>();
    for (const c of cs) nodes.set(c.id, new CategoryResponseDto(c));
    const roots: CategoryResponseDto[] = [];
    for (const node of nodes.values()) {
      const parent = node.parentId ? nodes.get(node.parentId) : undefined;
      if (parent) (parent.children ||= []).push(node);
      else roots.push(node);
    }
    return roots;
  }
}
