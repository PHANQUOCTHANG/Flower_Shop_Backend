import AppError from "@/utils/appError";
import { ISalePricingService } from "@/module/campaign/sale-pricing.service";
import { IShippingService } from "@/module/shipping/shipping.service";
import { IDeliveryService } from "@/module/delivery/delivery.service";
import { ICouponService } from "@/module/coupon/coupon.service";
import { Coupon } from "@prisma/client";

// Dòng giỏ hàng đầu vào (từ CartRepository.findByUserId)
export interface CartLineInput {
  productId: string;
  quantity: number;
  product: {
    id: string;
    name: string;
    price: unknown;
    sku: string | null;
    thumbnailUrl: string | null;
    status: string;
    deletedAt: Date | null;
    isAvailable: boolean;
    stockQuantity: number | null;
  };
}

export interface PricingContext {
  userId: string;
  paymentMethod: string;
  provinceCode?: string | null;
  districtCode?: string | null;
  deliveryDate?: string;
  deliverySlot?: string;
  couponCode?: string;
}

export interface PricedLine {
  productId: string;
  name: string;
  sku: string | null;
  thumbnail: string | null;
  quantity: number;
  unitPrice: number;
  originalPrice: number;
  lineTotal: number;
  isSale: boolean;
  campaignItemId: string | null;
  available: boolean;
  unavailableReason?: string;
  // Số lượng tối đa còn mua được (null = không giới hạn)
  maxQuantity: number | null;
}

export interface PricingResult {
  lines: PricedLine[];
  subtotal: number;
  shippingFee: number;
  surcharge: number;
  discountAmount: number;
  total: number;
  shipping: { supported: boolean; isFree: boolean; zoneLabel?: string; reason?: string };
  delivery: { ok: boolean; reason?: string; slotLabel?: string; peakLabel?: string };
  coupon: { code: string; valid: boolean; reason?: string; freeShipping: boolean } | null;
  couponEntity: Coupon | null;
  // Cảnh báo không chặn đặt hàng (vd. hết suất sale → giá gốc)
  warnings: string[];
  // Lỗi chặn đặt hàng (sản phẩm hết, địa chỉ chưa hỗ trợ, khung giờ không còn)
  errors: string[];
}

export interface IOrderPricingService {
  // Một hàm duy nhất cho cả xem trước và tạo đơn — số khách thấy luôn bằng số ghi vào đơn
  calculate(lines: CartLineInput[], ctx: PricingContext): Promise<PricingResult>;
}

export class OrderPricingService implements IOrderPricingService {
  constructor(
    private readonly salePricing: ISalePricingService,
    private readonly shippingService: IShippingService,
    private readonly deliveryService: IDeliveryService,
    private readonly couponService: ICouponService,
  ) {}

  async calculate(cartLines: CartLineInput[], ctx: PricingContext): Promise<PricingResult> {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (cartLines.length === 0) {
      throw new AppError("Giỏ hàng của bạn đang trống", 400);
    }

    // 1. Giá từng dòng (sale theo chiến dịch đang chạy)
    const saleMap = await this.salePricing.getActiveSaleMap();
    const lines: PricedLine[] = cartLines.map((line) => {
      const p = line.product;
      const originalPrice = Number(p.price);
      const sale = saleMap.get(p.id);
      const isSale = !!sale && sale.salePrice < originalPrice;
      const unitPrice = isSale ? sale!.salePrice : originalPrice;

      let available = true;
      let unavailableReason: string | undefined;
      if (p.deletedAt || p.status !== "active") {
        available = false;
        unavailableReason = "Sản phẩm đã ngừng bán";
      } else if (!p.isAvailable) {
        available = false;
        unavailableReason = "Sản phẩm tạm hết hàng";
      } else if (p.stockQuantity != null && p.stockQuantity < line.quantity) {
        available = false;
        unavailableReason = p.stockQuantity <= 0 ? "Sản phẩm vừa hết hàng" : `Chỉ còn ${p.stockQuantity} sản phẩm`;
      }
      if (!available) errors.push(`${p.name}: ${unavailableReason}`);

      const saleRemaining = sale?.remaining;
      if (isSale && saleRemaining != null && saleRemaining < line.quantity) {
        warnings.push(`${p.name}: chỉ còn ${saleRemaining} suất giá sale, phần vượt sẽ tính giá gốc`);
      }

      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        thumbnail: p.thumbnailUrl,
        quantity: line.quantity,
        unitPrice,
        originalPrice,
        lineTotal: unitPrice * line.quantity,
        isSale,
        campaignItemId: isSale ? sale!.campaignItemId : null,
        available,
        unavailableReason,
        maxQuantity: p.stockQuantity,
      };
    });

    const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    const nonSaleSubtotal = lines.filter((l) => !l.isSale).reduce((sum, l) => sum + l.lineTotal, 0);

    // 2. Ngày / khung giờ giao
    const delivery = await this.deliveryService.validateSelection(ctx.deliveryDate, ctx.deliverySlot);
    if (!delivery.ok && delivery.reason) errors.push(delivery.reason);

    // 3. Phí giao hàng theo vùng
    const shipping = await this.shippingService.quote({
      provinceCode: ctx.provinceCode,
      districtCode: ctx.districtCode,
      subtotal,
      isExpress: !!delivery.slot?.isExpress,
    });
    if (!shipping.supported && shipping.reason) errors.push(shipping.reason);
    const shippingFee = shipping.supported ? shipping.fee : 0;

    // 4. Phụ thu khung giờ + ngày lễ
    const surcharge = Math.round(
      delivery.slotSurcharge + delivery.peakAmount + (subtotal * delivery.peakPercent) / 100,
    );

    // 5. Mã giảm giá (áp trên tạm tính sau giá sale; có thể loại dòng đang sale)
    let coupon: PricingResult["coupon"] = null;
    let couponEntity: Coupon | null = null;
    let discountAmount = 0;
    if (ctx.couponCode) {
      const evaluation = await this.couponService.evaluate(ctx.couponCode, {
        userId: ctx.userId,
        subtotal,
        nonSaleSubtotal,
        shippingFee,
      });
      coupon = {
        code: ctx.couponCode.trim().toUpperCase(),
        valid: evaluation.valid,
        reason: evaluation.reason,
        freeShipping: evaluation.freeShipping,
      };
      if (evaluation.valid && evaluation.coupon) {
        couponEntity = evaluation.coupon;
        discountAmount = evaluation.discount;
      }
    }

    const total = Math.max(0, Math.round(subtotal + shippingFee + surcharge - discountAmount));

    return {
      lines,
      subtotal,
      shippingFee,
      surcharge,
      discountAmount,
      total,
      shipping: { supported: shipping.supported, isFree: shipping.isFree, zoneLabel: shipping.zoneLabel, reason: shipping.reason },
      delivery: { ok: delivery.ok, reason: delivery.reason, slotLabel: delivery.slot?.label, peakLabel: delivery.peakLabel },
      coupon,
      couponEntity,
      warnings,
      errors,
    };
  }
}
