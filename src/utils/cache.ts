import redisClient from "@/config/redis";

let lastLoggedLimitError = 0;

const logRedisError = (context: string, error: any) => {
  const isLimitError = error?.message?.includes("max requests limit exceeded");
  
  if (isLimitError) {
    const now = Date.now();
    // Tránh bão console: chỉ log lỗi limit 1 lần mỗi 5 phút (300000ms)
    if (now - lastLoggedLimitError > 300000) {
      console.error(`[Redis Limit] ${context}: Upstash hết quota 500k/ngày, bỏ qua cache...`);
      lastLoggedLimitError = now;
    }
  } else {
    console.error(`[Redis Error] ${context}:`, error);
  }
};

// Sentinel value đánh dấu "đã tra DB rồi và biết chắc không tồn tại" —
// giúp phân biệt với cache miss thật (redis trả null) để chống Cache Penetration:
// key rác/không tồn tại vẫn được cache lại nên không đánh thẳng DB mỗi lần.
export const CACHE_NULL = "__CACHE_NULL__";

export const isCacheNull = (value: unknown): boolean => value === CACHE_NULL;

export const getCache = async <T>(key: string): Promise<T | null> => {
  try {
    const data = await redisClient.get(key);
    return data ? JSON.parse(data) : null;
  } catch (error) {
    logRedisError(`getCache(${key})`, error);
    return null; // Fallback an toàn, coi như không hit cache
  }
};

export const setCache = async (
  key: string,
  value: any,
  ttl = 300,
  options: { jitter?: boolean } = {},
) => {
  try {
    // Chống Cache Avalanche: rải ngẫu nhiên ±10% quanh TTL để các key không
    // cùng hết hạn một lượt. Tắt jitter cho dữ liệu bảo mật (blacklist token,
    // OTP) — rút ngắn TTL ở đó đồng nghĩa token đã logout "sống lại".
    const jitter =
      options.jitter === false ? 0 : Math.round(ttl * 0.1 * (Math.random() * 2 - 1));
    const finalTtl = Math.max(1, ttl + jitter);

    await redisClient.set(key, JSON.stringify(value), {
      EX: finalTtl,
    });
  } catch (error) {
    logRedisError(`setCache(${key})`, error);
  }
};

// ─── Chống Cache Breakdown (hot key hết hạn → hàng loạt request cùng đánh DB) ───

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Lớp 1: gộp request trong cùng process — N request cùng key chỉ tạo 1 promise
const inflight = new Map<string, Promise<unknown>>();

// Chỉ xoá khoá nếu còn là của mình (tránh xoá nhầm khoá instance khác vừa lấy sau khi khoá mình hết hạn)
const RELEASE_LOCK_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export interface GetOrSetCacheOptions {
  // TTL (giây) khi có dữ liệu — vẫn được rải jitter chống Avalanche như setCache
  ttl: number;
  // Loader trả null → cache CACHE_NULL với TTL này (chống Penetration). Bỏ trống = không cache null.
  nullTtl?: number;
  // Thời gian giữ khoá (giây) — nên lớn hơn thời gian loader chạy
  lockTtl?: number;
  // Thời gian tối đa chờ instance khác nạp cache trước khi tự nạp (ms)
  maxWaitMs?: number;
}

/**
 * Đọc cache, miss thì nạp qua `loader` — đảm bảo mỗi lần hết hạn chỉ 1 request xuống DB:
 *  - Lớp 1 (in-process): request trùng key trong cùng process dùng chung một promise.
 *  - Lớp 2 (phân tán): khoá Redis `SET lock:<key> NX EX` — chỉ instance giữ khoá được nạp,
 *    instance khác chờ (backoff) rồi đọc lại cache; quá `maxWaitMs` thì tự nạp để không treo request.
 * Redis lỗi/hết quota → bỏ qua khoá, gọi thẳng loader (hành vi như không có cache).
 * Trả về null khi loader trả null (hoặc cache đang giữ CACHE_NULL).
 */
export const getOrSetCache = async <T>(
  key: string,
  loader: () => Promise<T | null>,
  options: GetOrSetCacheOptions,
): Promise<T | null> => {
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T | null>;

  const task = loadWithLock(key, loader, options).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
};

const readCached = async <T>(key: string): Promise<{ hit: boolean; value: T | null }> => {
  const cached = await getCache<T | typeof CACHE_NULL>(key);
  if (cached === null) return { hit: false, value: null };
  return { hit: true, value: isCacheNull(cached) ? null : (cached as T) };
};

const loadAndStore = async <T>(
  key: string,
  loader: () => Promise<T | null>,
  { ttl, nullTtl }: GetOrSetCacheOptions,
): Promise<T | null> => {
  const value = await loader();
  if (value === null || value === undefined) {
    if (nullTtl) await setCache(key, CACHE_NULL, nullTtl);
    return null;
  }
  await setCache(key, value, ttl);
  return value;
};

const loadWithLock = async <T>(
  key: string,
  loader: () => Promise<T | null>,
  options: GetOrSetCacheOptions,
): Promise<T | null> => {
  const first = await readCached<T>(key);
  if (first.hit) return first.value;

  const lockKey = `lock:${key}`;
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const lockTtl = options.lockTtl ?? 5;
  const maxWaitMs = options.maxWaitMs ?? 3000;

  let acquired: boolean;
  try {
    acquired = (await redisClient.set(lockKey, token, { NX: true, EX: lockTtl })) === "OK";
  } catch (error) {
    logRedisError(`acquireLock(${lockKey})`, error);
    return loader(); // Redis không dùng được → nạp thẳng, không ghi cache
  }

  if (acquired) {
    try {
      // Double-check: instance khác có thể vừa nạp xong ngay trước khi mình lấy khoá
      const again = await readCached<T>(key);
      if (again.hit) return again.value;
      return await loadAndStore(key, loader, options);
    } finally {
      try {
        await redisClient.eval(RELEASE_LOCK_SCRIPT, { keys: [lockKey], arguments: [token] });
      } catch (error) {
        logRedisError(`releaseLock(${lockKey})`, error);
      }
    }
  }

  // Không lấy được khoá → chờ instance đang giữ khoá nạp cache (backoff 50ms → tối đa 400ms)
  const deadline = Date.now() + maxWaitMs;
  let delay = 50;
  while (Date.now() < deadline) {
    await sleep(Math.min(delay, Math.max(0, deadline - Date.now())));
    const result = await readCached<T>(key);
    if (result.hit) return result.value;
    delay = Math.min(delay * 2, 400);
  }

  // Quá thời gian chờ (instance giữ khoá chậm/chết) → tự nạp để request không lỗi
  return loadAndStore(key, loader, options);
};

export const deleteCache = async (key: string) => {
  try {
    await redisClient.del(key);
  } catch (error) {
    logRedisError(`deleteCache(${key})`, error);
  }
};

export const deleteCacheByPattern = async (pattern: string) => {
  try {
    // Dùng SCAN thay vì KEYS để tránh blocking Redis server khi có nhiều key
    // KEYS là blocking operation — nguy hiểm khi Redis có hàng triệu key (production)
    // node-redis v4: cursor là RedisArgument (string), bắt đầu từ "0"
    let cursor = "0";
    const keysToDelete: string[] = [];

    do {
      const result = await redisClient.scan(cursor, {
        MATCH: pattern,
        COUNT: 100,
      });
      cursor = result.cursor;
      keysToDelete.push(...result.keys);
    } while (cursor !== "0");

    if (keysToDelete.length > 0) {
      // Xóa theo batch 100 key để tránh pipeline quá lớn
      const batchSize = 100;
      for (let i = 0; i < keysToDelete.length; i += batchSize) {
        await redisClient.del(keysToDelete.slice(i, i + batchSize));
      }
    }
  } catch (error) {
    logRedisError(`deleteCacheByPattern(${pattern})`, error);
  }
};