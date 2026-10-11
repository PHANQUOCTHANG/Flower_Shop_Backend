import {
  Product,
  ProductImage,
  ProductCategory,
  Category,
} from "@prisma/client";

export class ProductResponseDto {
  id: string;
  name: string;
  slug: string;
  shortDescription: string | null;
  description: string | null;
  price: number;
  comparePrice: number | null;
  sku: string | null;
  thumbnailUrl: string | null;
  thumbnailPublicId: string | null;
  thumbnailWidth: number | null;
  thumbnailHeight: number | null;
  status: string;
  metaTitle: string | null;
  metaDescription: string | null;
  // GĐ3: còn hàng / tồn kho / thống kê
  isAvailable: boolean;
  stockQuantity: number | null;
  ratingAvg: number;
  ratingCount: number;
  soldCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  images: any[];
  categories: any[];
  // Giá sale hiệu lực (ghép lúc trả về bởi SalePricingService — không lưu trong cache sản phẩm)
  salePrice: number | null = null;
  campaignEndsAt: string | null = null;
  saleRemaining: number | null = null;

  constructor(
    product: Product & {
      images?: ProductImage[];
      categories?: (ProductCategory & { category?: Category })[];
    },
  ) {
    this.id = product.id;
    this.name = product.name;
    this.slug = product.slug;
    this.shortDescription = product.shortDescription || null;
    this.description = product.description || null;

    // Ép kiểu Decimal từ DB sang Number
    this.price = Number(product.price);
    this.comparePrice = product.comparePrice
      ? Number(product.comparePrice)
      : null;

    this.sku = product.sku;
    this.thumbnailUrl = product.thumbnailUrl;
    this.thumbnailPublicId = product.thumbnailPublicId || null;
    this.thumbnailWidth = product.thumbnailWidth ?? null;
    this.thumbnailHeight = product.thumbnailHeight ?? null;
    this.status = product.status;
    this.metaTitle = (product as any).metaTitle ?? null;
    this.metaDescription = (product as any).metaDescription ?? null;
    this.isAvailable = (product as any).isAvailable ?? true;
    this.stockQuantity = (product as any).stockQuantity ?? null;
    this.ratingAvg = Number((product as any).ratingAvg ?? 0);
    this.ratingCount = Number((product as any).ratingCount ?? 0);
    this.soldCount = Number((product as any).soldCount ?? 0);
    this.createdAt = product.createdAt.toISOString();
    this.updatedAt = product.updatedAt.toISOString();
    this.deletedAt = product.deletedAt ? product.deletedAt.toISOString() : null;

    // Map danh sách hình ảnh
    this.images =
      product.images?.map((img: ProductImage) => ({
        id: img.id,
        url: img.imageUrl,
        isPrimary: img.isPrimary,
        publicId: img.publicId,
        width: img.width ?? null,
        height: img.height ?? null,
        sortOrder: img.sortOrder,
      })) || [];

    // Map danh mục liên quan
    this.categories =
      product.categories?.map(
        (c: ProductCategory & { category?: Category }) => ({
          id: c.categoryId,
          name: c.category?.name || "",
          slug: c.category?.slug || "",
        }),
      ) || [];
  }

  // Tạo DTO từ một sản phẩm
  static from(p: Product): ProductResponseDto {
    return new ProductResponseDto(p);
  }

  // Tạo DTO từ danh sách sản phẩm
  static fromList(ps: Product[]): ProductResponseDto[] {
    return ps.map((p) => new ProductResponseDto(p));
  }
}
