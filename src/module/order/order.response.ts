// Ánh xạ DTO đơn hàng — hợp đồng với frontend: status/paymentStatus ở dạng chữ thường
// (giống giá trị DB) dù Prisma enum ở tầng JS là UPPERCASE.

const lower = (value: unknown): string =>
  typeof value === "string" ? value.toLowerCase() : String(value ?? "");

export class PaymentResponseDto {
  id: string;
  gateway: string;
  txnRef: string;
  gatewayTxnNo: string | null;
  amount: number;
  status: string; // PENDING | SUCCESS | FAILED | EXPIRED | REFUND_PENDING | REFUNDED
  paidAt: string | null;
  expiresAt: string | null;
  createdAt: string;

  constructor(payment: any) {
    this.id = payment.id;
    this.gateway = payment.gateway;
    this.txnRef = payment.txnRef;
    this.gatewayTxnNo = payment.gatewayTxnNo ?? null;
    this.amount = Number(payment.amount);
    this.status = payment.status;
    this.paidAt = payment.paidAt ? new Date(payment.paidAt).toISOString() : null;
    this.expiresAt = payment.expiresAt ? new Date(payment.expiresAt).toISOString() : null;
    this.createdAt = new Date(payment.createdAt).toISOString();
  }
}

export class OrderHistoryResponseDto {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  actorType: string;
  reason: string | null;
  createdAt: string;

  constructor(entry: any) {
    this.id = entry.id;
    this.fromStatus = entry.fromStatus ? lower(entry.fromStatus) : null;
    this.toStatus = lower(entry.toStatus);
    this.actorType = entry.actorType;
    this.reason = entry.reason ?? null;
    this.createdAt = new Date(entry.createdAt).toISOString();
  }
}

export class OrderResponseDto {
  id: string;
  orderCode: string;
  totalPrice: number;
  status: string;
  name: string | null;
  shippingAddress: string | null;
  shippingPhone: string | null;
  paymentMethod: string | null;
  paymentStatus: string;
  paidAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  // Hạn thanh toán online (nếu đang chờ)
  paymentExpiresAt: string | null;

  items: OrderItemDetailDto[];
  payments?: PaymentResponseDto[];
  history?: OrderHistoryResponseDto[];
  user?: UserBriefDto;

  constructor(order: any) {
    this.id = order.id;
    this.orderCode = order.orderCode;
    this.totalPrice = Number(order.totalPrice);
    this.status = lower(order.status);
    this.name = order.name ?? null;
    this.shippingAddress = order.shippingAddress ?? null;
    this.shippingPhone = order.shippingPhone ?? null;
    this.paymentMethod = order.paymentMethod ?? null;
    this.paymentStatus = lower(order.paymentStatus);
    this.paidAt = order.paidAt ? new Date(order.paidAt).toISOString() : null;
    this.cancelledAt = order.cancelledAt ? new Date(order.cancelledAt).toISOString() : null;
    this.cancelReason = order.cancelReason ?? null;
    this.note = order.note ?? null;
    this.createdAt = new Date(order.createdAt).toISOString();
    this.updatedAt = new Date(order.updatedAt).toISOString();

    this.items = order.items ? order.items.map((item: any) => new OrderItemDetailDto(item)) : [];

    if (order.payments) {
      this.payments = order.payments.map((p: any) => new PaymentResponseDto(p));
      const pending = [...order.payments]
        .reverse()
        .find((p: any) => p.status === "PENDING" && p.expiresAt);
      this.paymentExpiresAt = pending ? new Date(pending.expiresAt).toISOString() : null;
    } else {
      this.paymentExpiresAt = null;
    }

    if (order.history) {
      this.history = order.history.map((h: any) => new OrderHistoryResponseDto(h));
    }

    if (order.user) {
      this.user = {
        id: order.user.id,
        fullName: order.user.fullName,
        email: order.user.email,
        phone: order.user.phone ?? null,
      };
    }
  }

  static from(order: any) {
    return new OrderResponseDto(order);
  }

  static fromList(orders: any[]) {
    return orders.map((order) => new OrderResponseDto(order));
  }
}

// DTO chi tiết item
export class OrderItemDetailDto {
  id: string;
  productId: string;
  productName: string;
  thumbnail: string | null;
  productSlug: string;
  quantity: number;
  price: number;
  subtotal: number;
  isReview: boolean;

  constructor(item: any) {
    this.id = item.id;
    this.productId = item.productId;
    // Ưu tiên snapshot lúc mua — đổi tên/ảnh sản phẩm sau đó không làm lệch lịch sử đơn
    this.productName = item.productName || item.product?.name || "Sản phẩm không còn tồn tại";
    this.thumbnail = item.productThumbnail || item.product?.thumbnailUrl || null;
    this.productSlug = item.product?.slug || "";
    this.quantity = item.quantity;
    this.price = Number(item.price);
    this.subtotal = Number(item.subtotal);
    this.isReview = item.isReview;
  }
}

interface UserBriefDto {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
}
