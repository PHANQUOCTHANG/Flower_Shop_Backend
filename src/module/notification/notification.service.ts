import { emailQueue } from "@/config/queue";
import logger from "@/utils/logger";
import prisma from "@/lib/prisma";
import { IEmailService, OrderEmailData, OrderEmailStatus } from "@/module/auth/email/email.service";

export type EmailJob =
  | { type: "order_confirmation"; orderId: string }
  | { type: "order_status"; orderId: string; status: OrderEmailStatus };

export interface INotificationService {
  sendOrderConfirmationEmail(orderId: string): Promise<void>;
  sendOrderStatusEmail(orderId: string, status: OrderEmailStatus): Promise<void>;
  // Worker gọi để thực sự gửi
  processEmailJob(job: EmailJob): Promise<void>;
}

// Đưa email vào hàng đợi (retry/backoff); nếu Redis không khả dụng thì gửi thẳng
export class NotificationService implements INotificationService {
  constructor(private readonly emailService: IEmailService) {}

  async sendOrderConfirmationEmail(orderId: string): Promise<void> {
    await this.enqueue({ type: "order_confirmation", orderId });
  }

  async sendOrderStatusEmail(orderId: string, status: OrderEmailStatus): Promise<void> {
    await this.enqueue({ type: "order_status", orderId, status });
  }

  async processEmailJob(job: EmailJob): Promise<void> {
    const data = await this.loadOrderEmailData(job.orderId);
    if (!data) return;
    if (job.type === "order_confirmation") {
      await this.emailService.sendOrderConfirmation(data.to, data.order);
    } else {
      await this.emailService.sendOrderStatus(data.to, data.order, job.status);
    }
  }

  private async enqueue(job: EmailJob) {
    try {
      await emailQueue.add(job.type, job, { jobId: `${job.type}:${job.orderId}:${Date.now()}` });
    } catch (error: any) {
      logger.warn(`[Email] Queue không khả dụng (${error.message}) — gửi trực tiếp`);
      try {
        await this.processEmailJob(job);
      } catch (sendError: any) {
        logger.error(`[Email] Gửi trực tiếp thất bại cho đơn ${job.orderId}: ${sendError.message}`);
      }
    }
  }

  private async loadOrderEmailData(orderId: string): Promise<{ to: string; order: OrderEmailData } | null> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: { include: { product: { select: { name: true } } } },
        user: { select: { email: true, fullName: true } },
      },
    });
    if (!order?.user?.email) return null;
    return {
      to: order.user.email,
      order: {
        orderId: order.id,
        orderCode: order.orderCode,
        customerName: order.user.fullName || "Khách hàng",
        recipientName: order.name,
        note: order.note,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus.toLowerCase(),
        totalPrice: Number(order.totalPrice),
        shippingAddress: order.shippingAddress,
        shippingPhone: order.shippingPhone,
        cancelReason: order.cancelReason,
        items: order.items.map((i) => ({
          productName: i.productName || i.product?.name || "Sản phẩm",
          quantity: i.quantity,
          price: Number(i.price),
          subtotal: Number(i.subtotal),
        })),
        createdAt: order.createdAt,
      },
    };
  }
}
