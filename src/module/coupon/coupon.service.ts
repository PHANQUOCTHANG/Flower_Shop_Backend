import { Prisma, PrismaClient, Coupon, OrderStatus } from "@prisma/client";
import AppError from "@/utils/appError";
import { CreateCouponDto, UpdateCouponDto } from "./coupon.request";
import { IActivityLogService } from "@/module/activity-log/activity-log.service";
import { Actor } from "@/utils/actor";

export interface CouponEvaluation {
  valid: boolean;
  reason?: string;
  coupon?: Coupon;
  // Số tiền giảm đã tính (đã trừ trần, không vượt tạm tính/phí ship)
  discount: number;
  // FREE_SHIPPING: giảm = phí ship
  freeShipping: boolean;
}

export interface CouponContext {
  userId: string;
  subtotal: number;
  // Tạm tính của các dòng KHÔNG đang sale (dùng khi excludeSaleItems)
  nonSaleSubtotal: number;
  shippingFee: number;
}

type Tx = Prisma.TransactionClient;

export interface ICouponService {
  list(query: { page?: number; limit?: number; search?: string; status?: "active" | "inactive" | "expired" }): Promise<any>;
  create(dto: CreateCouponDto, actor?: Actor): Promise<Coupon>;
  update(id: string, dto: UpdateCouponDto, actor?: Actor): Promise<Coupon>;
  remove(id: string, actor?: Actor): Promise<void>;
  // Kiểm tra mã cho preview / checkout (chưa ghi nhận lượt dùng)
  evaluate(code: string | undefined, ctx: CouponContext): Promise<CouponEvaluation>;
  // Ghi nhận lượt dùng trong transaction tạo đơn — tăng usedCount có điều kiện
  redeem(tx: Tx, coupon: Coupon, userId: string, orderId: string, amount: number): Promise<void>;
  // Hoàn lượt khi đơn bị huỷ
  release(orderId: string): Promise<void>;
}

export class CouponService implements ICouponService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly activityLog?: IActivityLogService,
  ) {}

  private async audit(message: string, entityId: string, actor?: Actor) {
    await this.activityLog?.record({
      type: "COUPON_CHANGED",
      message,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "coupon",
      entityId,
    });
  }

  async list(query: { page?: number; limit?: number; search?: string; status?: "active" | "inactive" | "expired" }) {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(query.limit ?? 20, 100);
    const now = new Date();
    const where: Prisma.CouponWhereInput = {
      ...(query.search && { code: { contains: query.search.toUpperCase() } }),
      ...(query.status === "active" && { isActive: true, endDate: { gte: now } }),
      ...(query.status === "inactive" && { isActive: false }),
      ...(query.status === "expired" && { endDate: { lt: now } }),
    };
    const [data, total] = await Promise.all([
      this.prisma.coupon.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: { _count: { select: { redemptions: { where: { releasedAt: null } } } } },
      }),
      this.prisma.coupon.count({ where }),
    ]);
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async create(dto: CreateCouponDto, actor?: Actor): Promise<Coupon> {
    const existing = await this.prisma.coupon.findUnique({ where: { code: dto.code } });
    if (existing) throw new AppError("Mã giảm giá đã tồn tại", 409);
    const coupon = await this.prisma.coupon.create({
      data: {
        ...dto,
        description: dto.description ?? null,
        maxDiscount: dto.maxDiscount ?? null,
        minOrderValue: dto.minOrderValue ?? null,
        usageLimit: dto.usageLimit ?? null,
      },
    });
    await this.audit(`Tạo mã giảm giá ${coupon.code}`, coupon.id, actor);
    return coupon;
  }

  async update(id: string, dto: UpdateCouponDto, actor?: Actor): Promise<Coupon> {
    const existing = await this.prisma.coupon.findUnique({ where: { id } });
    if (!existing) throw new AppError("Không tìm thấy mã giảm giá", 404);
    if (dto.code && dto.code !== existing.code) {
      const clash = await this.prisma.coupon.findUnique({ where: { code: dto.code } });
      if (clash) throw new AppError("Mã giảm giá đã tồn tại", 409);
    }
    const start = dto.startDate ?? existing.startDate;
    const end = dto.endDate ?? existing.endDate;
    if (end <= start) throw new AppError("Ngày kết thúc phải sau ngày bắt đầu", 400);
    const updated = await this.prisma.coupon.update({ where: { id }, data: dto });
    await this.audit(`Sửa mã giảm giá ${updated.code}`, id, actor);
    return updated;
  }

  async remove(id: string, actor?: Actor): Promise<void> {
    const existing = await this.prisma.coupon.findUnique({ where: { id } });
    if (!existing) throw new AppError("Không tìm thấy mã giảm giá", 404);
    const used = await this.prisma.couponRedemption.count({ where: { couponId: id } });
    if (used > 0) {
      // Đã có đơn dùng mã → chỉ vô hiệu hoá để giữ lịch sử
      await this.prisma.coupon.update({ where: { id }, data: { isActive: false } });
      await this.audit(`Vô hiệu hoá mã giảm giá ${existing.code} (đã có ${used} lượt dùng)`, id, actor);
      return;
    }
    await this.prisma.coupon.delete({ where: { id } });
    await this.audit(`Xoá mã giảm giá ${existing.code}`, id, actor);
  }

  async evaluate(code: string | undefined, ctx: CouponContext): Promise<CouponEvaluation> {
    const none: CouponEvaluation = { valid: false, discount: 0, freeShipping: false };
    if (!code) return none;

    const coupon = await this.prisma.coupon.findUnique({ where: { code: code.trim().toUpperCase() } });
    if (!coupon || !coupon.isActive) return { ...none, reason: "Mã giảm giá không tồn tại hoặc đã bị tắt" };

    const now = new Date();
    if (now < coupon.startDate) return { ...none, reason: "Mã giảm giá chưa đến thời gian áp dụng" };
    if (now > coupon.endDate) return { ...none, reason: "Mã giảm giá đã hết hạn" };
    if (coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit) {
      return { ...none, reason: "Mã giảm giá đã hết lượt sử dụng" };
    }

    const base = coupon.excludeSaleItems ? ctx.nonSaleSubtotal : ctx.subtotal;
    if (coupon.minOrderValue != null && base < Number(coupon.minOrderValue)) {
      return {
        ...none,
        reason: `Đơn hàng cần tối thiểu ${Number(coupon.minOrderValue).toLocaleString("vi-VN")}đ${coupon.excludeSaleItems ? " (không tính sản phẩm đang sale)" : ""} để dùng mã này`,
      };
    }

    const userUses = await this.prisma.couponRedemption.count({
      where: { couponId: coupon.id, userId: ctx.userId, releasedAt: null },
    });
    if (userUses >= coupon.perUserLimit) return { ...none, reason: "Bạn đã dùng hết lượt cho mã này" };

    if (coupon.firstOrderOnly) {
      const previousOrders = await this.prisma.order.count({
        where: { userId: ctx.userId, status: { not: OrderStatus.CANCELLED } },
      });
      if (previousOrders > 0) return { ...none, reason: "Mã chỉ áp dụng cho đơn hàng đầu tiên" };
    }

    let discount = 0;
    let freeShipping = false;
    switch (coupon.type) {
      case "PERCENTAGE":
        discount = (base * Number(coupon.value)) / 100;
        if (coupon.maxDiscount != null) discount = Math.min(discount, Number(coupon.maxDiscount));
        break;
      case "FIXED_AMOUNT":
        discount = Number(coupon.value);
        break;
      case "FREE_SHIPPING":
        discount = ctx.shippingFee;
        freeShipping = true;
        break;
    }
    discount = Math.max(0, Math.min(Math.round(discount), base + ctx.shippingFee));
    if (discount === 0 && !freeShipping) return { ...none, reason: "Mã không giảm được cho đơn này" };

    return { valid: true, coupon, discount, freeShipping };
  }

  async redeem(tx: Tx, coupon: Coupon, userId: string, orderId: string, amount: number): Promise<void> {
    // Tăng lượt dùng có điều kiện — hai khách dùng lượt cuối cùng lúc thì chỉ một người được
    const claimed = await tx.coupon.updateMany({
      where: {
        id: coupon.id,
        isActive: true,
        ...(coupon.usageLimit != null ? { usedCount: { lt: coupon.usageLimit } } : {}),
      },
      data: { usedCount: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new AppError("Mã giảm giá vừa hết lượt sử dụng, vui lòng bỏ mã và đặt lại", 409);

    const userUses = await tx.couponRedemption.count({ where: { couponId: coupon.id, userId, releasedAt: null } });
    if (userUses >= coupon.perUserLimit) throw new AppError("Bạn đã dùng hết lượt cho mã này", 409);

    await tx.couponRedemption.create({ data: { couponId: coupon.id, userId, orderId, amount } });
  }

  async release(orderId: string): Promise<void> {
    const redemption = await this.prisma.couponRedemption.findUnique({ where: { orderId } });
    if (!redemption || redemption.releasedAt) return;
    await this.prisma.$transaction([
      this.prisma.couponRedemption.update({ where: { id: redemption.id }, data: { releasedAt: new Date() } }),
      this.prisma.coupon.updateMany({
        where: { id: redemption.couponId, usedCount: { gt: 0 } },
        data: { usedCount: { decrement: 1 } },
      }),
    ]);
  }
}
