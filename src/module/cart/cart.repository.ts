import { PrismaClient, Cart, CartItem } from "@prisma/client";

export interface ICartRepository {
  findByUserId(userId: string): Promise<any>;
  getOrCreateCart(userId: string): Promise<Cart>;
  findItemInCart(cartId: string, productId: string): Promise<CartItem | null>;
  addItem(
    cartId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItem>;
  updateQuantity(itemId: string, quantity: number): Promise<void>;
  removeItem(itemId: string): Promise<void>;
  clearCart(cartId: string): Promise<void>;
}

export class CartRepository implements ICartRepository {
  constructor(private readonly prisma: PrismaClient) {}

  // Lấy giỏ hàng kèm thông tin sản phẩm
  async findByUserId(userId: string) {
    return this.prisma.cart.findUnique({
      where: { userId },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                price: true,
                thumbnailUrl: true,
                sku: true,
                status: true,
                deletedAt: true,
                isAvailable: true,
                stockQuantity: true,
              },
            },
          },
        },
      },
    });
  }

  // Lấy giỏ hàng hoặc tạo mới nếu chưa có
  async getOrCreateCart(userId: string): Promise<Cart> {
    let cart = await this.prisma.cart.findUnique({ where: { userId } });

    if (!cart) {
      cart = await this.prisma.cart.create({ data: { userId } });
    }
    return cart;
  }

  async findItemInCart(
    cartId: string,
    productId: string,
  ): Promise<CartItem | null> {
    return this.prisma.cartItem.findFirst({
      where: {
        cartId,
        productId,
      },
    });
  }

  // Thêm sản phẩm vào giỏ
  async addItem(
    cartId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItem> {
    return this.prisma.cartItem.create({
      data: {
        cartId,
        productId: productId,
        quantity: quantity,
      },
    });
  }

  // Cập nhật số lượng sản phẩm
  async updateQuantity(itemId: string, quantity: number): Promise<void> {
    await this.prisma.cartItem.update({
      where: { id: itemId },
      data: { quantity },
    });
  }

  // Xóa sản phẩm khỏi giỏ
  async removeItem(itemId: string): Promise<void> {
    await this.prisma.cartItem.delete({
      where: { id: itemId },
    });
  }

  // Xóa toàn bộ sản phẩm trong giỏ
  async clearCart(cartId: string): Promise<void> {
    await this.prisma.cartItem.deleteMany({
      where: { cartId },
    });
  }
}
