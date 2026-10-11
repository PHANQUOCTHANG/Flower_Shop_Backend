import { PrismaClient, ShippingZone } from "@prisma/client";
import AppError from "@/utils/appError";
import settingService from "@/module/setting/setting.service";
import { getCache, setCache, deleteCache } from "@/utils/cache";
import { CreateShippingZoneDto, UpdateShippingZoneDto } from "./shipping.request";

export interface ShippingQuote {
  supported: boolean;
  fee: number;
  isFree: boolean;
  zoneLabel?: string;
  reason?: string;
}

export interface ShippingConfig {
  defaultFee: number | null;
  freeShippingThreshold: number | null;
}

export interface IShippingService {
  listZones(): Promise<ShippingZone[]>;
  createZone(dto: CreateShippingZoneDto): Promise<ShippingZone>;
  updateZone(id: string, dto: UpdateShippingZoneDto): Promise<ShippingZone>;
  deleteZone(id: string): Promise<void>;
  // Báo giá phí giao theo địa chỉ (quận → tỉnh → phí mặc định)
  quote(params: { provinceCode?: string | null; districtCode?: string | null; subtotal: number; isExpress?: boolean }): Promise<ShippingQuote>;
}

const ZONES_CACHE_KEY = "shipping:zones";

export class ShippingService implements IShippingService {
  constructor(private readonly prisma: PrismaClient) {}

  async listZones(): Promise<ShippingZone[]> {
    const cached = await getCache<ShippingZone[]>(ZONES_CACHE_KEY);
    if (cached) return cached;
    const zones = await this.prisma.shippingZone.findMany({
      orderBy: [{ provinceName: "asc" }, { districtName: "asc" }],
    });
    await setCache(ZONES_CACHE_KEY, zones, 600);
    return zones;
  }

  async createZone(dto: CreateShippingZoneDto): Promise<ShippingZone> {
    const existing = await this.prisma.shippingZone.findFirst({
      where: { provinceCode: dto.provinceCode, districtCode: dto.districtCode ?? null },
    });
    if (existing) throw new AppError("Vùng giao hàng này đã tồn tại", 409);
    const zone = await this.prisma.shippingZone.create({
      data: {
        provinceCode: dto.provinceCode,
        provinceName: dto.provinceName,
        districtCode: dto.districtCode ?? null,
        districtName: dto.districtName ?? null,
        fee: dto.fee,
        expressFee: dto.expressFee ?? null,
        isActive: dto.isActive ?? true,
      },
    });
    await deleteCache(ZONES_CACHE_KEY);
    return zone;
  }

  async updateZone(id: string, dto: UpdateShippingZoneDto): Promise<ShippingZone> {
    const zone = await this.prisma.shippingZone.findUnique({ where: { id } });
    if (!zone) throw new AppError("Không tìm thấy vùng giao hàng", 404);
    const updated = await this.prisma.shippingZone.update({
      where: { id },
      data: {
        ...(dto.provinceCode !== undefined && { provinceCode: dto.provinceCode }),
        ...(dto.provinceName !== undefined && { provinceName: dto.provinceName }),
        ...(dto.districtCode !== undefined && { districtCode: dto.districtCode }),
        ...(dto.districtName !== undefined && { districtName: dto.districtName }),
        ...(dto.fee !== undefined && { fee: dto.fee }),
        ...(dto.expressFee !== undefined && { expressFee: dto.expressFee }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });
    await deleteCache(ZONES_CACHE_KEY);
    return updated;
  }

  async deleteZone(id: string): Promise<void> {
    await this.prisma.shippingZone.delete({ where: { id } }).catch(() => {
      throw new AppError("Không tìm thấy vùng giao hàng", 404);
    });
    await deleteCache(ZONES_CACHE_KEY);
  }

  async quote(params: {
    provinceCode?: string | null;
    districtCode?: string | null;
    subtotal: number;
    isExpress?: boolean;
  }): Promise<ShippingQuote> {
    const config = await settingService.getSetting<ShippingConfig>("shippingConfig");
    const threshold = config?.freeShippingThreshold ?? null;
    const defaultFee = config?.defaultFee ?? null;

    if (!params.provinceCode) {
      return { supported: false, fee: 0, isFree: false, reason: "Vui lòng chọn địa chỉ giao hàng" };
    }

    const zones = (await this.listZones()).filter((z) => z.isActive && z.provinceCode === params.provinceCode);
    const district = params.districtCode ? zones.find((z) => z.districtCode === params.districtCode) : undefined;
    const province = zones.find((z) => z.districtCode === null);
    const zone = district ?? province;

    let fee: number;
    let zoneLabel: string | undefined;
    if (zone) {
      fee = Number(params.isExpress && zone.expressFee != null ? zone.expressFee : zone.fee);
      zoneLabel = zone.districtName ? `${zone.districtName}, ${zone.provinceName}` : zone.provinceName;
    } else if (defaultFee != null) {
      fee = defaultFee;
    } else {
      return { supported: false, fee: 0, isFree: false, reason: "Shop chưa hỗ trợ giao tới khu vực này" };
    }

    const isFree = threshold != null && threshold > 0 && params.subtotal >= threshold;
    return { supported: true, fee: isFree ? 0 : fee, isFree, zoneLabel };
  }
}
