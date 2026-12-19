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
import { vnMonthRange, vnDayRange, toVnParts, dateKeyToDate } from "@/utils/vnTime";
import { tierOf, tierRange, CustomerTier, CUSTOMER_TIER_THRESHOLDS } from "@/config/customerTiers";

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

export interface OrderSummary {
  statusCounts: Record<string, number>;
  refundPending: number;
  today: { created: number; completedRevenue: number; deliveries: number; pendingPayment: number };
}

export interface CustomerSummary {
  user: {
    id: string;
    fullName: string;
    email: string;
    phone: string | null;
    avatar: string | null;
    createdAt: Date;
    lastLogin: Date | null;
    blockedAt: Date | null;
    blockedReason: string | null;
    internalNote: string | null;
    isActive: boolean;
  };
  stats: {
    totalSpent: number;
    orderCount: number;
    completedCount: number;
    cancelledCount: number;
    firstOrderAt: Date | null;
    lastOrderAt: Date | null;
    tier: CustomerTier;
  };
  addresses: any[];
  recentOrders: Order[];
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
  // Tổng quan cho đầu trang danh sách (đếm theo trạng thái toàn hệ thống + hôm nay)
  getSummary(): Promise<OrderSummary>;
  // Danh sách để xuất CSV (cùng bộ lọc, tối đa `limit` dòng)
  findForExport(query: OrderQuery, limit: number): Promise<OrderWithRelations[]>;
  // Hồ sơ khách: thông tin + thống kê + địa chỉ + đơn gần đây
  getCustomerSummary(userId: string): Promise<CustomerSummary | null>;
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
    if (query.userId) where.userId = query.userId;
    if (query.deliveryDate) where.deliveryDate = dateKeyToDate(query.deliveryDate);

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

  // ─── Khách hàng (admin) — SQL tổng hợp, phân trang ở DB ──────────────────
  async findAllCustomers(query: any) {
    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Number(query.limit) || 10, 100);
    const offset = (page - 1) * limit;
    const search: string | undefined = query.search?.trim() || undefined;
    const tier = (query.tier as string | undefined)?.toUpperCase();
    const tierFilter = tier && CUSTOMER_TIER_THRESHOLDS.some((t) => t.tier === tier) ? tierRange(tier as CustomerTier) : null;
    const status: string | undefined = query.status;

    const searchSql = search
      ? Prisma.sql`AND (unaccent(u.full_name) ILIKE unaccent(${`%${search}%`}) OR u.email ILIKE ${`%${search}%`} OR u.phone ILIKE ${`%${search}%`})`
      : Prisma.empty;
    const statusSql =
      status === "blocked" ? Prisma.sql`AND u.blocked_at IS NOT NULL` : status === "active" ? Prisma.sql`AND u.blocked_at IS NULL` : Prisma.empty;
    const tierSql = tierFilter
      ? tierFilter.max == null
        ? Prisma.sql`AND u.total_spent >= ${tierFilter.min}`
        : Prisma.sql`AND u.total_spent >= ${tierFilter.min} AND u.total_spent < ${tierFilter.max}`
      : Prisma.empty;

    const orderSql = (() => {
      switch (query.sort) {
        case "oldest": return Prisma.sql`u.created_at ASC`;
        case "name-asc": return Prisma.sql`u.full_name ASC`;
        case "name-desc": return Prisma.sql`u.full_name DESC`;
        case "spent-asc": return Prisma.sql`u.total_spent ASC, u.created_at DESC`;
        case "spent-desc": return Prisma.sql`u.total_spent DESC, u.created_at DESC`;
        case "lastorder-asc": return Prisma.sql`u.last_order_at ASC NULLS LAST`;
        case "lastorder-desc": return Prisma.sql`u.last_order_at DESC NULLS LAST`;
        default: return Prisma.sql`u.created_at DESC`;
      }
    })();

    // Thống kê đơn hoàn tất (chưa hoàn tiền) theo khách — LEFT JOIN để khách chưa mua vẫn hiện
    const statsCte = Prisma.sql`
      WITH s AS (
        SELECT o.user_id,
               COALESCE(SUM(o.total_price) FILTER (WHERE o.status = 'completed' AND o.payment_status <> 'refunded'), 0)::float AS total_spent,
               COUNT(*) FILTER (WHERE o.status <> 'cancelled')::int AS order_count,
               MAX(o.created_at) FILTER (WHERE o.status <> 'cancelled') AS last_order_at,
               MIN(o.created_at) FILTER (WHERE o.status <> 'cancelled') AS first_order_at
        FROM orders o GROUP BY o.user_id
      ),
      base AS (
        SELECT u.id, u.full_name, u.email, u.phone, u.avatar, u.is_active, u.email_verified, u.blocked_at, u.created_at,
               COALESCE(s.total_spent, 0)::float AS total_spent,
               COALESCE(s.order_count, 0)::int AS order_count,
               s.last_order_at, s.first_order_at
        FROM users u
        LEFT JOIN s ON s.user_id = u.id
        WHERE u.deleted_at IS NULL AND u.role = 'CUSTOMER'
      )
    `;

    const whereSql = Prisma.sql`WHERE TRUE ${searchSql} ${statusSql} ${tierSql}`;

    type Row = {
      id: string; full_name: string; email: string; phone: string | null; avatar: string | null;
      is_active: boolean; email_verified: boolean; blocked_at: Date | null; created_at: Date;
      total_spent: number; order_count: number; last_order_at: Date | null; first_order_at: Date | null;
    };

    const [rows, countRows, summaryRows] = await Promise.all([
      this.prisma.$queryRaw<Row[]>(Prisma.sql`
        ${statsCte}
        SELECT u.* FROM base u
        ${whereSql}
        ORDER BY ${orderSql}
        LIMIT ${limit} OFFSET ${offset}
      `),
      this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
        ${statsCte}
        SELECT COUNT(*)::int AS count FROM base u ${whereSql}
      `),
      this.prisma.$queryRaw<{ vip: number; gold: number; silver: number; bronze: number; active: number; total: number; new_this_month: number }[]>(Prisma.sql`
        ${statsCte}
        SELECT
          COUNT(*) FILTER (WHERE total_spent >= 20000000)::int AS vip,
          COUNT(*) FILTER (WHERE total_spent >= 10000000 AND total_spent < 20000000)::int AS gold,
          COUNT(*) FILTER (WHERE total_spent >= 5000000 AND total_spent < 10000000)::int AS silver,
          COUNT(*) FILTER (WHERE total_spent < 5000000)::int AS bronze,
          COUNT(*) FILTER (WHERE blocked_at IS NULL)::int AS active,
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE first_order_at >= ${vnMonthRange(new Date()).start} AND first_order_at < ${vnMonthRange(new Date()).end})::int AS new_this_month
        FROM base
      `),
    ]);

    const summary = summaryRows[0];
    const data = rows.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      email: r.email,
      phone: r.phone,
      avatar: r.avatar,
      isActive: r.is_active,
      isBlocked: !!r.blocked_at,
      emailVerified: r.email_verified,
      createdAt: r.created_at,
      totalSpent: Number(r.total_spent ?? 0),
      orderCount: Number(r.order_count ?? 0),
      lastOrderDate: r.last_order_at,
      firstOrderDate: r.first_order_at,
      tier: tierOf(Number(r.total_spent ?? 0)),
    }));
    const total = countRows[0]?.count ?? 0;

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      newCustomersThisMonth: summary?.new_this_month ?? 0,
      totalVIP: summary?.vip ?? 0,
      totalGold: summary?.gold ?? 0,
      totalSilver: summary?.silver ?? 0,
      totalBronze: summary?.bronze ?? 0,
      activeCustomers: summary?.active ?? 0,
      totalElements: summary?.total ?? 0,
    };
  }

  async getCustomerSummary(userId: string): Promise<CustomerSummary | null> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        id: true, fullName: true, email: true, phone: true, avatar: true, createdAt: true, lastLogin: true,
        blockedAt: true, blockedReason: true, internalNote: true, isActive: true,
      },
    });
    if (!user) return null;

    const [agg, completed, cancelled, addresses, recentOrders] = await Promise.all([
      this.prisma.order.aggregate({
        where: { userId, status: { not: OrderStatus.CANCELLED } },
        _count: true,
        _min: { createdAt: true },
        _max: { createdAt: true },
      }),
      this.prisma.order.aggregate({
        where: { userId, status: OrderStatus.COMPLETED, paymentStatus: { not: PaymentStatus.REFUNDED } },
        _sum: { totalPrice: true },
        _count: true,
      }),
      this.prisma.order.count({ where: { userId, status: OrderStatus.CANCELLED } }),
      this.prisma.address.findMany({ where: { userId }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] }),
      this.prisma.order.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 10, include: { items: true } }),
    ]);

    const totalSpent = Number(completed._sum.totalPrice ?? 0);
    return {
      user,
      stats: {
        totalSpent,
        orderCount: agg._count,
        completedCount: completed._count,
        cancelledCount: cancelled,
        firstOrderAt: agg._min.createdAt,
        lastOrderAt: agg._max.createdAt,
        tier: tierOf(totalSpent),
      },
      addresses,
      recentOrders,
    };
  }

  // ─── Tổng quan đầu trang đơn hàng ─────────────────────────────────────────
  async getSummary(): Promise<OrderSummary> {
    const today = toVnParts().dateKey;
    const { start, end } = vnDayRange(today);
    const [statusCounts, refundPending, created, revenue, deliveries, pendingPayment] = await Promise.all([
      this.getStatusCounts(),
      this.prisma.order.count({ where: { paymentStatus: PaymentStatus.REFUND_PENDING } }),
      this.prisma.order.count({ where: { createdAt: { gte: start, lt: end } } }),
      this.prisma.order.aggregate({
        where: { status: OrderStatus.COMPLETED, paymentStatus: { not: PaymentStatus.REFUNDED }, updatedAt: { gte: start, lt: end } },
        _sum: { totalPrice: true },
      }),
      this.prisma.order.count({
        where: { deliveryDate: dateKeyToDate(today), status: { in: [OrderStatus.PENDING, OrderStatus.PROCESSING, OrderStatus.SHIPPING] } },
      }),
      this.prisma.order.count({ where: { status: OrderStatus.PENDING_PAYMENT } }),
    ]);
    return {
      statusCounts,
      refundPending,
      today: { created, completedRevenue: Number(revenue._sum.totalPrice ?? 0), deliveries, pendingPayment },
    };
  }

  async findForExport(query: OrderQuery, limit: number): Promise<OrderWithRelations[]> {
    const where: Prisma.OrderWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.paymentStatus) where.paymentStatus = query.paymentStatus;
    if (query.paymentMethod) where.paymentMethod = query.paymentMethod;
    if (query.userId) where.userId = query.userId;
    if (query.deliveryDate) where.deliveryDate = dateKeyToDate(query.deliveryDate);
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
      where.OR = [
        { orderCode: { contains: query.search, mode: "insensitive" } },
        { shippingPhone: { contains: query.search, mode: "insensitive" } },
        { name: { contains: getSearchPattern(query.search), mode: "insensitive" } },
      ];
    }
    return this.prisma.order.findMany({ where, include: ORDER_INCLUDE, orderBy: { createdAt: "desc" }, take: limit });
  }

  // ─── Dashboard Stats (ranh giới tháng theo giờ Việt Nam) ──────────────────
  async getDashboardStats(): Promise<DashboardStats> {
    const now = new Date();
    const cur = vnMonthRange(now, 0);
    const prev = vnMonthRange(now, -1);

    // Doanh thu = đơn hoàn tất và chưa hoàn tiền
    const revenueWhere = (r: { start: Date; end: Date }): Prisma.OrderWhereInput => ({
      status: OrderStatus.COMPLETED,
      paymentStatus: { not: PaymentStatus.REFUNDED },
      createdAt: { gte: r.start, lt: r.end },
    });
    // Khách mới = khách có đơn ĐẦU TIÊN (không tính huỷ) trong kỳ
    const newCustomers = (r: { start: Date; end: Date }) =>
      this.prisma.$queryRaw<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM (
          SELECT user_id, MIN(created_at) AS first_order FROM orders WHERE status <> 'cancelled' GROUP BY user_id
        ) f WHERE f.first_order >= ${r.start} AND f.first_order < ${r.end}
      `.then((rows) => rows[0]?.count ?? 0);

    const [
      curRevenueAgg,
      prevRevenueAgg,
      curOrderCount,
      prevOrderCount,
      pendingNow,
      curNewCustomers,
      prevNewCustomers,
      dailyOrders,
      topItems,
      categoryRows,
    ] = await Promise.all([
      this.prisma.order.aggregate({ where: revenueWhere(cur), _sum: { totalPrice: true } }),
      this.prisma.order.aggregate({ where: revenueWhere(prev), _sum: { totalPrice: true } }),
      this.prisma.order.count({ where: { createdAt: { gte: cur.start, lt: cur.end } } }),
      this.prisma.order.count({ where: { createdAt: { gte: prev.start, lt: prev.end } } }),
      // Đơn chờ xử lý là tổng hiện tại (không lọc theo tháng)
      this.prisma.order.count({ where: { status: { in: [OrderStatus.PENDING, OrderStatus.PROCESSING] } } }),
      newCustomers(cur),
      newCustomers(prev),
      this.prisma.$queryRaw<{ day: string; revenue: number; orders: number }[]>`
        SELECT
          TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS day,
          COALESCE(SUM(total_price), 0)::float AS revenue,
          COUNT(*)::int AS orders
        FROM orders
        WHERE created_at >= ${cur.start} AND created_at < ${cur.end}
          AND status = 'completed' AND payment_status <> 'refunded'
        GROUP BY day
        ORDER BY day ASC
      `,
      this.prisma.orderItem.groupBy({
        by: ["productId"],
        where: { order: { status: OrderStatus.COMPLETED, paymentStatus: { not: PaymentStatus.REFUNDED }, createdAt: { gte: cur.start, lt: cur.end } } },
        _sum: { quantity: true, subtotal: true },
        orderBy: { _sum: { quantity: "desc" } },
        take: 10,
      }),
      // Phân bố danh mục trên TOÀN BỘ dòng hàng hoàn tất trong tháng (không chỉ top 10)
      this.prisma.$queryRaw<{ name: string; quantity: number }[]>`
        SELECT COALESCE(c.name, 'Khác') AS name, COALESCE(SUM(oi.quantity), 0)::int AS quantity
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        LEFT JOIN LATERAL (SELECT pc.category_id FROM product_categories pc WHERE pc.product_id = oi.product_id LIMIT 1) pc ON TRUE
        LEFT JOIN categories c ON c.id = pc.category_id
        WHERE o.status = 'completed' AND o.payment_status <> 'refunded'
          AND o.created_at >= ${cur.start} AND o.created_at < ${cur.end}
        GROUP BY c.name ORDER BY 2 DESC
      `,
    ]);

    const productIds = topItems.map((i) => i.productId);
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true, name: true, thumbnailUrl: true },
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

    const totalQty = categoryRows.reduce((sum, c) => sum + Number(c.quantity), 0);
    const categoryDistribution = categoryRows.map((c) => ({
      name: c.name,
      quantity: Number(c.quantity),
      percentage: totalQty > 0 ? Math.round((Number(c.quantity) / totalQty) * 100) : 0,
    }));

    // Trục ngày theo lịch VN của tháng hiện tại
    const parts = toVnParts(now);
    const daysInMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
    const revenueMap = new Map(dailyOrders.map((d) => [d.day, { revenue: d.revenue, orders: d.orders }]));
    const revenueByDay = Array.from({ length: daysInMonth }, (_, i) => {
      const key = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`;
      const data = revenueMap.get(key);
      return { date: key, revenue: data?.revenue ?? 0, orders: data?.orders ?? 0 };
    });

    return {
      currentMonth: {
        totalRevenue: Number(curRevenueAgg._sum.totalPrice ?? 0),
        totalOrders: curOrderCount,
        newCustomers: curNewCustomers,
        pendingOrders: pendingNow,
      },
      prevMonth: {
        totalRevenue: Number(prevRevenueAgg._sum.totalPrice ?? 0),
        totalOrders: prevOrderCount,
        newCustomers: prevNewCustomers,
        pendingOrders: pendingNow,
      },
      revenueByDay,
      categoryDistribution,
      topProducts,
    };
  }
}
