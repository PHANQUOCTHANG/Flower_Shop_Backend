import { ICampaignRepository } from "./campaign.repository";
import { getCache, setCache, CACHE_NULL, isCacheNull } from "@/utils/cache";

export interface ActiveSaleInfo {
  campaignId: string;
  campaignItemId: string;
  salePrice: number;
  endsAt: string;
  // Số suất còn lại (null = không giới hạn)
  remaining: number | null;
}

// Trường thêm vào mọi DTO sản phẩm khi đang có chiến dịch
export interface SaleDecoration {
  salePrice: number | null;
  campaignEndsAt: string | null;
  saleRemaining: number | null;
}

export interface ISalePricingService {
  getActiveSaleMap(): Promise<Map<string, ActiveSaleInfo>>;
  // Gắn salePrice/campaignEndsAt/saleRemaining vào danh sách sản phẩm (không lưu vào cache sản phẩm)
  decorate<T extends { id: string; price: number }>(products: T[]): Promise<(T & SaleDecoration)[]>;
  decorateOne<T extends { id: string; price: number }>(product: T): Promise<T & SaleDecoration>;
}

export const ACTIVE_SALE_CACHE_KEY = "campaigns:active:map";
const CACHE_TTL = 60;

// Nguồn duy nhất cho "giá hiệu lực" của sản phẩm ở mọi API (danh sách, chi tiết, giỏ, yêu thích)
export class SalePricingService implements ISalePricingService {
  constructor(private readonly campaignRepo: ICampaignRepository) {}

  async getActiveSaleMap(): Promise<Map<string, ActiveSaleInfo>> {
    const cached = await getCache<Record<string, ActiveSaleInfo> | typeof CACHE_NULL>(ACTIVE_SALE_CACHE_KEY);
    if (cached) {
      if (isCacheNull(cached)) return new Map();
      return new Map(Object.entries(cached as Record<string, ActiveSaleInfo>));
    }

    const campaign = await this.campaignRepo.findActiveCampaign();
    if (!campaign) {
      await setCache(ACTIVE_SALE_CACHE_KEY, CACHE_NULL, CACHE_TTL);
      return new Map();
    }

    const map: Record<string, ActiveSaleInfo> = {};
    for (const item of campaign.items ?? []) {
      const remaining =
        item.limitQuantity == null ? null : Math.max(0, Number(item.limitQuantity) - Number(item.soldQuantity));
      // Hết suất → không còn giá sale
      if (remaining === 0) continue;
      map[item.productId] = {
        campaignId: campaign.id,
        campaignItemId: item.id,
        salePrice: Number(item.salePrice),
        endsAt: new Date(campaign.endDate).toISOString(),
        remaining,
      };
    }

    await setCache(ACTIVE_SALE_CACHE_KEY, map, CACHE_TTL);
    return new Map(Object.entries(map));
  }

  async decorate<T extends { id: string; price: number }>(products: T[]): Promise<(T & SaleDecoration)[]> {
    if (products.length === 0) return [];
    const map = await this.getActiveSaleMap();
    return products.map((p) => this.apply(p, map.get(p.id)));
  }

  async decorateOne<T extends { id: string; price: number }>(product: T): Promise<T & SaleDecoration> {
    const map = await this.getActiveSaleMap();
    return this.apply(product, map.get(product.id));
  }

  private apply<T extends { id: string; price: number }>(product: T, sale?: ActiveSaleInfo): T & SaleDecoration {
    if (!sale || sale.salePrice >= Number(product.price)) {
      return { ...product, salePrice: null, campaignEndsAt: null, saleRemaining: null };
    }
    return {
      ...product,
      salePrice: sale.salePrice,
      campaignEndsAt: sale.endsAt,
      saleRemaining: sale.remaining,
    };
  }
}
