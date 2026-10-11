import settingService from "@/module/setting/setting.service";
import { toVnParts, parseHHmm, addDaysToDateKey, diffDays, isValidDateKey } from "@/utils/vnTime";

export interface DeliverySlotConfig {
  id: string;
  label: string;
  start: string;
  end: string;
  surcharge?: number;
  isExpress?: boolean;
}

export interface DeliveryConfig {
  slots: DeliverySlotConfig[];
  sameDayCutoff: string;
  minLeadHours: number;
  maxDaysAhead: number;
  holidays: string[];
  peakDays: { date: string; label?: string; surchargePercent?: number; surchargeAmount?: number }[];
}

export interface AvailableSlot extends DeliverySlotConfig {
  available: boolean;
  reason?: string;
}

export interface DeliveryDayInfo {
  date: string;
  isHoliday: boolean;
  isPeakDay: boolean;
  peakLabel?: string;
  slots: AvailableSlot[];
}

export interface DeliverySelection {
  ok: boolean;
  reason?: string;
  slot?: DeliverySlotConfig;
  // Phụ thu = phụ thu khung giờ + phụ thu ngày lễ (tính trên tạm tính)
  slotSurcharge: number;
  peakPercent: number;
  peakAmount: number;
  peakLabel?: string;
}

export interface IDeliveryService {
  getConfig(): Promise<DeliveryConfig>;
  // Các khung giờ còn nhận cho một ngày (theo giờ VN)
  getAvailability(date: string): Promise<DeliveryDayInfo>;
  // Danh sách ngày có thể chọn (hôm nay → maxDaysAhead) kèm khung giờ
  getUpcomingDays(limit?: number): Promise<DeliveryDayInfo[]>;
  // Kiểm tra lại lựa chọn của khách lúc đặt (trang có thể mở qua giờ chốt)
  validateSelection(date: string | undefined, slotId: string | undefined): Promise<DeliverySelection>;
}

export class DeliveryService implements IDeliveryService {
  async getConfig(): Promise<DeliveryConfig> {
    const cfg = await settingService.getSetting<DeliveryConfig>("deliveryConfig");
    return {
      slots: cfg?.slots ?? [],
      sameDayCutoff: cfg?.sameDayCutoff ?? "16:00",
      minLeadHours: cfg?.minLeadHours ?? 2,
      maxDaysAhead: cfg?.maxDaysAhead ?? 14,
      holidays: cfg?.holidays ?? [],
      peakDays: cfg?.peakDays ?? [],
    };
  }

  async getAvailability(date: string): Promise<DeliveryDayInfo> {
    const cfg = await this.getConfig();
    return this.buildDay(cfg, date);
  }

  async getUpcomingDays(limit = 7): Promise<DeliveryDayInfo[]> {
    const cfg = await this.getConfig();
    const today = toVnParts().dateKey;
    const days: DeliveryDayInfo[] = [];
    for (let i = 0; i <= cfg.maxDaysAhead && days.length < limit; i++) {
      const day = this.buildDay(cfg, addDaysToDateKey(today, i));
      if (day.slots.some((s) => s.available)) days.push(day);
    }
    return days;
  }

  async validateSelection(date: string | undefined, slotId: string | undefined): Promise<DeliverySelection> {
    const none: DeliverySelection = { ok: false, slotSurcharge: 0, peakPercent: 0, peakAmount: 0 };
    if (!date || !slotId) return { ...none, reason: "Vui lòng chọn ngày và khung giờ giao" };
    if (!isValidDateKey(date)) return { ...none, reason: "Ngày giao không hợp lệ" };

    const cfg = await this.getConfig();
    const day = this.buildDay(cfg, date);
    const slot = day.slots.find((s) => s.id === slotId);
    if (!slot) return { ...none, reason: "Khung giờ giao không tồn tại" };
    if (!slot.available) return { ...none, reason: slot.reason || "Khung giờ này không còn nhận đơn" };

    const peak = cfg.peakDays.find((p) => p.date === date);
    return {
      ok: true,
      slot,
      slotSurcharge: Number(slot.surcharge ?? 0),
      peakPercent: Number(peak?.surchargePercent ?? 0),
      peakAmount: Number(peak?.surchargeAmount ?? 0),
      peakLabel: peak?.label,
    };
  }

  private buildDay(cfg: DeliveryConfig, date: string): DeliveryDayInfo {
    const now = toVnParts();
    const daysAhead = diffDays(now.dateKey, date);
    const isHoliday = cfg.holidays.includes(date);
    const peak = cfg.peakDays.find((p) => p.date === date);

    const dayReason =
      daysAhead < 0
        ? "Ngày giao đã qua"
        : daysAhead > cfg.maxDaysAhead
          ? `Chỉ nhận đặt trước tối đa ${cfg.maxDaysAhead} ngày`
          : isHoliday
            ? "Shop nghỉ ngày này"
            : undefined;

    const slots: AvailableSlot[] = cfg.slots.map((slot) => {
      if (dayReason) return { ...slot, available: false, reason: dayReason };
      if (daysAhead === 0) {
        // Giao trong ngày: phải trước giờ chốt và còn đủ thời gian chuẩn bị
        if (now.minutesOfDay >= parseHHmm(cfg.sameDayCutoff)) {
          return { ...slot, available: false, reason: `Đã qua giờ chốt đơn giao trong ngày (${cfg.sameDayCutoff})` };
        }
        const earliest = now.minutesOfDay + cfg.minLeadHours * 60;
        if (parseHHmm(slot.end) <= earliest) {
          return { ...slot, available: false, reason: `Cần ít nhất ${cfg.minLeadHours} giờ chuẩn bị` };
        }
      }
      return { ...slot, available: true };
    });

    return { date, isHoliday, isPeakDay: !!peak, peakLabel: peak?.label, slots };
  }
}
