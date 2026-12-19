import "dotenv/config";
import "reflect-metadata";

import app from "@/app";
import clientRoute from "@/api/v1/routes/index.route";
import { globalErrorHandler } from "@/middleware/errorHandler";
import cookieParser from "cookie-parser";
import express from "express";
import { connectRedis } from "@/config/redis";
import redisClient from "@/config/redis";
import prisma from "@/lib/prisma";
import "@/config/cloudinary";

import http from "http";
import { initSocket, getIO } from "@/config/socket";
import { startOrderWorker } from "@/module/order/order.worker";
import { startCampaignStatusWorker } from "@/module/campaign/campaign.worker";
import { setupSwagger } from "@/config/swagger";
import { closeQueues } from "@/config/queue";
import { cleanupUploadsOnError } from "@/middleware/upload.middleware";
import { refreshTokenRepository, activityLogService } from "@/config/container";
import logger from "@/utils/logger";

const PORT = process.env.PORT || 5000;

// ─── Process-level Error Handlers ─────────────────────────────────────────────
process.on("unhandledRejection", (reason: unknown) => {
  logger.error("[Process] Unhandled Promise Rejection:", reason);
});

process.on("uncaughtException", (err: Error) => {
  logger.error("[Process] Uncaught Exception:", err);
  // Trạng thái không còn tin cậy — thoát có kiểm soát để nền tảng khởi động lại
  void shutdown("uncaughtException", 1);
});

// Upload đi qua multipart (multer) — body JSON chỉ cần nhỏ
app.use(express.json({ limit: "200kb" }));
app.use(express.urlencoded({ extended: true, limit: "200kb" }));
app.use(cookieParser());

// Swagger (ẩn trên production)
setupSwagger(app);

// Health check
app.get("/health", async (_req, res) => {
  const health = {
    uptime: process.uptime(),
    message: "OK",
    timestamp: Date.now(),
    dependencies: { database: "down", redis: "down" },
  };

  try {
    await prisma.$queryRaw`SELECT 1`;
    health.dependencies.database = "up";
    if (redisClient.isOpen) {
      await redisClient.ping();
      health.dependencies.redis = "up";
    }
    res.status(200).json(health);
  } catch {
    health.message = "Dependencies failure";
    res.status(503).json(health);
  }
});

// Xoá file đã lên Cloudinary nếu request multipart kết thúc bằng lỗi (tránh file mồ côi)
app.use(cleanupUploadsOnError);

clientRoute(app);

// Global Error Handler
app.use(globalErrorHandler);

let httpServer: http.Server | null = null;
let workers: { stop: () => Promise<void> } | null = null;
let campaignWorker: { close: () => Promise<void> } | null = null;
let shuttingDown = false;

async function startServer() {
  // 1. Redis cache — nếu Upstash hết quota thì chỉ log warn, không crash app
  try {
    await connectRedis();
  } catch (err) {
    logger.warn("[Server] Redis không khả dụng khi khởi động, hệ thống chạy không có cache:", err);
  }

  // 2. HTTP + Socket + workers
  httpServer = http.createServer(app);
  initSocket(httpServer);
  workers = startOrderWorker();
  campaignWorker = startCampaignStatusWorker();

  // Dọn refresh token hết hạn/đã thu hồi mỗi ngày
  const cleanTokens = () =>
    refreshTokenRepository
      .deleteExpired()
      .then((n) => n > 0 && logger.info(`[Auth] Đã dọn ${n} refresh token hết hạn`))
      .catch((err) => logger.warn(`[Auth] Dọn refresh token lỗi: ${err.message}`));
  setTimeout(cleanTokens, 60_000).unref();
  setInterval(cleanTokens, 24 * 60 * 60 * 1000).unref();

  // Dọn nhật ký hoạt động cũ hơn 12 tháng mỗi ngày
  const cleanLogs = () =>
    activityLogService
      .cleanupOld(12)
      .then((n) => n > 0 && logger.info(`[Audit] Đã dọn ${n} bản ghi nhật ký cũ`))
      .catch((err) => logger.warn(`[Audit] Dọn nhật ký lỗi: ${err.message}`));
  setTimeout(cleanLogs, 120_000).unref();
  setInterval(cleanLogs, 24 * 60 * 60 * 1000).unref();

  httpServer.listen(PORT, () => {
    logger.info(`⚡ Server running at http://localhost:${PORT}`);
  });
}

// Tắt máy êm: ngừng nhận request → đóng worker → socket → Prisma → Redis (tối đa 10 giây)
async function shutdown(signal: string, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`[Server] Nhận ${signal}, bắt đầu tắt máy êm...`);

  const forceExit = setTimeout(() => {
    logger.error("[Server] Tắt máy quá 10 giây — buộc thoát");
    process.exit(exitCode || 1);
  }, 10_000);
  forceExit.unref();

  try {
    await new Promise<void>((resolve) => (httpServer ? httpServer.close(() => resolve()) : resolve()));
    try {
      getIO().close();
    } catch {
      /* socket chưa khởi tạo */
    }
    await Promise.allSettled([workers?.stop(), campaignWorker?.close()]);
    await closeQueues().catch(() => null);
    await prisma.$disconnect().catch(() => null);
    if (redisClient.isOpen) await redisClient.quit().catch(() => null);
    logger.info("[Server] Đã tắt máy êm");
  } finally {
    clearTimeout(forceExit);
    process.exit(exitCode);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

startServer();
