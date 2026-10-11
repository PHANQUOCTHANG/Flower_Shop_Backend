import { ICartRepository } from "@/module/cart/cart.repository";
import { IProductRepository } from "@/module/product/product.repository";
import { ISalePricingService } from "@/module/campaign/sale-pricing.service";
import AppError from "@/utils/appError";

import { getCache, setCache, deleteCache } from "@/utils/cache";

export interface ICartService {
  getCart(userId: string): Promise<any>;
  addToCart(userId: string, productId: string, quantity: number): Promise<void>;
  updateQuantity(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<void>;
  removeItem(userId: string, productId: string): Promise<void>;
  clearCart(userId: string): Promise<void>;
  // Gộp giỏ hàng khách vãng lai (lưu ở trình duyệt) vào giỏ tài khoản khi đăng nhập
  mergeCart(userId: string, items: { productId: string; quantity: number }[]): Promise<{ merged: number; skipped: string[] }>;
}

const MAX_QTY_PER_ITEM = 50;

export class CartService implements ICartService {
  private readonly CACHE_KEY = "cart";
  private readonly CACHE_TTL = 300; // 5 phút - giỏ hàng hay thay đổi, cần dữ liệu tương đối mới

  constructor(
    private readonly cartRepo: ICartRepository,
    private readonly productRepo: IProductRepository,
    private readonly salePricing: ISalePricingService,
  ) {}

  // Lấy giỏ hàng người dùng — giá sale ghép sau cache để luôn khớp với trang sản phẩm/checkout
  async getCart(userId: string): Promise<any> {
    const cacheKey = `${this.CACHE_KEY}:${userId}`;
    let result = await getCache<any>(cacheKey);

    if (!result) {
      const cart = await this.cartRepo.findByUserId(userId);
      result = !cart ? { items: [], totalAmount: 0 } : cart;
      await setCache(cacheKey, result, this.CACHE_TTL);
    }

    if (result.items && result.items.length > 0) {
      const saleMap = await this.salePricing.getActiveSaleMap();
      result = {
        ...result,
        items: result.items.map((item: any) => {
          const sale = saleMap.get(item.product.id);
          const price = Number(item.product.price);
          return {
            ...item,
            product: {
              ...item.product,
              price,
              salePrice: sale && sale.salePrice < price ? sale.salePrice : undefined,
            },
          };
        }),
      };
    }

    return result;
  }

  // Thêm sản phẩm vào giỏ (xử lý cộng dồn số lượng)
  async addToCart(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<void> {
    // Kiểm tra sản phẩm tồn tại, đang bán và còn hàng
    const product = await this.productRepo.findById(productId);
    if (!product || product.status !== "active") throw new AppError("Sản phẩm không tồn tại hoặc đã ngừng bán", 404);
    if (!product.isAvailable) throw new AppError("Sản phẩm tạm hết hàng", 400);
    if (quantity > MAX_QTY_PER_ITEM) throw new AppError(`Số lượng tối đa cho mỗi sản phẩm là ${MAX_QTY_PER_ITEM}`, 400);

    // Lấy hoặc tạo giỏ hàng
    const cart = await this.cartRepo.getOrCreateCart(userId);

    // Kiểm tra sản phẩm có trong giỏ
    const existingItem = await this.cartRepo.findItemInCart(cart.id, productId);
    const desired = (existingItem?.quantity ?? 0) + quantity;
    this.assertStock(product, desired);

    if (existingItem) {
      // Update: increment quantity
      await this.cartRepo.updateQuantity(existingItem.id, desired);
    } else {
      try {
        // Create: new item
        await this.cartRepo.addItem(cart.id, productId, quantity);
      } catch (err: any) {
        // P2002: Unique constraint failed — race condition (2 request cùng lúc)
        // Fallback: tìm item vừa được tạo bởi request kia rồi cộng thêm quantity
        if (err?.code === "P2002") {
          const raceItem = await this.cartRepo.findItemInCart(cart.id, productId);
          if (raceItem) {
            await this.cartRepo.updateQuantity(raceItem.id, raceItem.quantity + quantity);
          }
        } else {
          throw err;
        }
      }
    }

    // Xóa cache (giỏ hàng đã thay đổi)
    await deleteCache(`${this.CACHE_KEY}:${userId}`);
  }

  // Cập nhật số lượng sản phẩm
  async updateQuantity(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<void> {
    if (quantity <= 0) return this.removeItem(userId, productId);

    const cart = await this.cartRepo.findByUserId(userId);
    if (!cart) throw new AppError("Giỏ hàng không tồn tại", 404);

    const item = await this.cartRepo.findItemInCart(cart.id, productId);
    if (!item) throw new AppError("Sản phẩm không có trong giỏ hàng", 404);
    if (quantity > MAX_QTY_PER_ITEM) throw new AppError(`Số lượng tối đa cho mỗi sản phẩm là ${MAX_QTY_PER_ITEM}`, 400);

    const product = await this.productRepo.findById(productId);
    if (product) this.assertStock(product, quantity);

    await this.cartRepo.updateQuantity(item.id, quantity);

    // Xóa cache (giỏ hàng đã thay đổi)
    await deleteCache(`${this.CACHE_KEY}:${userId}`);
  }

  // Xóa sản phẩm khỏi giỏ
  async removeItem(userId: string, productId: string): Promise<void> {
    const cart = await this.cartRepo.findByUserId(userId);
    if (!cart) return;

    const item = await this.cartRepo.findItemInCart(cart.id, productId);
    if (item) {
      await this.cartRepo.removeItem(item.id);

      // Xóa cache (giỏ hàng đã thay đổi)
      await deleteCache(`${this.CACHE_KEY}:${userId}`);
    }
  }

  async mergeCart(userId: string, items: { productId: string; quantity: number }[]) {
    const skipped: string[] = [];
    let merged = 0;
    // Gộp các dòng trùng productId trước
    const wanted = new Map<string, number>();
    for (const it of items) wanted.set(it.productId, Math.min((wanted.get(it.productId) ?? 0) + it.quantity, MAX_QTY_PER_ITEM));

    const cart = await this.cartRepo.getOrCreateCart(userId);
    for (const [productId, quantity] of wanted) {
      const product = await this.productRepo.findById(productId);
      if (!product || product.status !== "active" || !product.isAvailable) {
        skipped.push(productId);
        continue;
      }
      const existing = await this.cartRepo.findItemInCart(cart.id, productId);
      // Lấy số lớn hơn (không cộng dồn — khách có thể đã thêm cùng món ở cả hai nơi)
      let target = Math.min(Math.max(existing?.quantity ?? 0, quantity), MAX_QTY_PER_ITEM);
      if (product.stockQuantity != null) target = Math.min(target, product.stockQuantity);
      if (target <= 0) {
        skipped.push(productId);
        continue;
      }
      if (existing) {
        if (existing.quantity !== target) await this.cartRepo.updateQuantity(existing.id, target);
      } else {
        await this.cartRepo.addItem(cart.id, productId, target).catch(async (err: any) => {
          if (err?.code !== "P2002") throw err;
          const race = await this.cartRepo.findItemInCart(cart.id, productId);
          if (race) await this.cartRepo.updateQuantity(race.id, target);
        });
      }
      merged++;
    }

    await deleteCache(`${this.CACHE_KEY}:${userId}`);
    return { merged, skipped };
  }

  private assertStock(product: { name: string; stockQuantity: number | null }, quantity: number) {
    if (product.stockQuantity != null && quantity > product.stockQuantity) {
      throw new AppError(
        product.stockQuantity <= 0 ? `"${product.name}" vừa hết hàng` : `"${product.name}" chỉ còn ${product.stockQuantity} sản phẩm`,
        400,
      );
    }
  }

  // Làm trống giỏ hàng
  async clearCart(userId: string): Promise<void> {
    const cart = await this.cartRepo.findByUserId(userId);
    if (cart) {
      await this.cartRepo.clearCart(cart.id.toString());

      // Xóa cache (giỏ hàng đã trống)
      await deleteCache(`${this.CACHE_KEY}:${userId}`);
    }
  }
}
