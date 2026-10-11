import { Worker, Job } from "bullmq";
import { getBullMQRedis, PAYMENT_EXPIRY_QUEUE, EMAIL_QUEUE } from "@/config/queue";
import { orderService, notificationService } from "@/config/container";
import { EmailJob } from "@/module/notification/notification.service";
import logger from "@/utils/logger";

const SWEEP_INTERVAL_MS = 5 * 60 * 1000;

// Worker huỷ đơn chờ thanh toán quá hạn + worker gửi email.
// Checkout không còn đi qua hàng đợi (QĐ-1 GĐ1).
export const startOrderWorker = () => {
  const paymentExpiryWorker = new Worker<{ orderId: string }>(
    PAYMENT_EXPIRY_QUEUE,
    async (job: Job<{ orderId: string }>) => {
      const { orderId } = job.data;
      logger.info(`[PaymentExpiry] Kiểm tra đơn quá hạn: ${orderId}`);
      await orderService.cancelExpiredOnlinePaymentOrder(orderId);
    },
    {
      connection: getBullMQRedis(),
      concurrency: 1,
      // Giảm lệnh thăm dò Redis (Upstash tính theo lệnh)
      drainDelay: 30,
      stalledInterval: 300_000,
    },
  );

  paymentExpiryWorker.on("failed", (job, err) => {
    logger.error(`[PaymentExpiry] Job ${job?.id} thất bại: ${err.message}`);
  });

  const emailWorker = new Worker<EmailJob>(
    EMAIL_QUEUE,
    async (job: Job<EmailJob>) => {
      await notificationService.processEmailJob(job.data);
    },
    {
      connection: getBullMQRedis(),
      concurrency: 2,
      drainDelay: 30,
      stalledInterval: 300_000,
    },
  );

  emailWorker.on("failed", (job, err) => {
    logger.error(`[Email] Job ${job?.id} thất bại (lần ${job?.attemptsMade}): ${err.message}`);
  });

  let isPaused = false;
  const handleRedisLimit = (worker: Worker) => (err: Error) => {
    if (err.message.includes("max requests limit exceeded")) {
      if (!isPaused) {
        isPaused = true;
        logger.error("[Worker] Upstash Redis hết quota — tạm dừng worker 10 phút");
        worker.pause().catch(() => null);
        setTimeout(() => {
          isPaused = false;
          worker.resume();
        }, 10 * 60 * 1000);
      }
    } else {
      logger.error(`[Worker] ${err.message}`);
    }
  };
  paymentExpiryWorker.on("error", handleRedisLimit(paymentExpiryWorker));
  emailWorker.on("error", handleRedisLimit(emailWorker));

  // Phương án dự phòng không phụ thuộc Redis: khi khởi động và mỗi 5 phút quét DB
  // tìm đơn chờ thanh toán quá hạn (server free có thể ngủ làm job trễ/mất).
  const sweep = () =>
    orderService
      .sweepExpiredOnlinePayments()
      .then((n) => n > 0 && logger.info(`[PaymentSweeper] Đã xử lý ${n} đơn quá hạn`))
      .catch((err) => logger.error(`[PaymentSweeper] ${err.message}`));
  const initialTimer = setTimeout(sweep, 15_000);
  const sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS);

  const stop = async () => {
    clearTimeout(initialTimer);
    clearInterval(sweepTimer);
    await Promise.allSettled([paymentExpiryWorker.close(), emailWorker.close()]);
  };

  return { paymentExpiryWorker, emailWorker, stop };
};
