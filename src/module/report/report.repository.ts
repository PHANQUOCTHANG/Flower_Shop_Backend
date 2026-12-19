import { PrismaClient, Prisma } from "@prisma/client";

// Báo cáo doanh thu — mọi mốc ngày tính theo giờ Việt Nam; doanh thu = đơn hoàn tất
// chưa hoàn tiền, ghi nhận theo thời điểm hoàn tất (updated_at khi status = completed
// không tin cậy nếu đơn được sửa sau; dùng lịch sử trạng thái là chính xác nhất).

export interface ReportRange {
  from: Date;
  to: Date; // exclusive
}

export interface RevenueTotals {
  revenue: number;
  orders: number; // đơn hoàn tất
  itemsSold: number;
  avgOrderValue: number;
  cancelledOrders: number;
  createdOrders: number; // mọi đơn tạo trong kỳ
  discountTotal: number;
  shippingTotal: number;
}

export interface IReportRepository {
  totals(range: ReportRange): Promise<RevenueTotals>;
  revenueByBucket(range: ReportRange, bucket: "day" | "week" | "month"): Promise<{ bucket: string; revenue: number; orders: number }[]>;
  byPaymentMethod(range: ReportRange): Promise<{ method: string; revenue: number; orders: number }[]>;
  byCategory(range: ReportRange): Promise<{ categoryId: string | null; name: string; revenue: number; quantity: number }[]>;
  topProducts(range: ReportRange, limit: number): Promise<{ productId: string; name: string; thumbnailUrl: string | null; quantity: number; revenue: number }[]>;
  byDeliverySlot(range: ReportRange): Promise<{ slot: string; orders: number }[]>;
  couponUsage(range: ReportRange): Promise<{ code: string; orders: number; discount: number; revenue: number }[]>;
  campaignPerformance(range: ReportRange): Promise<{ campaignId: string; name: string; quantity: number; revenue: number }[]>;
  newCustomers(range: ReportRange): Promise<number>;
}

const COMPLETED_IN_RANGE = (r: ReportRange) => Prisma.sql`
  o.status = 'completed' AND o.payment_status <> 'refunded'
  AND COALESCE(
    (SELECT MIN(h.created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'completed'),
    o.updated_at
  ) >= ${r.from}
  AND COALESCE(
    (SELECT MIN(h.created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'completed'),
    o.updated_at
  ) < ${r.to}
`;

const COMPLETED_AT = Prisma.sql`COALESCE(
  (SELECT MIN(h.created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'completed'),
  o.updated_at
)`;

export class ReportRepository implements IReportRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async totals(range: ReportRange): Promise<RevenueTotals> {
    const [row] = await this.prisma.$queryRaw<
      { revenue: number; orders: number; items_sold: number; discount_total: number; shipping_total: number }[]
    >(Prisma.sql`
      SELECT
        COALESCE(SUM(o.total_price), 0)::float AS revenue,
        COUNT(*)::int AS orders,
        COALESCE(SUM((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id)), 0)::int AS items_sold,
        COALESCE(SUM(o.discount_amount), 0)::float AS discount_total,
        COALESCE(SUM(o.shipping_fee), 0)::float AS shipping_total
      FROM orders o
      WHERE ${COMPLETED_IN_RANGE(range)}
    `);
    const [created] = await this.prisma.$queryRaw<{ created: number; cancelled: number }[]>(Prisma.sql`
      SELECT
        COUNT(*)::int AS created,
        COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
      FROM orders
      WHERE created_at >= ${range.from} AND created_at < ${range.to}
    `);
    return {
      revenue: row?.revenue ?? 0,
      orders: row?.orders ?? 0,
      itemsSold: row?.items_sold ?? 0,
      avgOrderValue: row && row.orders > 0 ? Math.round(row.revenue / row.orders) : 0,
      discountTotal: row?.discount_total ?? 0,
      shippingTotal: row?.shipping_total ?? 0,
      createdOrders: created?.created ?? 0,
      cancelledOrders: created?.cancelled ?? 0,
    };
  }

  async revenueByBucket(range: ReportRange, bucket: "day" | "week" | "month") {
    // TO_CHAR: chữ cố định đặt trong dấu nháy kép (tuần ISO: 2026-W41)
    const fmt = bucket === "day" ? "YYYY-MM-DD" : bucket === "week" ? 'IYYY-"W"IW' : "YYYY-MM";
    const trunc = bucket === "day" ? "day" : bucket === "week" ? "week" : "month";
    return this.prisma.$queryRaw<{ bucket: string; revenue: number; orders: number }[]>(Prisma.sql`
      SELECT
        TO_CHAR(DATE_TRUNC(${trunc}, ${COMPLETED_AT} AT TIME ZONE 'Asia/Ho_Chi_Minh'), ${fmt}) AS bucket,
        COALESCE(SUM(o.total_price), 0)::float AS revenue,
        COUNT(*)::int AS orders
      FROM orders o
      WHERE ${COMPLETED_IN_RANGE(range)}
      GROUP BY 1
      ORDER BY 1
    `);
  }

  async byPaymentMethod(range: ReportRange) {
    return this.prisma.$queryRaw<{ method: string; revenue: number; orders: number }[]>(Prisma.sql`
      SELECT COALESCE(o.payment_method, 'unknown') AS method,
             COALESCE(SUM(o.total_price), 0)::float AS revenue,
             COUNT(*)::int AS orders
      FROM orders o
      WHERE ${COMPLETED_IN_RANGE(range)}
      GROUP BY 1 ORDER BY 2 DESC
    `);
  }

  async byCategory(range: ReportRange) {
    // Mỗi dòng hàng tính cho danh mục đầu tiên của sản phẩm (tránh đếm đôi)
    return this.prisma.$queryRaw<{ categoryId: string | null; name: string; revenue: number; quantity: number }[]>(Prisma.sql`
      SELECT c.id AS "categoryId", COALESCE(c.name, 'Khác') AS name,
             COALESCE(SUM(oi.subtotal), 0)::float AS revenue,
             COALESCE(SUM(oi.quantity), 0)::int AS quantity
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN LATERAL (
        SELECT pc.category_id FROM product_categories pc WHERE pc.product_id = oi.product_id LIMIT 1
      ) pc ON TRUE
      LEFT JOIN categories c ON c.id = pc.category_id
      WHERE ${COMPLETED_IN_RANGE(range)}
      GROUP BY c.id, c.name ORDER BY 3 DESC
    `);
  }

  async topProducts(range: ReportRange, limit: number) {
    return this.prisma.$queryRaw<{ productId: string; name: string; thumbnailUrl: string | null; quantity: number; revenue: number }[]>(Prisma.sql`
      SELECT oi.product_id AS "productId",
             COALESCE(MAX(p.name), MAX(oi.product_name), 'Sản phẩm') AS name,
             MAX(p.thumbnail_url) AS "thumbnailUrl",
             COALESCE(SUM(oi.quantity), 0)::int AS quantity,
             COALESCE(SUM(oi.subtotal), 0)::float AS revenue
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.id = oi.product_id
      WHERE ${COMPLETED_IN_RANGE(range)}
      GROUP BY oi.product_id ORDER BY 4 DESC
      LIMIT ${limit}
    `);
  }

  async byDeliverySlot(range: ReportRange) {
    return this.prisma.$queryRaw<{ slot: string; orders: number }[]>(Prisma.sql`
      SELECT COALESCE(o.delivery_slot, 'unknown') AS slot, COUNT(*)::int AS orders
      FROM orders o
      WHERE ${COMPLETED_IN_RANGE(range)}
      GROUP BY 1 ORDER BY 2 DESC
    `);
  }

  async couponUsage(range: ReportRange) {
    return this.prisma.$queryRaw<{ code: string; orders: number; discount: number; revenue: number }[]>(Prisma.sql`
      SELECT o.coupon_code AS code, COUNT(*)::int AS orders,
             COALESCE(SUM(o.discount_amount), 0)::float AS discount,
             COALESCE(SUM(o.total_price), 0)::float AS revenue
      FROM orders o
      WHERE o.coupon_code IS NOT NULL AND ${COMPLETED_IN_RANGE(range)}
      GROUP BY 1 ORDER BY 2 DESC
    `);
  }

  async campaignPerformance(range: ReportRange) {
    return this.prisma.$queryRaw<{ campaignId: string; name: string; quantity: number; revenue: number }[]>(Prisma.sql`
      SELECT sc.id AS "campaignId", sc.name,
             COALESCE(SUM(oi.quantity), 0)::int AS quantity,
             COALESCE(SUM(oi.subtotal), 0)::float AS revenue
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN sale_campaign_items sci ON sci.id = oi.campaign_item_id
      JOIN sale_campaigns sc ON sc.id = sci.campaign_id
      WHERE ${COMPLETED_IN_RANGE(range)}
      GROUP BY sc.id, sc.name ORDER BY 4 DESC
    `);
  }

  // Khách có đơn ĐẦU TIÊN (không tính đơn huỷ) trong kỳ
  async newCustomers(range: ReportRange): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS count FROM (
        SELECT user_id, MIN(created_at) AS first_order
        FROM orders WHERE status <> 'cancelled'
        GROUP BY user_id
      ) f
      WHERE f.first_order >= ${range.from} AND f.first_order < ${range.to}
    `);
    return row?.count ?? 0;
  }
}
