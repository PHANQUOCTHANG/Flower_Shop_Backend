import settingRepository from "./setting.repository";
import { AIService } from "@/module/chat/ai.service";
import { getCache, setCache, deleteCache } from "@/utils/cache";
import AppError from "@/utils/appError";
import {
  SETTING_DEFINITIONS,
  SETTING_KEYS,
  PUBLIC_SETTING_KEYS,
  isSettingKey,
  SettingKey,
  MAX_SETTING_BYTES,
} from "./setting.schema";
import { DEFAULT_SETTINGS } from "./setting.defaults";

class SettingService {
  private readonly CACHE_KEY = "settings:all";
  private readonly CACHE_TTL = 3600;

  // Toàn bộ cài đặt (admin) — khoá chưa có trong DB lấy giá trị mặc định
  async getAllSettings(): Promise<Record<string, unknown>> {
    const cached = await getCache<Record<string, unknown>>(this.CACHE_KEY);
    if (cached) return cached;

    const stored = await settingRepository.getAll();
    const merged: Record<string, unknown> = {};
    for (const key of SETTING_KEYS) {
      merged[key] = stored[key] ?? DEFAULT_SETTINGS[key];
    }

    await setCache(this.CACHE_KEY, merged, this.CACHE_TTL);
    return merged;
  }

  // Cài đặt công khai cho storefront
  async getPublicSettings(): Promise<Record<string, unknown>> {
    const all = await this.getAllSettings();
    const result: Record<string, unknown> = {};
    for (const key of PUBLIC_SETTING_KEYS) result[key] = all[key];
    return result;
  }

  async getSetting<T = unknown>(key: SettingKey): Promise<T> {
    const all = await this.getAllSettings();
    return all[key] as T;
  }

  async updateSetting(key: string, value: unknown) {
    if (!isSettingKey(key)) {
      throw new AppError(`Khoá cài đặt "${key}" không được hỗ trợ`, 400);
    }
    if (Buffer.byteLength(JSON.stringify(value ?? null), "utf8") > MAX_SETTING_BYTES) {
      throw new AppError("Dữ liệu cài đặt quá lớn", 413);
    }

    const parsed = SETTING_DEFINITIONS[key].schema.safeParse(value);
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      throw new AppError("Dữ liệu cài đặt không hợp lệ", 422, true, { details });
    }

    const updated = await settingRepository.upsert(key, parsed.data);

    await Promise.all([
      deleteCache(this.CACHE_KEY),
      AIService.invalidateKnowledgeCache(), // AI cập nhật cấu hình shop mới
    ]);

    return updated;
  }
}

export default new SettingService();
