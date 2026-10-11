import {
  PrismaClient,
  Order,
  Prisma,
  OrderStatus,
  PaymentStatus,
  Payment,
  OrderStatusHistory,
} from "@prisma/client";
import { IPaginatedResult } from "@/utils/query";
import { OrderQuery } from "./order.type";
import { getSearchPattern } from "@/utils/searchUtils";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DashboardStats {
  currentMonth: {
    totalRevenue: number;
    totalOrders: number;
    newCustomers: number;
    pendingOrders: number;
  };
  prevMonth: {
    totalRevenue: number;
    totalOrders: number;
    newCustomers: number;
    pendingOrders: number;
  };
  revenueByDay: { date: string; revenue: number; orders: number }[];
  categoryDistribution: { name: string; quantity: number; percentage: number }[];
  topProducts: {
    productId: string;
    name: string;
    thumbnailUrl: string | null;
    totalQuantity: number;
    totalRevenue: number;
  }[];
}

export type ActorType = "CUSTOMER" | "ADMIN" | "SYSTEM";

export interface TransitionActor {
  type: ActorType;
  id?: string | null;
}

// Dòng hàng đưa vào transaction tạo đơn. Nếu có campaignItemId + limit, repo sẽ
// cố "giữ suất"; không giữ được → tính giá gốc (originalPrice).
export interface CreateOrderLine {
  productId: string;
  quantity: number;
  unitPrice: number; // giá áp dụng (đã sale nếu có)
  originalPrice: number; // giá gốc để fallback khi hết suất
  campaignItemId?: string | null;
  productName?: string | null;
  productThumbnail?: string | null;
  productSku?: string | null;
}

export interface CreateOrderInput {
  userId: string;
  shippingAddress: string;
  shippingPhone: string;
  paymentMethod: string;
  name?: string | null;
  note?: string | null;
  status: OrderStatus;
  idempotencyKey?: string | null;
  items: CreateOrderLine[];
  // Các khoản tiền do PricingService tính; tạm tính được tính lại trong transaction
  // (sau khi giữ suất sale) nên tổng tiền luôn khớp với dòng hàng đã ghi
  charges: {
    shippingFee: number;
    surcharge: number;
    discountAmount: number;
    couponCode?: string | null;
  };
  // Ngày/khung giờ giao, người gửi, thiệp, địa chỉ có cấu trúc
  details: {
    deliveryDate?: Date | null;
    deliverySlot?: string | null;
    senderName?: string | null;
    senderPhone?: string | null;
    isAnonymous?: boolean;
    cardMessage?: string | null;
    callBeforeDelivery?: boolean;
    provinceCode?: string | null;
    provinceName?: string | null;
    districtCode?: string | null;
    districtName?: string | null;
    wardCode?: string | null;
    wardName?: string | null;
    streetDetail?: string | null;
  };
  // Chạy trong cùng transaction sau khi tạo đơn (ghi nhận lượt dùng mã giảm giá)
  afterCreate?: (tx: Prisma.TransactionClient, orderId: string) => Promise<void>;
  // Giao dịch thanh toán khởi tạo cùng đơn (txnRef sinh từ orderCode ở callback)
  payment: {
    gateway: string;
    buildTxnRef: (orderCode: string) => string;
    expiresAt?: Date | null;
  };
  // Xoá các dòng giỏ tương ứng trong cùng transaction (COD/chuyển khoản)
  clearCartId?: string | null;
  actor: TransitionActor;
}

export interface CreateOrderResult {
  order: OrderWithRelations;
  // Dòng nào bị tính giá gốc vì hết suất flash sale
  saleFallbackProductIds: string[];
}

export type OrderWithRelations = Prisma.OrderGetPayload<{
  include: {
    items: { include: { product: { select: { name: true; thumbnailUrl: true; slug: true } } } };
    user: { select: { id: true; fullName: true; email: true; phone: true } };
    payments: true;
    history: true;
  };
}>;

const ORDER_INCLUDE = {
  items: {
    include: { product: { select: { name: true, thumbnailUrl: true, slug: true } } },
  },
  user: { select: { id: true, fullName: true, email: true, phone: true } },
  payments: { orderBy: { createdAt: "asc" as const } },
  history: { orderBy: { createdAt: "asc" as const } },
} satisfies Prisma.OrderInclude;

// Sản phẩm vừa hết hàng / ngừng bán trong lúc đặt (kiểm tra có điều kiện trong transaction)
export class OutOfStockError extends Error {
  constructor(productName: string) {
    super(`"${productName}" vừa hết hàng hoặc ngừng bán, vui lòng cập nhật giỏ hàng`);
    this.name = "OutOfStockError";
  }
}

export class TransitionConflictError extends Error {
  constructor(message = "Trạng thái đơn hàng đã thay đổi, vui lòng tải lại") {
    super(message);
    this.name = "TransitionConflictError";
  }
}

export interface IOrderRepository {
  createOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
  findByIdempotencyKey(userId: string, key: string): Promise<OrderWithRelations | null>;
  findFirst(params: { where: Prisma.OrderWhereInput }): Promise<Order | null>;
  findAll(query: OrderQuery): Promise<IPaginatedResult<Order>>;
  findById(id: string): Promise<OrderWithRelations | null>;
  findByUserId(userId: string, query: OrderQuery): Promise<IPaginatedResult<Order>>;
  // Chuyển trạng thái nguyên tử: chỉ thành công khi trạng thái hiện tại thuộc `from`
  transition(
    orderId: string,
    from: OrderStatus[],
    to: OrderStatus,
    actor: TransitionActor,
    reason?: string | null,
    extra?: Prisma.OrderUpdateManyMutationInput,
  ): Promise<OrderWithRelations>;
  updatePaymentStatus(
    id: string,
    paymentStatus: PaymentStatus,
    extra?: Prisma.OrderUpdateInput,
  ): Promise<Order | null>;
  // Hoàn suất flash sale đã giữ cho các dòng của đơn
  releaseSaleQuota(orderId: string): Promise<void>;
  // Hoàn tồn kho khi huỷ đơn (chỉ sản phẩm có theo dõi tồn)
  restoreStock(orderId: string): Promise<void>;
  // Cộng số lượng đã bán khi đơn hoàn tất
  incrementSoldCount(orderId: string): Promise<void>;
  updateInternalNote(orderId: string, note: string | null): Promise<OrderWithRelations | null>;
  // Payments
  createPayment(data: {
    orderId: string;
    gateway: string;
    txnRef: string;
    amount: number;
    expiresAt?: Date | null;
  }): Promise<Payment>;
  findPaymentByTxnRef(txnRef: string): Promise<(Payment & { order: OrderWithRelations }) | null>;
  findLatestPayment(orderId: string): Promise<Payment | null>;
  // Đánh dấu giao dịch thành công — chỉ 1 trong các lời gọi song song thắng (count = 1)
  markPaymentSuccess(
    paymentId: string,
    data: { gatewayTxnNo?: string | null; rawPayload?: unknown },
  ): Promise<boolean>;
  updatePayment(paymentId: string, data: Prisma.PaymentUpdateInput): Promise<Payment>;
  expirePendingPayments(orderId: string): Promise<void>;
  // Đơn chờ thanh toán quá hạn (phương án dự phòng khi job hẹn giờ không chạy)
  findExpiredPendingPaymentOrders(before: Date, limit?: number): Promise<Order[]>;
  updateOrderItemReviewStatus(orderId: string, productId: string, isReview: boolean): Promise<any | null>;
  findOrderItemByOrderAndProduct(orderId: string, productId: string): Promise<any | null>;
  findAllCustomers(query: any): Promise<any>;
  getDashboardStats(): Promise<DashboardStats>;
  addHistory(entry: {
    orderId: string;
    fromStatus: string | null;
    toStatus: string;
    actor: TransitionActor;
    reason?: string | null;
  }): Promise<OrderStatusHistory>;
}

// Tiền tố mã đơn theo giờ Việt Nam: FLyymmdd-0001
const buildOrderCode = (seq: number, now = new Date()): string => {
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => n.toString().padStart(2, "0");
  const date = `${vn.getUTCFullYear().toString().slice(2)}${pad(vn.getUTCMonth() + 1)}${pad(vn.getUTCDate())}`;
  return `FL${date}-${String(seq).padStart(4, "0")}`;
};

export class OrderRepository implements IOrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  // ─── Tạo đơn — toàn bộ trong một transaction ──────────────────────────────
  async createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    return this.prisma.$transaction(async (tx) => {
      const saleFallbackProductIds: string[] = [];
      let totalPrice = 0;

      // 1. Giữ suất flash sale có điều kiện; hết suất → tính giá gốc
      const lines = [] as Array<CreateOrderLine & { finalPrice: number; keepCampaign: boolean }>;
      for (const line of input.items) {
        let finalPrice = line.unitPrice;
        let keepCampaign = false;

        if (line.campaignItemId) {
          const campaignItem = await tx.saleCampaignItem.findUnique({
            where: { id: line.campaignItemId },
            select: { limitQuantity: true },
          });
          if (!campaignItem) {
            finalPrice = line.originalPrice;
          } else if (campaignItem.limitQuantity === null) {
            await tx.saleCampaignItem.update({
              where: { id: line.campaignItemId },
              data: { soldQuantity: { increment: line.quantity } },
            });
            keepCampaign = true;
          } else {
            const claimed = await tx.saleCampaignItem.updateMany({
              where: {
                id: line.campaignItemId,
                soldQuantity: { lte: campaignItem.limitQuantity - line.quantity },
              },
              data: { soldQuantity: { increment: line.quantity } },
            });
            if (claimed.count === 1) {
              keepCampaign = true;
            } else {
              finalPrice = line.originalPrice;
              saleFallbackProductIds.push(line.productId);
            }
          }
        }

        // Trừ tồn kho có điều kiện — sản phẩm không theo dõi tồn (null) vẫn phải đang bán
        const stock = await tx.product.updateMany({
          where: {
            id: line.productId,
            status: "active",
            deletedAt: null,
            isAvailable: true,
            OR: [{ stockQuantity: null }, { stockQuantity: { gte: line.quantity } }],
          },
          data: { stockQuantity: { decrement: line.quantity } },
        });
        if (stock.count !== 1) throw new OutOfStockError(line.productName ?? "Sản phẩm");

        totalPrice += finalPrice * line.quantity;
        lines.push({ ...line, finalPrice, keepCampaign });
      }

      // Tạm tính sau khi giữ suất sale; tổng = tạm tính + phí giao + phụ thu − giảm giá
      const subtotal = totalPrice;
      const discountAmount = Math.min(input.charges.discountAmount, subtotal + input.charges.shippingFee);
      totalPrice = Math.max(0, Math.round(subtotal + input.charges.shippingFee + input.charges.surcharge - discountAmount));

      // 2. Mã đơn từ sequence
      const [{ nextval }] = await tx.$queryRaw<{ nextval: bigint }[]>`SELECT nextval('order_code_seq')`;
      const orderCode = buildOrderCode(Number(nextval));

      // 3. Tạo đơn + dòng hàng
      const created = await tx.order.create({
        data: {
          orderCode,
          userId: input.userId,
          totalPrice,
          status: input.status,
          shippingAddress: input.shippingAddress,
          shippingPhone: input.shippingPhone,
          paymentMethod: input.paymentMethod,
          name: input.name ?? null,
          note: input.note ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
          subtotal,
          shippingFee: input.charges.shippingFee,
          surcharge: input.charges.surcharge,
          discountAmount,
          couponCode: input.charges.couponCode ?? null,
          deliveryDate: input.details.deliveryDate ?? null,
          deliverySlot: input.details.deliverySlot ?? null,
          senderName: input.details.senderName ?? null,
          senderPhone: input.details.senderPhone ?? null,
          isAnonymous: input.details.isAnonymous ?? false,
          cardMessage: input.details.cardMessage ?? null,
          callBeforeDelivery: input.details.callBeforeDelivery ?? true,
          provinceCode: input.details.provinceCode ?? null,
          provinceName: input.details.provinceName ?? null,
          districtCode: input.details.districtCode ?? null,
          districtName: input.details.districtName ?? null,
          wardCode: input.details.wardCode ?? null,
          wardName: input.details.wardName ?? null,
          streetDetail: input.details.streetDetail ?? null,
          items: {
            create: lines.map((l) => ({
              productId: l.productId,
              quantity: l.quantity,
              price: l.finalPrice,
              subtotal: l.finalPrice * l.quantity,
              productName: l.productName ?? null,
              productThumbnail: l.productThumbnail ?? null,
              productSku: l.productSku ?? null,
              campaignItemId: l.keepCampaign ? l.campaignItemId ?? null : null,
            })),
          },
        },
        select: { id: true },
      });

      // 4. Lịch sử + giao dịch thanh toán khởi tạo
      await tx.orderStatusHistory.create({
        data: {
          orderId: created.id,
          fromStatus: null,
          toStatus: input.status,
          actorType: input.actor.type,
          actorId: input.actor.id ?? null,
          reason: "Tạo đơn hàng",
        },
      });

      await tx.payment.create({
        data: {
          orderId: created.id,
          gateway: input.payment.gateway,
          txnRef: input.payment.buildTxnRef(orderCode),
          amount: totalPrice,
          status: "PENDING",
          expiresAt: input.payment.expiresAt ?? null,
        },
      });

      // 5. Hook cùng transaction (mã giảm giá) — lỗi ở đây huỷ toàn bộ đơn
      if (input.afterCreate) await input.afterCreate(tx, created.id);

      // 6. Xoá đúng các dòng giỏ thuộc đơn (COD/chuyển khoản)
      if (input.clearCartId) {
        await tx.cartItem.deleteMany({
          where: {
            cartId: input.clearCartId,
            productId: { in: lines.map((l) => l.productId) },
          },
        });
      }

      const order = (await tx.order.findUnique({
        where: { id: created.id },
        include: ORDER_INCLUDE,
      })) as OrderWithRelations;

      return { order, saleFallbackProductIds };
    });
  }

  async findByIdempotencyKey(userId: string, key: string): Promise<OrderWithRelations | null> {
    return this.prisma.order.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
      include: ORDER_INCLUDE,
    });
  }

  async findFirst(params: { where: Prisma.OrderWhereInput }): Promise<Order | null> {
    return this.prisma.order.findFirst({ where: params.where });
  }

  // ─── Danh sách (admin) ────────────────────────────────────────────────────
  async findAll(query: OrderQuery): Promise<IPaginatedResult<Order>> {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 10, 100);
    const skip = (page - 1) * limit;

    const where: Prisma.OrderWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.paymentStatus) where.paymentStatus = query.paymentStatus;
    if (query.paymentMethod) where.paymentMethod = query.paymentMethod;

    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) {
        const endDate = new Date(query.dateTo);
        endDate.setHours(23, 59, 59, 999);
        where.createdAt.lte = endDate;
      }
    }

    if (query.search) {
      const normalizedSearch = getSearchPattern(query.search);
      where.OR = [
        { orderCode: { contains: query.search, mode: "insensitive" } },
        { id: { contains: query.search, mode: "insensitive" } },
        { shippingPhone: { contains: query.search, mode: "insensitive" } },
        { name: { contains: normalizedSearch, mode: "insensitive" } },
        { user: { fullName: { contains: normalizedSearch, mode: "insensitive" } } },
        { user: { email: { contains: query.search, mode: "insensitive" } } },
      ];
    }

    let orderBy: Prisma.OrderOrderByWithRelationInput = { createdAt: "desc" };
    switch (query.sort) {
      case "oldest":
        orderBy = { createdAt: "asc" };
        break;
      case "price-asc":
        orderBy = { totalPrice: "asc" };
        break;
      case "price-desc":
        orderBy = { totalPrice: "desc" };
        break;
    }

    const [data, total, statusCounts, refundPendingCount] = await Promise.all([
      this.prisma.order.findMany({
        where,
        skip,
        take: limit,
        include: {
          user: { select: { id: true, fullName: true, email: true } },
          _count: { select: { items: true } },
        },
        orderBy,
      }),
      this.prisma.order.count({ where }),
      this.getStatusCounts(),
      this.prisma.order.count({ where: { paymentStatus: PaymentStatus.REFUND_PENDING } }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      statusCounts: { ...statusCounts, refund_pending: refundPendingCount },
    };
  }

  async findById(id: string): Promise<OrderWithRelations | null> {
    return this.prisma.order.findUnique({ where: { id }, include: ORDER_INCLUDE });
  }

  // ─── Lịch sử đơn của khách ────────────────────────────────────────────────
  async findByUserId(userId: string, query: OrderQuery): Promise<IPaginatedResult<Order>> {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 10, 100);
    const skip = (page - 1) * limit;

    const where: Prisma.OrderWhereInput = { userId };
    if (query.status) where.status = query.status;

    let orderBy: Prisma.OrderOrderByWithRelationInput = { createdAt: "desc" };
    switch (query.sort) {
      case "oldest":
        orderBy = { createdAt: "asc" };
        break;
      case "price-asc":
        orderBy = { totalPrice: "asc" };
        break;
      case "price-desc":
        orderBy = { totalPrice: "desc" };
        break;
    }

    const [data, total, statusCounts] = await Promise.all([
      this.prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          items: {
            include: { product: { select: { name: true, thumbnailUrl: true, slug: true } } },
          },
        },
      }),
      this.prisma.order.count({ where }),
      this.getStatusCounts({ userId }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit), statusCounts };
  }

  // ─── Chuyển trạng thái nguyên tử + ghi lịch sử ────────────────────────────
  async transition(
    orderId: string,
    from: OrderStatus[],
    to: OrderStatus,
    actor: TransitionActor,
    reason?: string | null,
    extra: Prisma.OrderUpdateManyMutationInput = {},
  ): Promise<OrderWithRelations> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.order.findUnique({ where: { id: orderId }, select: { status: true } });
      if (!before) throw new TransitionConflictError("Không tìm thấy đơn hàng");

      const result = await tx.order.updateMany({
        where: { id: orderId, status: { in: from } },
        data: {
          status: to,
          ...(to === OrderStatus.CANCELLED ? { cancelledAt: new Date(), cancelReason: reason ?? null } : {}),
          ...extra,
        },
      });
      if (result.count !== 1) throw new TransitionConflictError();

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: before.status,
          toStatus: to,
          actorType: actor.type,
          actorId: actor.id ?? null,
          reason: reason ?? null,
        },
      });

      return (await tx.order.findUnique({ where: { id: orderId }, include: ORDER_INCLUDE })) as OrderWithRelations;
    });
  }

  async updatePaymentStatus(
    id: string,
    paymentStatus: PaymentStatus,
    extra: Prisma.OrderUpdateInput = {},
  ): Promise<Order | null> {
    try {
      return await this.prisma.order.update({ where: { id }, data: { paymentStatus, ...extra } });
    } catch (error: any) {
      if (error.code === "P2025") return null;
      throw error;
    }
  }

  async releaseSaleQuota(orderId: string): Promise<void> {
    const items = await this.prisma.orderItem.findMany({
      where: { orderId, campaignItemId: { not: null } },
      select: { id: true, campaignItemId: true, quantity: true },
    });
    if (items.length === 0) return;

    await this.prisma.$transaction(async (tx) => {
      for (const item of items) {
        await tx.saleCampaignItem.updateMany({
          where: { id: item.campaignItemId!, soldQuantity: { gte: item.quantity } },
          data: { soldQuantity: { decrement: item.quantity } },
        });
        // Không hoàn hai lần
        await tx.orderItem.update({ where: { id: item.id }, data: { campaignItemId: null } });
      }
    });
  }

  async restoreStock(orderId: string): Promise<void> {
    const items = await this.prisma.orderItem.findMany({
      where: { orderId },
      select: { productId: true, quantity: true },
    });
    if (items.length === 0) return;
    await this.prisma.$transaction(
      items.map((item) =>
        this.prisma.product.updateMany({
          where: { id: item.productId, stockQuantity: { not: null } },
          data: { stockQuantity: { increment: item.quantity } },
        }),
      ),
    );
  }

  async incrementSoldCount(orderId: string): Promise<void> {
    const items = await this.prisma.orderItem.findMany({
      where: { orderId },
      select: { productId: true, quantity: true },
    });
    if (items.length === 0) return;
    await this.prisma.$transaction(
      items.map((item) =>
        this.prisma.product.updateMany({
          where: { id: item.productId },
          data: { soldCount: { increment: item.quantity } },
        }),
      ),
    );
  }

  async updateInternalNote(orderId: string, note: string | null): Promise<OrderWithRelations | null> {
    try {
      return await this.prisma.order.update({
        where: { id: orderId },
        data: { internalNote: note },
        include: ORDER_INCLUDE,
      });
    } catch (error: any) {
      if (error.code === "P2025") return null;
      throw error;
    }
  }

  // ─── Payments ─────────────────────────────────────────────────────────────
  async createPayment(data: {
    orderId: string;
    gateway: string;
    txnRef: string;
    amount: number;
    expiresAt?: Date | null;
  }): Promise<Payment> {
    return this.prisma.payment.create({
      data: {
        orderId: data.orderId,
        gateway: data.gateway,
        txnRef: data.txnRef,
        amount: data.amount,
        status: "PENDING",
        expiresAt: data.expiresAt ?? null,
      },
    });
  }

  async findPaymentByTxnRef(txnRef: string) {
    return this.prisma.payment.findUnique({
      where: { txnRef },
      include: { order: { include: ORDER_INCLUDE } },
    });
  }

  async findLatestPayment(orderId: string): Promise<Payment | null> {
    return this.prisma.payment.findFirst({ where: { orderId }, orderBy: { createdAt: "desc" } });
  }

  async markPaymentSuccess(
    paymentId: string,
    data: { gatewayTxnNo?: string | null; rawPayload?: unknown },
  ): Promise<boolean> {
    const result = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: { in: ["PENDING", "FAILED", "EXPIRED"] } },
      data: {
        status: "SUCCESS",
        paidAt: new Date(),
        gatewayTxnNo: data.gatewayTxnNo ?? undefined,
        rawPayload: data.rawPayload === undefined ? undefined : (data.rawPayload as Prisma.InputJsonValue),
      },
    });
    return result.count === 1;
  }

  async updatePayment(paymentId: string, data: Prisma.PaymentUpdateInput): Promise<Payment> {
    return this.prisma.payment.update({ where: { id: paymentId }, data });
  }

  async expirePendingPayments(orderId: string): Promise<void> {
    await this.prisma.payment.updateMany({
      where: { orderId, status: "PENDING" },
      data: { status: "EXPIRED" },
    });
  }

  async findExpiredPendingPaymentOrders(before: Date, limit = 50): Promise<Order[]> {
    return this.prisma.order.findMany({
      where: { status: OrderStatus.PENDING_PAYMENT, createdAt: { lt: before } },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
  }

  async addHistory(entry: {
    orderId: string;
    fromStatus: string | null;
    toStatus: string;
    actor: TransitionActor;
    reason?: string | null;
  }): Promise<OrderStatusHistory> {
    return this.prisma.orderStatusHistory.create({
      data: {
        orderId: entry.orderId,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        actorType: entry.actor.type,
        actorId: entry.actor.id ?? null,
        reason: entry.reason ?? null,
      },
    });
  }

  // ─── Đánh giá ─────────────────────────────────────────────────────────────
  async updateOrderItemReviewStatus(orderId: string, productId: string, isReview: boolean) {
    try {
      return await this.prisma.orderItem.update({
        where: { orderId_productId: { orderId, productId } },
        data: { isReview },
      });
    } catch (error: any) {
      if (error.code === "P2025") return null;
      throw error;
    }
  }

  async findOrderItemByOrderAndProduct(orderId: string, productId: string) {
    try {
      return await this.prisma.orderItem.findUnique({
        where: { orderId_productId: { orderId, productId } },
      });
    } catch {
      return null;
    }
  }

  private async getStatusCounts(where?: Prisma.OrderWhereInput): Promise<Record<string, number>> {
    const results = await this.prisma.order.groupBy({ by: ["status"], where, _count: true });
    const statusCounts: Record<string, number> = {};
    results.forEach((result) => {
      statusCounts[result.status.toLowerCase()] = result._count;
    });
    return statusCounts;
  }

  // ─── Khách hàng (admin) — viết lại ở GĐ4 bằng SQL tổng hợp ─────────────────
  async findAllCustomers(query: any) {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 10, 100);

    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      isActive: true,
      role: "CUSTOMER",
    };

    if (query.search) {
      const normalizedSearch = getSearchPattern(query.search);
      where.OR = [
        { fullName: { contains: normalizedSearch, mode: "insensitive" } },
        { email: { contains: query.search, mode: "insensitive" } },
      ];
    }

    const users = await this.prisma.user.findMany({
      where,
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        avatar: true,
        isActive: true,
        emailVerified: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    const orderStats = await this.prisma.order.groupBy({
      by: ["userId"],
      where: {
        status: OrderStatus.COMPLETED,
        paymentStatus: { not: PaymentStatus.REFUNDED },
        userId: { in: users.map((u) => u.id) },
      },
      _sum: { totalPrice: true },
      _max: { createdAt: true },
      _min: { createdAt: true },
    });

    const statsMap = new Map(
      orderStats.map((s) => [
        s.userId,
        {
          totalSpent: Number(s._sum.totalPrice || 0),
          lastOrderDate: s._max.createdAt,
          firstOrderDate: s._min.createdAt,
        },
      ]),
    );

    let customerStats = users
      .map((user) => ({
        ...user,
        ...(statsMap.get(user.id) ?? { totalSpent: 0, lastOrderDate: null, firstOrderDate: null }),
      }))
      .filter((u) => u.totalSpent > 0);

    const totalVIP = customerStats.filter((c) => c.totalSpent >= 20000000).length;
    const totalGold = customerStats.filter((c) => c.totalSpent >= 10000000 && c.totalSpent < 20000000).length;
    const totalSilver = customerStats.filter((c) => c.totalSpent >= 5000000 && c.totalSpent < 10000000).length;
    const totalBronze = customerStats.filter((c) => c.totalSpent < 5000000).length;
    const activeCustomers = customerStats.filter((c) => c.isActive).length;
    const totalElements = customerStats.length;

    if (query.tier && query.tier !== "Tất cả") {
      customerStats = customerStats.filter((c) => {
        let tier = "Đồng";
        if (c.totalSpent >= 20000000) tier = "VIP";
        else if (c.totalSpent >= 10000000) tier = "Vàng";
        else if (c.totalSpent >= 5000000) tier = "Bạc";
        return tier === query.tier;
      });
    }

    const byDate = (a: Date | null, b: Date | null, dir: 1 | -1) => {
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return (new Date(a).getTime() - new Date(b).getTime()) * dir;
    };

    const sorted = [...customerStats];
    switch (query.sort) {
      case "oldest":
        sorted.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        break;
      case "name-asc":
        sorted.sort((a, b) => a.fullName.localeCompare(b.fullName));
        break;
      case "name-desc":
        sorted.sort((a, b) => b.fullName.localeCompare(a.fullName));
        break;
      case "spent-asc":
        sorted.sort((a, b) => a.totalSpent - b.totalSpent);
        break;
      case "spent-desc":
        sorted.sort((a, b) => b.totalSpent - a.totalSpent);
        break;
      case "lastorder-asc":
        sorted.sort((a, b) => byDate(a.lastOrderDate, b.lastOrderDate, 1));
        break;
      case "lastorder-desc":
        sorted.sort((a, b) => byDate(a.lastOrderDate, b.lastOrderDate, -1));
        break;
      default:
        sorted.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }

    const start = (page - 1) * limit;
    const paginatedData = sorted.slice(start, start + limit);

    const newCustomersThisMonth = customerStats.filter(
      (c) => c.firstOrderDate && c.firstOrderDate >= monthStart && c.firstOrderDate <= monthEnd,
    ).length;

    return {
      data: paginatedData,
      total: customerStats.length,
      page,
      limit,
      totalPages: Math.ceil(customerStats.length / limit),
      newCustomersThisMonth,
      totalVIP,
      totalGold,
      totalSilver,
      totalBronze,
      activeCustomers,
      totalElements,
    };
  }

  // ─── Dashboard Stats ──────────────────────────────────────────────────────
  async getDashboardStats(): Promise<DashboardStats> {
    const now = new Date();
    const curStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const curEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);

    // Doanh thu = đơn hoàn tất và chưa hoàn tiền
    const revenueWhere = (gte: Date, lte: Date): Prisma.OrderWhereInput => ({
      status: OrderStatus.COMPLETED,
      paymentStatus: { not: PaymentStatus.REFUNDED },
      createdAt: { gte, lte },
    });

    const [
      curRevenueAgg,
      prevRevenueAgg,
      curOrderCount,
      prevOrderCount,
      curPendingCount,
      prevPendingCount,
      curNewCustomers,
      prevNewCustomers,
      dailyOrders,
      topItems,
    ] = await Promise.all([
      this.prisma.order.aggregate({ where: revenueWhere(curStart, curEnd), _sum: { totalPrice: true } }),
      this.prisma.order.aggregate({ where: revenueWhere(prevStart, prevEnd), _sum: { totalPrice: true } }),
      this.prisma.order.count({ where: { createdAt: { gte: curStart, lte: curEnd } } }),
      this.prisma.order.count({ where: { createdAt: { gte: prevStart, lte: prevEnd } } }),
      this.prisma.order.count({ where: { status: OrderStatus.PENDING, createdAt: { gte: curStart, lte: curEnd } } }),
      this.prisma.order.count({ where: { status: OrderStatus.PENDING, createdAt: { gte: prevStart, lte: prevEnd } } }),
      this.prisma.order.groupBy({ by: ["userId"], where: { createdAt: { gte: curStart, lte: curEnd } }, _min: { createdAt: true } }),
      this.prisma.order.groupBy({ by: ["userId"], where: { createdAt: { gte: prevStart, lte: prevEnd } }, _min: { createdAt: true } }),
      this.prisma.$queryRaw<{ day: string; revenue: number; orders: number }[]>`
        SELECT
          TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS day,
          COALESCE(SUM(total_price), 0)::float AS revenue,
          COUNT(*)::int AS orders
        FROM orders
        WHERE created_at >= ${curStart} AND created_at <= ${curEnd}
          AND status = 'completed' AND payment_status <> 'refunded'
        GROUP BY day
        ORDER BY day ASC
      `,
      this.prisma.orderItem.groupBy({
        by: ["productId"],
        where: { order: { status: OrderStatus.COMPLETED, createdAt: { gte: curStart, lte: curEnd } } },
        _sum: { quantity: true, subtotal: true },
        orderBy: { _sum: { quantity: "desc" } },
        take: 10,
      }),
    ]);

    const productIds = topItems.map((i) => i.productId);
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds } },
      select: {
        id: true,
        name: true,
        thumbnailUrl: true,
        categories: { select: { category: { select: { name: true } } }, take: 1 },
      },
    });
    const productMap = new Map(products.map((p) => [p.id, p]));

    const topProducts = topItems.map((item) => {
      const product = productMap.get(item.productId);
      return {
        productId: item.productId,
        name: product?.name ?? "Sản phẩm đã xóa",
        thumbnailUrl: product?.thumbnailUrl ?? null,
        totalQuantity: item._sum?.quantity ?? 0,
        totalRevenue: Number(item._sum?.subtotal ?? 0),
      };
    });

    const categoryMap = new Map<string, { name: string; quantity: number }>();
    let totalQty = 0;
    topItems.forEach((item) => {
      const product = productMap.get(item.productId);
      const catName = product?.categories?.[0]?.category?.name ?? "Khác";
      const qty = item._sum?.quantity ?? 0;
      totalQty += qty;
      const existing = categoryMap.get(catName);
      if (existing) existing.quantity += qty;
      else categoryMap.set(catName, { name: catName, quantity: qty });
    });

    const categoryDistribution = Array.from(categoryMap.values())
      .sort((a, b) => b.quantity - a.quantity)
      .map((cat) => ({ ...cat, percentage: totalQty > 0 ? Math.round((cat.quantity / totalQty) * 100) : 0 }));

    const daysInMonth = curEnd.getDate();
    const revenueMap = new Map(dailyOrders.map((d) => [d.day, { revenue: d.revenue, orders: d.orders }]));
    const revenueByDay = Array.from({ length: daysInMonth }, (_, i) => {
      const date = new Date(curStart.getFullYear(), curStart.getMonth(), i + 1);
      const key = date.toISOString().slice(0, 10);
      const data = revenueMap.get(key);
      return { date: key, revenue: data?.revenue ?? 0, orders: data?.orders ?? 0 };
    });

    return {
      currentMonth: {
        totalRevenue: Number(curRevenueAgg._sum.totalPrice ?? 0),
        totalOrders: curOrderCount,
        newCustomers: curNewCustomers.length,
        pendingOrders: curPendingCount,
      },
      prevMonth: {
        totalRevenue: Number(prevRevenueAgg._sum.totalPrice ?? 0),
        totalOrders: prevOrderCount,
        newCustomers: prevNewCustomers.length,
        pendingOrders: prevPendingCount,
      },
      revenueByDay,
      categoryDistribution,
      topProducts,
    };
  }
}
