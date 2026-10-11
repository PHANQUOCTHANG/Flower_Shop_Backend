import { Queue } from "bullmq";
import IORedis from "ioredis";
import logger from "@/utils/logger";

// ─── Singleton Redis connection cho BullMQ ───────────────────────────────────
let _redisInstance: IORedis | null = null;

export const getBullMQRedis = (): IORedis => {
  if (_redisInstance) return _redisInstance;

  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  const isSecure = redisUrl.startsWith("rediss://");

  _redisInstance = new IORedis(redisUrl, {
    maxRetriesPerRequest: null, // Bắt buộc với BullMQ
    enableReadyCheck: false,
    tls: isSecure ? {} : undefined,
    retryStrategy: (times) => Math.min(times * 1000, 15000),
  });

  _redisInstance.on("error", (err) => {
    logger.error(`[BullMQ Redis] Connection error: ${err.message}`);
  });

  return _redisInstance;
};

// Chỉ còn 2 queue (QĐ-1 GĐ1: checkout chạy đồng bộ, không qua hàng đợi):
// - payment-expiry: job trễ huỷ đơn chờ thanh toán online quá hạn
// - email: gửi email có retry/backoff, không chặn request

export const PAYMENT_EXPIRY_QUEUE = "payment-expiry";
export const EMAIL_QUEUE = "email";

export const paymentExpiryQueue = new Queue(PAYMENT_EXPIRY_QUEUE, {
  connection: getBullMQRedis(),
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 10_000 },
    removeOnComplete: { age: 3600, count: 100 },
    removeOnFail: { age: 86400 },
  },
});

export const emailQueue = new Queue(EMAIL_QUEUE, {
  connection: getBullMQRedis(),
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: { age: 3600, count: 200 },
    removeOnFail: { age: 86400 },
  },
});

// Giữ cho campaign.worker (sẽ bỏ ở GĐ5 khi suy trạng thái từ startDate/endDate)
export const campaignStatusQueue = new Queue("campaign-status-sync", {
  connection: getBullMQRedis(),
  defaultJobOptions: {
    removeOnComplete: { age: 3600, count: 10 },
    removeOnFail: { age: 86400 },
  },
});

export const closeQueues = async () => {
  await Promise.allSettled([paymentExpiryQueue.close(), emailQueue.close(), campaignStatusQueue.close()]);
  if (_redisInstance) {
    await _redisInstance.quit().catch(() => _redisInstance?.disconnect());
    _redisInstance = null;
  }
};
