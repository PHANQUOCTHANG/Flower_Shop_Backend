import AppError from "@/utils/appError";
import { IReportRepository, ReportRange, RevenueTotals } from "./report.repository";
import { getCache, setCache } from "@/utils/cache";
import { isValidDateKey, vnDayRange, addDaysToDateKey, diffDays, toVnParts } from "@/utils/vnTime";

export interface ReportOverview {
  range: { from: string; to: string; days: number };
  totals: RevenueTotals & { newCustomers: number; cancelRate: number };
  previous: RevenueTotals & { newCustomers: number };
  series: { bucket: string; revenue: number; orders: number }[];
  bucket: "day" | "week" | "month";
  byPaymentMethod: { method: string; revenue: number; orders: number }[];
  byCategory: { categoryId: string | null; name: string; revenue: number; quantity: number }[];
  topProducts: { productId: string; name: string; thumbnailUrl: string | null; quantity: number; revenue: number }[];
  byDeliverySlot: { slot: string; orders: number }[];
  coupons: { code: string; orders: number; discount: number; revenue: number }[];
  campaigns: { campaignId: string; name: string; quantity: number; revenue: number }[];
}

export interface IReportService {
  overview(fromKey?: string, toKey?: string): Promise<ReportOverview>;
  exportCsv(fromKey?: string, toKey?: string): Promise<string>;
}

export class ReportService implements IReportService {
  constructor(private readonly repo: IReportRepository) {}

  // from/to là ngày theo giờ VN (YYYY-MM-DD), bao gồm cả hai đầu
  private resolveRange(fromKey?: string, toKey?: string): { range: ReportRange; fromKey: string; toKey: string; days: number } {
    const today = toVnParts().dateKey;
    const to = toKey && isValidDateKey(toKey) ? toKey : today;
    const from = fromKey && isValidDateKey(fromKey) ? fromKey : addDaysToDateKey(to, -29);
    const days = diffDays(from, to) + 1;
    if (days < 1) throw new AppError("Khoảng thời gian không hợp lệ", 400);
    if (days > 366) throw new AppError("Khoảng thời gian tối đa 1 năm", 400);
    return {
      range: { from: vnDayRange(from).start, to: vnDayRange(to).end },
      fromKey: from,
      toKey: to,
      days,
    };
  }

  async overview(fromKey?: string, toKey?: string): Promise<ReportOverview> {
    const { range, fromKey: f, toKey: t, days } = this.resolveRange(fromKey, toKey);
    const cacheKey = `reports:overview:${f}:${t}`;
    const cached = await getCache<ReportOverview>(cacheKey);
    if (cached) return cached;

    // Kỳ trước có cùng độ dài, kết thúc ngay trước kỳ này
    const prevTo = addDaysToDateKey(f, -1);
    const prevFrom = addDaysToDateKey(prevTo, -(days - 1));
    const prevRange: ReportRange = { from: vnDayRange(prevFrom).start, to: vnDayRange(prevTo).end };

    const bucket: "day" | "week" | "month" = days <= 45 ? "day" : days <= 180 ? "week" : "month";

    const [totals, prevTotals, newCustomers, prevNewCustomers, series, byPaymentMethod, byCategory, topProducts, byDeliverySlot, coupons, campaigns] =
      await Promise.all([
        this.repo.totals(range),
        this.repo.totals(prevRange),
        this.repo.newCustomers(range),
        this.repo.newCustomers(prevRange),
        this.repo.revenueByBucket(range, bucket),
        this.repo.byPaymentMethod(range),
        this.repo.byCategory(range),
        this.repo.topProducts(range, 10),
        this.repo.byDeliverySlot(range),
        this.repo.couponUsage(range),
        this.repo.campaignPerformance(range),
      ]);

    const result: ReportOverview = {
      range: { from: f, to: t, days },
      totals: {
        ...totals,
        newCustomers,
        cancelRate: totals.createdOrders > 0 ? Math.round((totals.cancelledOrders / totals.createdOrders) * 1000) / 10 : 0,
      },
      previous: { ...prevTotals, newCustomers: prevNewCustomers },
      series,
      bucket,
      byPaymentMethod,
      byCategory,
      topProducts,
      byDeliverySlot,
      coupons,
      campaigns,
    };

    // Kỳ đang chạy (gồm hôm nay) cache ngắn; kỳ đã khép lại cache lâu hơn
    const includesToday = t >= toVnParts().dateKey;
    await setCache(cacheKey, result, includesToday ? 120 : 3600);
    return result;
  }

  async exportCsv(fromKey?: string, toKey?: string): Promise<string> {
    const data = await this.overview(fromKey, toKey);
    const lines: string[] = [];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    lines.push(["Kỳ", `${data.range.from} → ${data.range.to}`].map(esc).join(","));
    lines.push("");
    lines.push(["Ngày", "Doanh thu", "Số đơn hoàn tất"].map(esc).join(","));
    for (const s of data.series) lines.push([s.bucket, Math.round(s.revenue), s.orders].map(esc).join(","));
    lines.push("");
    lines.push(["Sản phẩm", "Số lượng", "Doanh thu"].map(esc).join(","));
    for (const p of data.topProducts) lines.push([p.name, p.quantity, Math.round(p.revenue)].map(esc).join(","));
    lines.push("");
    lines.push(["Danh mục", "Số lượng", "Doanh thu"].map(esc).join(","));
    for (const c of data.byCategory) lines.push([c.name, c.quantity, Math.round(c.revenue)].map(esc).join(","));
    lines.push("");
    lines.push(["Phương thức", "Số đơn", "Doanh thu"].map(esc).join(","));
    for (const m of data.byPaymentMethod) lines.push([m.method, m.orders, Math.round(m.revenue)].map(esc).join(","));
    // BOM để Excel đọc đúng UTF-8
    return "﻿" + lines.join("\r\n");
  }
}
