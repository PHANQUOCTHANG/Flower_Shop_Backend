import AppError from "@/utils/appError";
import {
  IOrderRepository,
  CreateOrderLine,
  OrderWithRelations,
  TransitionActor,
  TransitionConflictError,
  OutOfStockError,
  DashboardStats,
  OrderSummary,
  CustomerSummary,
} from "./order.repository";
import { ICartRepository } from "../cart/cart.repository";
import { OrderResponseDto } from "./order.response";
import { CheckoutDto, PreviewOrderDto, UpdatePaymentDto } from "@/module/order/order.request";
import { IOrderPricingService, PricingResult } from "./pricing.service";
import { ICouponService } from "@/module/coupon/coupon.service";
import { dateKeyToDate } from "@/utils/vnTime";
import { OrderStatus, PaymentStatus } from "@prisma/client";
import { getCache, setCache, deleteCache, deleteCacheByPattern } from "@/utils/cache";
import { IUserRepository } from "@/module/user/user.repository";
import {
  OrderQuery,
  OnlinePaymentGateway,
  isOnlineGateway,
  ONLINE_PAYMENT_TTL_MINUTES,
  ONLINE_PAYMENT_CANCEL_AFTER_MINUTES,
} from "./order.type";
import { IActivityLogService } from "@/module/activity-log/activity-log.service";
import { getIO } from "@/config/socket";
import { paymentExpiryQueue } from "@/config/queue";
import logger from "@/utils/logger";
import { IVnpayService } from "@/module/vnpay/vnpay.service";
import { IZalopayService } from "@/module/zalopay/zalopay.service";
import { INotificationService } from "@/module/notification/notification.service";

// ─── Nhãn & state machine ────────────────────────────────────────────────────
export const ORDER_STATUS_LABELS: Record<string, string> = {
  [OrderStatus.PENDING_PAYMENT]: "Chờ thanh toán",
  [OrderStatus.PENDING]: "Chờ xác nhận",
  [OrderStatus.PROCESSING]: "Đang xử lý",
  [OrderStatus.SHIPPING]: "Đang giao",
  [OrderStatus.COMPLETED]: "Hoàn tất",
  [OrderStatus.CANCELLED]: "Đã hủy",
};

const GATEWAY_LABELS: Record<OnlinePaymentGateway, string> = { vnpay: "VNPay", zalopay: "ZaloPay" };

// Admin chỉ đi theo luồng tiến; huỷ đi qua endpoint riêng (cần lý do)
export const ORDER_STATUS_TRANSITIONS: Record<string, OrderStatus[]> = {
  [OrderStatus.PENDING_PAYMENT]: [],
  [OrderStatus.PENDING]: [OrderStatus.PROCESSING],
  [OrderStatus.PROCESSING]: [OrderStatus.SHIPPING],
  [OrderStatus.SHIPPING]: [OrderStatus.COMPLETED],
  [OrderStatus.COMPLETED]: [],
  [OrderStatus.CANCELLED]: [],
};

// Trạng thái admin được huỷ
const ADMIN_CANCELLABLE: OrderStatus[] = [
  OrderStatus.PENDING_PAYMENT,
  OrderStatus.PENDING,
  OrderStatus.PROCESSING,
  OrderStatus.SHIPPING,
];
// Trạng thái khách được tự huỷ
const CUSTOMER_CANCELLABLE: OrderStatus[] = [OrderStatus.PENDING_PAYMENT, OrderStatus.PENDING];

export type ConfirmPaymentOutcome =
  | "SUCCESS"
  | "ALREADY_CONFIRMED"
  | "NOT_FOUND"
  | "AMOUNT_MISMATCH"
  | "PAID_AFTER_CANCEL";

export interface ConfirmPaymentResult {
  outcome: ConfirmPaymentOutcome;
  order?: OrderResponseDto;
}

export interface CheckoutResult {
  order: OrderResponseDto;
  paymentUrl?: string;
  // Dòng bị tính giá gốc vì hết suất flash sale
  saleFallbackProductIds: string[];
  // Trả lại đơn đã tạo trước đó (cùng idempotencyKey)
  reused: boolean;
}

// Kết quả xem trước — không lộ entity coupon ra ngoài
export type OrderPreview = Omit<PricingResult, "couponEntity">;

export interface OrderStatusSnapshot {
  id: string;
  orderCode: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string | null;
  totalPrice: number;
  paymentExpiresAt: string | null;
  paymentUrl?: string;
}

export interface IOrderService {
  // Xem trước tiền: cùng một hàm tính với checkout nên số khách thấy = số ghi vào đơn
  preview(userId: string, dto: PreviewOrderDto): Promise<OrderPreview>;
  checkout(userId: string, dto: CheckoutDto, ipAddress: string): Promise<CheckoutResult>;
  retryPayment(orderId: string, userId: string, ipAddress: string): Promise<{ paymentUrl: string; order: OrderResponseDto }>;
  getStatus(orderId: string, userId: string, role: string): Promise<OrderStatusSnapshot>;
  confirmOnlinePayment(
    gateway: OnlinePaymentGateway,
    txnRef: string,
    paidAmount: number | undefined,
    gatewayTxnNo?: string | null,
    rawPayload?: unknown,
  ): Promise<ConfirmPaymentResult>;
  markPaymentFailed(txnRef: string, rawPayload?: unknown): Promise<void>;
  getOrderIdByTxnRef(txnRef: string): Promise<string | null>;
  cancelExpiredOnlinePaymentOrder(orderId: string): Promise<void>;
  sweepExpiredOnlinePayments(): Promise<number>;
  findAll(query: OrderQuery): Promise<any>;
  findByUserId(userId: string, query: OrderQuery): Promise<any>;
  findById(orderId: string, userId: string, role?: string): Promise<OrderResponseDto>;
  updateStatus(orderId: string, status: OrderStatus, actor: TransitionActor): Promise<OrderResponseDto>;
  cancelOrder(orderId: string, userId: string, reason?: string): Promise<OrderResponseDto>;
  adminCancelOrder(orderId: string, reason: string, actor: TransitionActor): Promise<OrderResponseDto>;
  updatePayment(orderId: string, dto: UpdatePaymentDto, actor: TransitionActor): Promise<OrderResponseDto>;
  updateInternalNote(orderId: string, note: string | null): Promise<OrderResponseDto>;
  updateOrderItemReviewStatus(orderId: string, productId: string, isReview: boolean): Promise<any>;
  findAllCustomers(query: any): Promise<any>;
  getCustomerSummary(userId: string): Promise<Omit<CustomerSummary, "recentOrders"> & { recentOrders: OrderResponseDto[] }>;
  getSummary(): Promise<OrderSummary>;
  // CSV (BOM UTF-8) theo cùng bộ lọc danh sách, tối đa 5.000 dòng
  exportCsv(query: OrderQuery): Promise<string>;
  getDashboardStats(): Promise<DashboardStats>;
}

const EXPORT_LIMIT = 5000;
const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export class OrderService implements IOrderService {
  private readonly CACHE_KEY = "orders";
  private readonly CART_CACHE_KEY = "cart";
  private readonly CACHE_TTL_CUSTOMER_LIST = 300;
  private readonly CACHE_TTL_DASHBOARD = 300;

  constructor(
    private readonly orderRepo: IOrderRepository,
    private readonly cartRepo: ICartRepository,
    // Giữ để các giai đoạn sau dùng (hồ sơ khách trong email/phiếu giao)
    protected readonly userRepo: IUserRepository,
    private readonly activityLogService: IActivityLogService,
    private readonly notifications: INotificationService,
    private readonly pricingService: IOrderPricingService,
    private readonly couponService: ICouponService,
    private readonly vnpayService: IVnpayService,
    private readonly zalopayService: IZalopayService,
  ) {}

  // ═══════════════════════════════════════════════════════════════════════════
  // Xem trước đơn (tạm tính, phí giao, phụ thu, mã giảm giá)
  // ═══════════════════════════════════════════════════════════════════════════
  async preview(userId: string, dto: PreviewOrderDto): Promise<OrderPreview> {
    const cart = await this.cartRepo.findByUserId(userId);
    if (!cart || cart.items.length === 0) throw new AppError("Giỏ hàng của bạn đang trống", 400);

    const { couponEntity: _coupon, ...result } = await this.pricingService.calculate(cart.items, {
      userId,
      paymentMethod: dto.paymentMethod,
      provinceCode: dto.provinceCode,
      districtCode: dto.districtCode,
      deliveryDate: dto.deliveryDate,
      deliverySlot: dto.deliverySlot,
      couponCode: dto.couponCode,
    });
    void _coupon;
    return result;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Đặt hàng (một đường duy nhất cho COD / chuyển khoản / VNPay / ZaloPay)
  // ═══════════════════════════════════════════════════════════════════════════
  async checkout(userId: string, dto: CheckoutDto, ipAddress: string): Promise<CheckoutResult> {
    const idempotencyKey = dto.idempotencyKey ?? null;

    // 0. Cùng khoá → trả lại đơn đã tạo, không tạo đơn thứ hai
    if (idempotencyKey) {
      const existing = await this.orderRepo.findByIdempotencyKey(userId, idempotencyKey);
      if (existing) return this.reuseExisting(existing, ipAddress);
    }

    // 1. Giỏ hàng + tính tiền (cùng hàm với API xem trước)
    const cart = await this.cartRepo.findByUserId(userId);
    if (!cart || cart.items.length === 0) {
      throw new AppError("Giỏ hàng của bạn đang trống", 400);
    }

    const pricing = await this.pricingService.calculate(cart.items, {
      userId,
      paymentMethod: dto.paymentMethod,
      provinceCode: dto.provinceCode,
      districtCode: dto.districtCode,
      deliveryDate: dto.deliveryDate,
      deliverySlot: dto.deliverySlot,
      couponCode: dto.couponCode,
    });
    if (pricing.errors.length > 0) throw new AppError(pricing.errors.join(". "), 400);
    if (dto.couponCode && !pricing.coupon?.valid) {
      throw new AppError(pricing.coupon?.reason || "Mã giảm giá không hợp lệ", 400);
    }

    const lines: CreateOrderLine[] = pricing.lines.map((l) => ({
      productId: l.productId,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      originalPrice: l.originalPrice,
      campaignItemId: l.campaignItemId,
      productName: l.name,
      productThumbnail: l.thumbnail,
      productSku: l.sku,
    }));

    // Người gửi mặc định là chủ tài khoản
    const profile = await this.userRepo.findById(userId);
    const senderName = dto.senderName || profile?.fullName || null;
    const senderPhone = dto.senderPhone || profile?.phone || null;

    const shippingAddress = [dto.streetDetail, dto.wardName, dto.districtName, dto.provinceName]
      .filter(Boolean)
      .join(", ");

    const online = isOnlineGateway(dto.paymentMethod);
    const expiresAt = online ? new Date(Date.now() + ONLINE_PAYMENT_TTL_MINUTES * 60_000) : null;
    const coupon = pricing.couponEntity;

    // 2. Tạo đơn trong một transaction (giữ suất sale, trừ tồn, mã đơn, lịch sử, payment, coupon, xoá giỏ)
    let created;
    try {
      created = await this.orderRepo.createOrder({
        userId,
        shippingAddress,
        shippingPhone: dto.shippingPhone,
        paymentMethod: dto.paymentMethod,
        name: dto.name,
        note: dto.note,
        status: online ? OrderStatus.PENDING_PAYMENT : OrderStatus.PENDING,
        idempotencyKey,
        items: lines,
        charges: {
          shippingFee: pricing.shippingFee,
          surcharge: pricing.surcharge,
          discountAmount: pricing.discountAmount,
          couponCode: coupon?.code ?? null,
        },
        details: {
          deliveryDate: dateKeyToDate(dto.deliveryDate),
          deliverySlot: dto.deliverySlot,
          senderName,
          senderPhone,
          isAnonymous: dto.isAnonymous,
          cardMessage: dto.cardMessage || null,
          callBeforeDelivery: dto.callBeforeDelivery,
          provinceCode: dto.provinceCode,
          provinceName: dto.provinceName,
          districtCode: dto.districtCode,
          districtName: dto.districtName,
          wardCode: dto.wardCode,
          wardName: dto.wardName,
          streetDetail: dto.streetDetail,
        },
        afterCreate: coupon
          ? (tx, orderId) => this.couponService.redeem(tx, coupon, userId, orderId, pricing.discountAmount)
          : undefined,
        payment: {
          gateway: dto.paymentMethod,
          buildTxnRef: (orderCode) => this.buildTxnRef(dto.paymentMethod, orderCode, 1),
          expiresAt,
        },
        clearCartId: online ? null : cart.id,
        actor: { type: "CUSTOMER", id: userId },
      });
    } catch (error: any) {
      if (error instanceof OutOfStockError) throw new AppError(error.message, 409);
      // Hai request song song cùng khoá → request thứ hai nhận lại đơn của request thứ nhất
      if (error?.code === "P2002" && idempotencyKey) {
        const existing = await this.orderRepo.findByIdempotencyKey(userId, idempotencyKey);
        if (existing) return this.reuseExisting(existing, ipAddress);
      }
      throw error;
    }

    const { order, saleFallbackProductIds } = created;

    // 4. Online: tạo URL cổng thanh toán + hẹn giờ huỷ nếu không trả tiền
    if (online) {
      const payment = order.payments[order.payments.length - 1];
      const paymentUrl = await this.createGatewayUrl(
        dto.paymentMethod as OnlinePaymentGateway,
        payment.txnRef,
        Number(order.totalPrice),
        order.orderCode,
        order.id,
        ipAddress,
      );
      await this.schedulePaymentExpiry(order.id);
      await this.invalidateOrderCaches(userId);
      return { order: OrderResponseDto.from(order), paymentUrl, saleFallbackProductIds, reused: false };
    }

    // 5. COD / chuyển khoản: hậu xử lý không được làm hỏng đơn đã tạo
    await this.afterOrderPlaced(order, "Có đơn hàng mới vừa được đặt");

    return { order: OrderResponseDto.from(order), saleFallbackProductIds, reused: false };
  }

  // Thanh toán lại cho đơn online đang chờ (tạo Payment mới với txnRef mới)
  async retryPayment(orderId: string, userId: string, ipAddress: string) {
    const order = await this.orderRepo.findById(orderId);
    if (!order || order.userId !== userId) throw new AppError("Không tìm thấy đơn hàng", 404);
    if (order.status !== OrderStatus.PENDING_PAYMENT) {
      throw new AppError("Đơn hàng không còn ở trạng thái chờ thanh toán", 400);
    }
    if (!order.paymentMethod || !isOnlineGateway(order.paymentMethod)) {
      throw new AppError("Đơn hàng này không thanh toán qua cổng online", 400);
    }

    const attempt = order.payments.length + 1;
    await this.orderRepo.expirePendingPayments(order.id);
    const payment = await this.orderRepo.createPayment({
      orderId: order.id,
      gateway: order.paymentMethod,
      txnRef: this.buildTxnRef(order.paymentMethod, order.orderCode, attempt),
      amount: Number(order.totalPrice),
      expiresAt: new Date(Date.now() + ONLINE_PAYMENT_TTL_MINUTES * 60_000),
    });

    const paymentUrl = await this.createGatewayUrl(
      order.paymentMethod,
      payment.txnRef,
      Number(order.totalPrice),
      order.orderCode,
      order.id,
      ipAddress,
    );
    await this.schedulePaymentExpiry(order.id);

    const refreshed = (await this.orderRepo.findById(order.id)) as OrderWithRelations;
    return { paymentUrl, order: OrderResponseDto.from(refreshed) };
  }

  // Trạng thái gọn cho trang kết quả (polling) — với đơn online đang chờ, hỏi lại cổng
  // tối đa 1 lần / 5 giây mỗi đơn để bắt trường hợp IPN không tới
  async getStatus(orderId: string, userId: string, role: string): Promise<OrderStatusSnapshot> {
    let order = await this.orderRepo.findById(orderId);
    if (!order || (order.userId !== userId && !this.isStaff(role))) {
      throw new AppError("Không tìm thấy đơn hàng", 404);
    }

    if (order.status === OrderStatus.PENDING_PAYMENT && order.paymentMethod && isOnlineGateway(order.paymentMethod)) {
      const throttleKey = `${this.CACHE_KEY}:gwquery:${order.id}`;
      const recentlyQueried = await getCache<string>(throttleKey);
      if (!recentlyQueried) {
        await setCache(throttleKey, "1", 5, { jitter: false });
        const pending = [...order.payments].reverse().find((p) => p.status === "PENDING");
        if (pending) {
          const result = await this.queryGateway(order.paymentMethod, pending.txnRef, pending.createdAt).catch(() => null);
          if (result?.isPaid) {
            await this.confirmOnlinePayment(order.paymentMethod, pending.txnRef, result.amount, result.gatewayTxnNo, result.raw);
            order = (await this.orderRepo.findById(orderId)) as OrderWithRelations;
          }
        }
      }
    }

    const dto = OrderResponseDto.from(order);
    return {
      id: dto.id,
      orderCode: dto.orderCode,
      status: dto.status,
      paymentStatus: dto.paymentStatus,
      paymentMethod: dto.paymentMethod,
      totalPrice: dto.totalPrice,
      paymentExpiresAt: dto.paymentExpiresAt,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Xác nhận thanh toán online — nguyên tử, idempotent
  // ═══════════════════════════════════════════════════════════════════════════
  async confirmOnlinePayment(
    gateway: OnlinePaymentGateway,
    txnRef: string,
    paidAmount: number | undefined,
    gatewayTxnNo?: string | null,
    rawPayload?: unknown,
  ): Promise<ConfirmPaymentResult> {
    const payment = await this.orderRepo.findPaymentByTxnRef(txnRef);
    if (!payment) return { outcome: "NOT_FOUND" };
    const order = payment.order;

    if (paidAmount !== undefined && Math.round(paidAmount) !== Math.round(Number(payment.amount))) {
      await this.orderRepo.updatePayment(payment.id, { rawPayload: rawPayload as any, status: "FAILED" }).catch(() => null);
      logger.warn(`[Payment] Sai số tiền ${gateway} txnRef=${txnRef}: cổng báo ${paidAmount}, đơn ${payment.amount}`);
      return { outcome: "AMOUNT_MISMATCH", order: OrderResponseDto.from(order) };
    }

    // Chỉ một trong các lời gọi đồng thời (IPN + return URL) đánh dấu được giao dịch
    const won = await this.orderRepo.markPaymentSuccess(payment.id, { gatewayTxnNo, rawPayload });
    if (!won) {
      return { outcome: "ALREADY_CONFIRMED", order: OrderResponseDto.from(order) };
    }

    // Đơn đã bị huỷ (hết hạn) nhưng khách vẫn trả tiền → cần hoàn tiền, không hồi sinh đơn
    if (order.status === OrderStatus.CANCELLED) {
      await this.orderRepo.updatePayment(payment.id, { status: "REFUND_PENDING" });
      await this.orderRepo.updatePaymentStatus(order.id, PaymentStatus.REFUND_PENDING, { paidAt: new Date() });
      await this.orderRepo.addHistory({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: order.status,
        actor: { type: "SYSTEM" },
        reason: `Khách đã thanh toán ${GATEWAY_LABELS[gateway]} sau khi đơn bị huỷ — cần hoàn tiền`,
      });
      await this.notifyAdmin(
        "PAYMENT_REFUND_PENDING",
        `Đơn ${order.orderCode} đã bị huỷ nhưng khách vừa thanh toán ${GATEWAY_LABELS[gateway]} ${Number(payment.amount).toLocaleString("vi-VN")}đ — cần hoàn tiền`,
        { orderId: order.id, orderCode: order.orderCode, amount: Number(payment.amount) },
      );
      await this.invalidateOrderCaches(order.userId);
      const refreshed = (await this.orderRepo.findById(order.id)) as OrderWithRelations;
      return { outcome: "PAID_AFTER_CANCEL", order: OrderResponseDto.from(refreshed) };
    }

    // Chuyển PENDING_PAYMENT → PENDING + đánh dấu đã thanh toán
    let updated: OrderWithRelations;
    try {
      updated = await this.orderRepo.transition(
        order.id,
        [OrderStatus.PENDING_PAYMENT],
        OrderStatus.PENDING,
        { type: "SYSTEM" },
        `Thanh toán ${GATEWAY_LABELS[gateway]} thành công`,
        { paymentStatus: PaymentStatus.PAID, paidAt: new Date() },
      );
    } catch (error) {
      if (error instanceof TransitionConflictError) {
        // Đơn không còn chờ thanh toán (vd. admin đã huỷ cùng lúc) — vẫn ghi nhận tiền đã nhận
        await this.orderRepo.updatePaymentStatus(order.id, PaymentStatus.PAID, { paidAt: new Date() });
        const refreshed = (await this.orderRepo.findById(order.id)) as OrderWithRelations;
        return { outcome: "ALREADY_CONFIRMED", order: OrderResponseDto.from(refreshed) };
      }
      throw error;
    }

    // Xoá khỏi giỏ đúng các sản phẩm thuộc đơn
    try {
      const cart = await this.cartRepo.findByUserId(order.userId);
      if (cart) {
        const productIds = new Set(order.items.map((i) => i.productId));
        for (const item of cart.items as any[]) {
          if (productIds.has(item.product.id)) await this.cartRepo.removeItem(item.id);
        }
      }
    } catch (error: any) {
      logger.warn(`[Payment] Không xoá được giỏ sau thanh toán đơn ${order.id}: ${error.message}`);
    }

    await this.afterOrderPlaced(updated, `Có đơn hàng mới thanh toán ${GATEWAY_LABELS[gateway]} thành công`);

    try {
      getIO().to(`user:${order.userId}`).emit("order:payment_updated", {
        orderId: order.id,
        paymentStatus: "paid",
        status: "pending",
      });
    } catch {
      /* socket không khả dụng */
    }

    return { outcome: "SUCCESS", order: OrderResponseDto.from(updated) };
  }

  async getOrderIdByTxnRef(txnRef: string): Promise<string | null> {
    const payment = await this.orderRepo.findPaymentByTxnRef(txnRef);
    return payment?.orderId ?? null;
  }

  // Return URL báo thất bại → đánh dấu giao dịch FAILED, giữ đơn chờ để khách trả lại
  async markPaymentFailed(txnRef: string, rawPayload?: unknown): Promise<void> {
    const payment = await this.orderRepo.findPaymentByTxnRef(txnRef);
    if (!payment || payment.status !== "PENDING") return;
    await this.orderRepo.updatePayment(payment.id, { status: "FAILED", rawPayload: rawPayload as any });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Hết hạn thanh toán online
  // ═══════════════════════════════════════════════════════════════════════════
  async cancelExpiredOnlinePaymentOrder(orderId: string): Promise<void> {
    const order = await this.orderRepo.findById(orderId);
    if (!order || order.status !== OrderStatus.PENDING_PAYMENT) return;

    // Hỏi lại cổng trước khi huỷ — IPN có thể chưa tới
    if (order.paymentMethod && isOnlineGateway(order.paymentMethod)) {
      for (const payment of [...order.payments].reverse()) {
        if (payment.status !== "PENDING" && payment.status !== "FAILED") continue;
        const result = await this.queryGateway(order.paymentMethod, payment.txnRef, payment.createdAt).catch(() => null);
        if (result?.isPaid) {
          await this.confirmOnlinePayment(order.paymentMethod, payment.txnRef, result.amount, result.gatewayTxnNo, result.raw);
          logger.info(`[PaymentExpiry] Đơn ${order.orderCode} đã được trả tiền (phát hiện khi hỏi cổng) — không huỷ`);
          return;
        }
      }
    }

    // Chỉ huỷ khi thực sự quá hạn (job có thể chạy sớm hơn do retry/sweeper)
    const latest = [...order.payments].reverse().find((p) => p.status === "PENDING");
    const deadline = latest?.expiresAt
      ? new Date(latest.expiresAt.getTime() + (ONLINE_PAYMENT_CANCEL_AFTER_MINUTES - ONLINE_PAYMENT_TTL_MINUTES) * 60_000)
      : new Date(order.createdAt.getTime() + ONLINE_PAYMENT_CANCEL_AFTER_MINUTES * 60_000);
    if (deadline > new Date()) return;

    await this.cancelInternal(order, { type: "SYSTEM" }, `Quá hạn thanh toán ${ONLINE_PAYMENT_TTL_MINUTES} phút`);
  }

  // Phương án dự phòng khi Redis/job hẹn giờ không chạy (Render free ngủ)
  async sweepExpiredOnlinePayments(): Promise<number> {
    const before = new Date(Date.now() - ONLINE_PAYMENT_CANCEL_AFTER_MINUTES * 60_000);
    const expired = await this.orderRepo.findExpiredPendingPaymentOrders(before);
    let count = 0;
    for (const order of expired) {
      try {
        await this.cancelExpiredOnlinePaymentOrder(order.id);
        count++;
      } catch (error: any) {
        logger.error(`[PaymentSweeper] Lỗi xử lý đơn ${order.id}: ${error.message}`);
      }
    }
    return count;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Truy vấn
  // ═══════════════════════════════════════════════════════════════════════════
  async findByUserId(userId: string, query: OrderQuery): Promise<any> {
    const result = await this.orderRepo.findByUserId(userId, query);
    return { ...result, data: OrderResponseDto.fromList(result.data) };
  }

  async findById(orderId: string, userId: string, role = "CUSTOMER"): Promise<OrderResponseDto> {
    const order = await this.orderRepo.findById(orderId);
    if (!order || (order.userId !== userId && !this.isStaff(role))) {
      throw new AppError("Không tìm thấy đơn hàng", 404);
    }
    return new OrderResponseDto(order);
  }

  async findAll(query: OrderQuery): Promise<any> {
    const result = await this.orderRepo.findAll(query);
    return { ...result, data: OrderResponseDto.fromList(result.data) };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Đổi trạng thái / huỷ / ghi nhận thanh toán
  // ═══════════════════════════════════════════════════════════════════════════
  async updateStatus(orderId: string, status: OrderStatus, actor: TransitionActor): Promise<OrderResponseDto> {
    const current = await this.orderRepo.findById(orderId);
    if (!current) throw new AppError("Không tìm thấy đơn hàng", 404);

    if (status === OrderStatus.CANCELLED) {
      throw new AppError("Vui lòng dùng chức năng huỷ đơn (cần lý do)", 400);
    }

    const allowed = ORDER_STATUS_TRANSITIONS[current.status] ?? [];
    if (!allowed.includes(status)) {
      const label = (s: string) => ORDER_STATUS_LABELS[s] ?? s;
      throw new AppError(
        `Không thể chuyển đơn hàng từ "${label(current.status)}" sang "${label(status)}". ` +
          `Bước tiếp theo hợp lệ: ${allowed.length > 0 ? allowed.map(label).join(", ") : "(không có)"}`,
        400,
      );
    }

    // COD hoàn tất = đã thu tiền
    const extra =
      status === OrderStatus.COMPLETED && current.paymentMethod === "cod" && current.paymentStatus === PaymentStatus.UNPAID
        ? { paymentStatus: PaymentStatus.PAID, paidAt: new Date() }
        : {};

    let updated: OrderWithRelations;
    try {
      updated = await this.orderRepo.transition(orderId, [current.status], status, actor, null, extra);
    } catch (error) {
      if (error instanceof TransitionConflictError) throw new AppError(error.message, 409);
      throw error;
    }

    if (extra.paymentStatus) {
      const codPayment = updated.payments.find((p) => p.gateway === "cod" && p.status === "PENDING");
      if (codPayment) await this.orderRepo.markPaymentSuccess(codPayment.id, {});
    }

    if (status === OrderStatus.COMPLETED) {
      await this.orderRepo.incrementSoldCount(orderId).catch((e) => logger.warn(`[Order] incrementSoldCount: ${e.message}`));
      await deleteCacheByPattern("products:list:*").catch(() => null);
    }

    await this.activityLogService.record({
      type: "ORDER_STATUS_CHANGED",
      message: `Đơn ${updated.orderCode}: ${ORDER_STATUS_LABELS[current.status]} → ${ORDER_STATUS_LABELS[status]}`,
      actorId: actor.id ?? null,
      actorType: actor.type,
      entityType: "order",
      entityId: updated.id,
      data: { orderId: updated.id, orderCode: updated.orderCode, from: current.status, to: status },
    });

    await this.afterStatusChanged(updated, status);
    return OrderResponseDto.from(updated);
  }

  async updateInternalNote(orderId: string, note: string | null): Promise<OrderResponseDto> {
    const updated = await this.orderRepo.updateInternalNote(orderId, note?.trim() ? note.trim() : null);
    if (!updated) throw new AppError("Không tìm thấy đơn hàng", 404);
    return OrderResponseDto.from(updated);
  }

  async cancelOrder(orderId: string, userId: string, reason?: string): Promise<OrderResponseDto> {
    const order = await this.orderRepo.findById(orderId);
    if (!order || order.userId !== userId) throw new AppError("Không tìm thấy đơn hàng", 404);
    if (!CUSTOMER_CANCELLABLE.includes(order.status)) {
      throw new AppError("Đơn hàng đã được xử lý, không thể tự huỷ. Vui lòng liên hệ shop.", 400);
    }
    const updated = await this.cancelInternal(order, { type: "CUSTOMER", id: userId }, reason || "Khách hàng huỷ đơn");
    return OrderResponseDto.from(updated);
  }

  async adminCancelOrder(orderId: string, reason: string, actor: TransitionActor): Promise<OrderResponseDto> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new AppError("Không tìm thấy đơn hàng", 404);
    if (!ADMIN_CANCELLABLE.includes(order.status)) {
      throw new AppError(`Không thể huỷ đơn ở trạng thái "${ORDER_STATUS_LABELS[order.status]}"`, 400);
    }
    const updated = await this.cancelInternal(order, actor, reason);
    return OrderResponseDto.from(updated);
  }

  async updatePayment(orderId: string, dto: UpdatePaymentDto, actor: TransitionActor): Promise<OrderResponseDto> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new AppError("Không tìm thấy đơn hàng", 404);

    if (dto.action === "mark_paid") {
      if (order.paymentStatus === PaymentStatus.PAID) throw new AppError("Đơn hàng đã được ghi nhận thanh toán", 400);
      if (order.paymentMethod && isOnlineGateway(order.paymentMethod)) {
        throw new AppError("Đơn thanh toán online được xác nhận tự động qua cổng thanh toán", 400);
      }
      if (order.status === OrderStatus.CANCELLED) throw new AppError("Đơn đã huỷ, không ghi nhận thanh toán", 400);

      await this.orderRepo.updatePaymentStatus(order.id, PaymentStatus.PAID, { paidAt: new Date() });
      const pending = order.payments.find((p) => p.status === "PENDING");
      if (pending) await this.orderRepo.markPaymentSuccess(pending.id, { rawPayload: { note: dto.note ?? null, by: actor.id } });
      await this.orderRepo.addHistory({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: order.status,
        actor,
        reason: `Đã nhận tiền${dto.note ? `: ${dto.note}` : ""}`,
      });
      await this.activityLogService.record({
        type: "PAYMENT_MARKED_PAID",
        message: `Ghi nhận đã thu ${Number(order.totalPrice).toLocaleString("vi-VN")}đ cho đơn ${order.orderCode}${dto.note ? ` — ${dto.note}` : ""}`,
        actorId: actor.id ?? null,
        actorType: actor.type,
        entityType: "order",
        entityId: order.id,
        data: { orderId: order.id, orderCode: order.orderCode, amount: Number(order.totalPrice) },
      });
    } else {
      if (order.paymentStatus !== PaymentStatus.REFUND_PENDING) {
        throw new AppError("Chỉ đánh dấu đã hoàn tiền cho đơn đang chờ hoàn tiền", 400);
      }
      await this.orderRepo.updatePaymentStatus(order.id, PaymentStatus.REFUNDED);
      for (const p of order.payments) {
        if (p.status === "REFUND_PENDING" || p.status === "SUCCESS") {
          await this.orderRepo.updatePayment(p.id, { status: "REFUNDED" });
        }
      }
      await this.orderRepo.addHistory({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: order.status,
        actor,
        reason: `Đã hoàn tiền cho khách${dto.note ? `: ${dto.note}` : ""}`,
      });
      await this.activityLogService.record({
        type: "PAYMENT_REFUNDED",
        message: `Đã hoàn tiền ${Number(order.totalPrice).toLocaleString("vi-VN")}đ cho đơn ${order.orderCode}${dto.note ? ` — ${dto.note}` : ""}`,
        actorId: actor.id ?? null,
        actorType: actor.type,
        entityType: "order",
        entityId: order.id,
        data: { orderId: order.id, orderCode: order.orderCode, amount: Number(order.totalPrice) },
      });
      await this.notifications.sendOrderStatusEmail(order.id, "refunded");
    }

    await this.invalidateOrderCaches(order.userId);
    const refreshed = (await this.orderRepo.findById(order.id)) as OrderWithRelations;
    this.emitToUser(refreshed.userId, "order:payment_updated", {
      orderId: refreshed.id,
      paymentStatus: refreshed.paymentStatus.toLowerCase(),
      status: refreshed.status.toLowerCase(),
    });
    return OrderResponseDto.from(refreshed);
  }

  async updateOrderItemReviewStatus(orderId: string, productId: string, isReview: boolean): Promise<any> {
    const updated = await this.orderRepo.updateOrderItemReviewStatus(orderId, productId, isReview);
    if (!updated) throw new AppError("OrderItem không tồn tại", 404);
    return updated;
  }

  async findAllCustomers(query: any): Promise<any> {
    const cacheKey = `${this.CACHE_KEY}:customers:${JSON.stringify(query)}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return cached;
    const result = await this.orderRepo.findAllCustomers(query);
    await setCache(cacheKey, result, this.CACHE_TTL_CUSTOMER_LIST);
    return result;
  }

  async getCustomerSummary(userId: string) {
    const summary = await this.orderRepo.getCustomerSummary(userId);
    if (!summary) throw new AppError("Không tìm thấy khách hàng", 404);
    return { ...summary, recentOrders: OrderResponseDto.fromList(summary.recentOrders) };
  }

  async getSummary(): Promise<OrderSummary> {
    return this.orderRepo.getSummary();
  }

  async exportCsv(query: OrderQuery): Promise<string> {
    const orders = await this.orderRepo.findForExport(query, EXPORT_LIMIT);
    const header = [
      "Mã đơn", "Ngày đặt", "Trạng thái", "Thanh toán", "Phương thức", "Người nhận", "SĐT nhận", "Địa chỉ",
      "Ngày giao", "Khung giờ", "Người đặt", "SĐT người đặt", "Sản phẩm", "Tạm tính", "Phí giao", "Phụ thu", "Giảm giá", "Mã giảm", "Tổng", "Ghi chú",
    ];
    const rows = orders.map((o) =>
      [
        o.orderCode,
        new Date(o.createdAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
        ORDER_STATUS_LABELS[o.status] ?? o.status,
        o.paymentStatus.toLowerCase(),
        o.paymentMethod ?? "",
        o.name ?? "",
        o.shippingPhone ?? "",
        o.shippingAddress ?? "",
        o.deliveryDate ? new Date(o.deliveryDate).toISOString().slice(0, 10) : "",
        o.deliverySlot ?? "",
        o.senderName ?? o.user?.fullName ?? "",
        o.senderPhone ?? "",
        o.items.map((i) => `${i.productName ?? i.product?.name ?? "SP"} x${i.quantity}`).join("; "),
        Number(o.subtotal),
        Number(o.shippingFee),
        Number(o.surcharge),
        Number(o.discountAmount),
        o.couponCode ?? "",
        Number(o.totalPrice),
        o.note ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
    return "﻿" + [header.map(csvCell).join(","), ...rows].join("\r\n");
  }

  async getDashboardStats(): Promise<DashboardStats> {
    const cacheKey = `${this.CACHE_KEY}:dashboard:stats`;
    const cached = await getCache<DashboardStats>(cacheKey);
    if (cached) return cached;
    const stats = await this.orderRepo.getDashboardStats();
    await setCache(cacheKey, stats, this.CACHE_TTL_DASHBOARD);
    return stats;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Nội bộ
  // ═══════════════════════════════════════════════════════════════════════════
  private isStaff(role?: string) {
    return role === "ADMIN" || role === "STAFF";
  }

  private buildTxnRef(method: string, orderCode: string, attempt: number): string {
    if (method === "zalopay") return this.zalopayService.buildAppTransId(orderCode, attempt);
    // VNPay / COD / bank: mã đơn + số lần thử
    return `${orderCode}-${attempt}`;
  }

  private async createGatewayUrl(
    gateway: OnlinePaymentGateway,
    txnRef: string,
    amount: number,
    orderCode: string,
    orderId: string,
    ipAddress: string,
  ): Promise<string> {
    const orderInfo = `Thanh toan don hang ${orderCode}`;
    if (gateway === "vnpay") {
      return this.vnpayService.createPaymentUrl({ txnRef, amount, orderInfo, ipAddress });
    }
    const { orderUrl } = await this.zalopayService.createOrder({ appTransId: txnRef, orderId, amount, orderInfo });
    return orderUrl;
  }

  private async queryGateway(gateway: OnlinePaymentGateway, txnRef: string, createdAt: Date) {
    if (gateway === "vnpay") {
      const r = await this.vnpayService.queryTransaction(txnRef, createdAt);
      return { isPaid: r.isPaid, amount: r.amount, gatewayTxnNo: r.transactionNo, raw: r.raw };
    }
    const r = await this.zalopayService.queryOrderStatus(txnRef);
    return { isPaid: r.isPaid, amount: r.amount, gatewayTxnNo: r.zpTransId, raw: r.raw };
  }

  private async schedulePaymentExpiry(orderId: string) {
    try {
      await paymentExpiryQueue.add(
        "cancel-expired",
        { orderId },
        {
          delay: ONLINE_PAYMENT_CANCEL_AFTER_MINUTES * 60_000,
          jobId: `payment-expiry:${orderId}:${Date.now()}`,
        },
      );
    } catch (error: any) {
      // Không có Redis → sweeper định kỳ sẽ xử lý
      logger.warn(`[PaymentExpiry] Không đặt được job cho đơn ${orderId}: ${error.message}`);
    }
  }

  private async reuseExisting(existing: OrderWithRelations, ipAddress: string): Promise<CheckoutResult> {
    let paymentUrl: string | undefined;
    if (existing.status === OrderStatus.PENDING_PAYMENT && existing.paymentMethod && isOnlineGateway(existing.paymentMethod)) {
      const pending = [...existing.payments].reverse().find((p) => p.status === "PENDING");
      if (pending) {
        paymentUrl = await this.createGatewayUrl(
          existing.paymentMethod,
          pending.txnRef,
          Number(existing.totalPrice),
          existing.orderCode,
          existing.id,
          ipAddress,
        ).catch(() => undefined);
      }
    }
    return { order: OrderResponseDto.from(existing), paymentUrl, saleFallbackProductIds: [], reused: true };
  }


  private async cancelInternal(order: OrderWithRelations, actor: TransitionActor, reason: string): Promise<OrderWithRelations> {
    const wasPaid = order.paymentStatus === PaymentStatus.PAID;
    let updated: OrderWithRelations;
    try {
      updated = await this.orderRepo.transition(
        order.id,
        [order.status],
        OrderStatus.CANCELLED,
        actor,
        reason,
        wasPaid ? { paymentStatus: PaymentStatus.REFUND_PENDING } : {},
      );
    } catch (error) {
      if (error instanceof TransitionConflictError) throw new AppError(error.message, 409);
      throw error;
    }

    // Hoàn suất flash sale, tồn kho, lượt dùng mã giảm giá; đóng giao dịch đang chờ
    await this.orderRepo.releaseSaleQuota(order.id).catch((e) => logger.warn(`[Order] releaseSaleQuota: ${e.message}`));
    await this.orderRepo.restoreStock(order.id).catch((e) => logger.warn(`[Order] restoreStock: ${e.message}`));
    await this.couponService.release(order.id).catch((e) => logger.warn(`[Order] coupon release: ${e.message}`));
    await deleteCacheByPattern("products:list:*").catch(() => null);
    await this.orderRepo.expirePendingPayments(order.id).catch(() => null);
    if (wasPaid) {
      for (const p of order.payments) {
        if (p.status === "SUCCESS") await this.orderRepo.updatePayment(p.id, { status: "REFUND_PENDING" }).catch(() => null);
      }
    }

    const who = actor.type === "CUSTOMER" ? "Khách hàng" : actor.type === "ADMIN" ? "Nhân viên" : "Hệ thống";
    const message = `${who} đã huỷ đơn ${updated.orderCode}${reason ? ` — ${reason}` : ""}${wasPaid ? " (cần hoàn tiền)" : ""}`;
    await this.notifyAdmin(
      wasPaid ? "PAYMENT_REFUND_PENDING" : "ORDER_CANCELLED",
      message,
      { orderId: updated.id, orderCode: updated.orderCode, totalPrice: Number(updated.totalPrice), reason },
      actor,
    );

    try {
      getIO().to("chat:admin").emit("order:cancelled", {
        orderId: updated.id,
        orderCode: updated.orderCode,
        totalPrice: Number(updated.totalPrice),
        message,
        createdAt: updated.updatedAt,
      });
    } catch {
      /* socket không khả dụng */
    }

    await this.afterStatusChanged(updated, OrderStatus.CANCELLED);
    return updated;
  }

  // Sau khi đổi trạng thái: cache, socket cho khách, email theo trạng thái
  private async afterStatusChanged(order: OrderWithRelations, status: OrderStatus) {
    await this.invalidateOrderCaches(order.userId);
    this.emitToUser(order.userId, "order:status_updated", {
      orderId: order.id,
      orderCode: order.orderCode,
      status: status.toLowerCase(),
      paymentStatus: order.paymentStatus.toLowerCase(),
    });
    const emailStatus = status.toLowerCase();
    if (["processing", "shipping", "completed", "cancelled"].includes(emailStatus)) {
      await this.notifications.sendOrderStatusEmail(order.id, emailStatus as any);
    }
  }

  // Sau khi đơn chính thức được ghi nhận (COD/bank ngay khi tạo; online khi thanh toán xong)
  private async afterOrderPlaced(order: OrderWithRelations, headline: string) {
    const totalPrice = Number(order.totalPrice);
    const message = `${headline}: ${order.orderCode} — ${totalPrice.toLocaleString("vi-VN")}đ`;

    await this.notifyAdmin("ORDER_CREATED", message, {
      orderId: order.id,
      orderCode: order.orderCode,
      totalPrice,
      paymentMethod: order.paymentMethod,
    });

    try {
      getIO().to("chat:admin").emit("order:new", {
        orderId: order.id,
        orderCode: order.orderCode,
        totalPrice,
        message,
        createdAt: order.createdAt,
      });
    } catch (error: any) {
      logger.warn(`[Order] Không bắn được socket cho đơn ${order.id}: ${error.message}`);
    }

    await this.invalidateOrderCaches(order.userId);
    await this.notifications.sendOrderConfirmationEmail(order.id);
  }

  private async notifyAdmin(type: string, message: string, data: Record<string, unknown>, actor: TransitionActor = { type: "SYSTEM" }) {
    await this.activityLogService.record({
      type,
      message,
      data,
      actorId: actor.id ?? null,
      actorType: actor.type,
      entityType: "order",
      entityId: typeof data.orderId === "string" ? data.orderId : null,
    });
  }

  private emitToUser(userId: string, event: string, payload: Record<string, unknown>) {
    try {
      getIO().to(`user:${userId}`).emit(event, payload);
    } catch {
      /* socket không khả dụng */
    }
  }

  private async invalidateOrderCaches(userId: string) {
    await Promise.all([
      deleteCache(`${this.CART_CACHE_KEY}:${userId}`),
      deleteCacheByPattern(`${this.CACHE_KEY}:customers:*`),
      deleteCache(`${this.CACHE_KEY}:dashboard:stats`),
    ]);
  }
}
