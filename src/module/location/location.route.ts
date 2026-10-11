import { Router, Request, Response } from "express";
import asyncHandler from "@/utils/asyncHandler";
import { ApiResponse } from "@/utils/apiResponse";
import AppError from "@/utils/appError";
import { getCache, setCache } from "@/utils/cache";
import logger from "@/utils/logger";

// Proxy + cache dữ liệu địa giới hành chính (provinces.open-api.vn) — nguồn ngoài
// chết thì vẫn còn bản cache; frontend không gọi thẳng ra ngoài.
const router = Router();
const SOURCE = process.env.LOCATION_API_URL || "https://provinces.open-api.vn/api";
const TTL = 24 * 60 * 60; // 1 ngày
const memory = new Map<string, { expires: number; data: unknown }>();

const fetchJson = async (url: string): Promise<unknown> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
};

const cached = async <T>(key: string, loader: () => Promise<T>): Promise<T> => {
  const mem = memory.get(key);
  if (mem && mem.expires > Date.now()) return mem.data as T;
  const redis = await getCache<T>(key);
  if (redis) {
    memory.set(key, { expires: Date.now() + 60_000, data: redis });
    return redis;
  }
  try {
    const data = await loader();
    memory.set(key, { expires: Date.now() + 60_000, data });
    await setCache(key, data, TTL);
    return data;
  } catch (error: any) {
    // Nguồn ngoài lỗi: dùng bản cũ trong RAM nếu có
    if (mem) {
      logger.warn(`[Location] Nguồn ngoài lỗi (${error.message}) — dùng bản cache cũ`);
      return mem.data as T;
    }
    throw new AppError("Không tải được dữ liệu địa chỉ, vui lòng thử lại sau", 503);
  }
};

interface Unit {
  code: number;
  name: string;
  districts?: Unit[];
  wards?: Unit[];
}

const toItem = (u: Unit) => ({ id: String(u.code), code: String(u.code), name: u.name });

router.get(
  "/provinces",
  asyncHandler(async (_req: Request, res: Response) => {
    const data = await cached("location:provinces", async () => {
      const list = (await fetchJson(`${SOURCE}/?depth=1`)) as Unit[];
      return list.map(toItem);
    });
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).json(ApiResponse.success(data));
  }),
);

router.get(
  "/provinces/:code/districts",
  asyncHandler(async (req: Request, res: Response) => {
    const code = String(req.params.code).replace(/\D/g, "");
    if (!code) throw new AppError("Mã tỉnh không hợp lệ", 400);
    const data = await cached(`location:districts:${code}`, async () => {
      const p = (await fetchJson(`${SOURCE}/p/${code}?depth=2`)) as Unit;
      return (p.districts ?? []).map((d) => ({ ...toItem(d), provinceId: code }));
    });
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).json(ApiResponse.success(data));
  }),
);

router.get(
  "/districts/:code/wards",
  asyncHandler(async (req: Request, res: Response) => {
    const code = String(req.params.code).replace(/\D/g, "");
    if (!code) throw new AppError("Mã huyện không hợp lệ", 400);
    const data = await cached(`location:wards:${code}`, async () => {
      const d = (await fetchJson(`${SOURCE}/d/${code}?depth=2`)) as Unit;
      return (d.wards ?? []).map((w) => ({ ...toItem(w), districtId: code }));
    });
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).json(ApiResponse.success(data));
  }),
);

export default router;
