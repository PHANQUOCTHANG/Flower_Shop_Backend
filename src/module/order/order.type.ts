import { BaseQuery } from "@/utils/query";
import { normalizeQuery } from "@/utils/query";

import { OrderStatus, PaymentStatus } from "@prisma/client";

// Các cổng thanh toán online hỗ trợ luồng PENDING_PAYMENT → xác nhận qua callback/IPN
export type OnlinePaymentGateway = "vnpay" | "zalopay";
export const ONLINE_GATEWAYS: OnlinePaymentGateway[] = ["vnpay", "zalopay"];
export const isOnlineGateway = (method: string): method is OnlinePaymentGateway =>
  ONLINE_GATEWAYS.includes(method as OnlinePaymentGateway);

// Thời hạn khách phải hoàn tất thanh toán online
export const ONLINE_PAYMENT_TTL_MINUTES = 15;
// Job huỷ chạy trễ hơn hạn cổng 5 phút để IPN đến muộn vẫn kịp
export const ONLINE_PAYMENT_CANCEL_AFTER_MINUTES = 20;

// Kiểu query cho filter/sort đơn hàng
export interface OrderQuery extends BaseQuery {
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  paymentMethod?: string;
  dateFrom?: string;
  dateTo?: string;
  // Lọc theo ngày giao (YYYY-MM-DD) và theo khách hàng
  deliveryDate?: string;
  userId?: string;
}

const first = (value: unknown): string | undefined => {
  if (Array.isArray(value)) value = value[0];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
};

const toEnum = <T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined => {
  if (!value) return undefined;
  const upper = value.toUpperCase() as T;
  return allowed.includes(upper) ? upper : undefined;
};

const PAYMENT_METHODS = ["cod", "bank", "vnpay", "zalopay"];

export const normalizeQueryOrder = (query: any): OrderQuery => {
  const method = first(query.paymentMethod)?.toLowerCase();
  return {
    ...normalizeQuery(query),
    status: toEnum(first(query.status), Object.values(OrderStatus)),
    paymentStatus: toEnum(first(query.paymentStatus), Object.values(PaymentStatus)),
    paymentMethod: method && PAYMENT_METHODS.includes(method) ? method : undefined,
    dateFrom: first(query.dateFrom),
    dateTo: first(query.dateTo),
    deliveryDate: /^\d{4}-\d{2}-\d{2}$/.test(first(query.deliveryDate) ?? "") ? first(query.deliveryDate) : undefined,
    userId: first(query.userId),
  };
};
