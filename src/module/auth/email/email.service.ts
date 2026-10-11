import nodemailer, { Transporter } from "nodemailer";
import AppError from "@/utils/appError";
import { IEmailData } from "@/module/auth/email/email.type";
import logger from "@/utils/logger";

// Escape HTML để nội dung do người dùng nhập (tên, địa chỉ, ghi chú) không
// thể chèn thẻ/script vào email.
export const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// URL frontend: CLIENT_URL có thể là danh sách phân tách bằng dấu phẩy — lấy phần tử đầu
export const getClientUrl = (): string =>
  (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim().replace(/\/$/, "");

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cod: "Thanh toán khi nhận hàng (COD)",
  bank: "Chuyển khoản ngân hàng",
  vnpay: "VNPay",
  zalopay: "ZaloPay",
};

const money = (n: unknown) => `${Math.round(Number(n ?? 0)).toLocaleString("vi-VN")}đ`;

export type OrderEmailStatus = "processing" | "shipping" | "completed" | "cancelled" | "refunded";

export interface OrderEmailItem {
  productName: string;
  quantity: number;
  price: number;
  subtotal: number;
}

export interface OrderEmailData {
  orderId: string;
  orderCode: string;
  customerName: string;
  recipientName?: string | null;
  note?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  totalPrice: number;
  shippingAddress?: string | null;
  shippingPhone?: string | null;
  cancelReason?: string | null;
  items: OrderEmailItem[];
  createdAt: Date | string;

  // GĐ3: giao hàng, người gửi, thiệp, các khoản tiền
  deliveryDate?: string | null; // YYYY-MM-DD
  deliverySlotLabel?: string | null;
  senderName?: string | null;
  isAnonymous?: boolean;
  cardMessage?: string | null;
  subtotal?: number;
  shippingFee?: number;
  surcharge?: number;
  discountAmount?: number;
  couponCode?: string | null;
}

export interface IEmailService {
  send(to: string, subject: string, html: string): Promise<void>;
  sendGeneral(data: IEmailData): Promise<void>;
  sendOtp(to: string, otp: string): Promise<void>;
  sendOrderConfirmation(to: string, orderData: OrderEmailData): Promise<void>;
  sendOrderStatus(to: string, orderData: OrderEmailData, status: OrderEmailStatus): Promise<void>;
}

const STATUS_COPY: Record<OrderEmailStatus, { subject: string; title: string; body: string; color: string }> = {
  processing: {
    subject: "Đơn hàng đã được xác nhận",
    title: "Đơn hàng của bạn đã được xác nhận",
    body: "Shop đã tiếp nhận và đang chuẩn bị hoa cho bạn. Chúng tôi sẽ thông báo khi đơn bắt đầu được giao.",
    color: "#2563eb",
  },
  shipping: {
    subject: "Đơn hàng đang được giao",
    title: "Hoa đang trên đường đến bạn",
    body: "Người giao hàng đã nhận đơn và đang di chuyển tới địa chỉ nhận. Vui lòng để điện thoại ở chế độ sẵn sàng.",
    color: "#7c3aed",
  },
  completed: {
    subject: "Đơn hàng đã hoàn tất",
    title: "Giao hàng thành công",
    body: "Cảm ơn bạn đã tin tưởng. Nếu hài lòng, hãy dành một phút đánh giá sản phẩm để giúp shop phục vụ tốt hơn.",
    color: "#16a34a",
  },
  cancelled: {
    subject: "Đơn hàng đã bị huỷ",
    title: "Đơn hàng đã được huỷ",
    body: "Đơn hàng của bạn đã bị huỷ. Nếu bạn đã thanh toán, shop sẽ liên hệ để hoàn tiền trong thời gian sớm nhất.",
    color: "#dc2626",
  },
  refunded: {
    subject: "Đã hoàn tiền đơn hàng",
    title: "Hoàn tiền thành công",
    body: "Shop đã hoàn lại tiền cho đơn hàng này. Tuỳ ngân hàng, tiền có thể về tài khoản sau 1–3 ngày làm việc.",
    color: "#0891b2",
  },
};

export class EmailService implements IEmailService {
  private transporter: Transporter;
  private readonly senderEmail = process.env.EMAIL_USER;
  private readonly senderName = process.env.EMAIL_SENDER_NAME || "Flower Shop";

  constructor() {
    this.transporter = nodemailer.createTransport({
      service: process.env.EMAIL_SERVICE || "gmail",
      auth: {
        user: this.senderEmail,
        pass: process.env.EMAIL_PASSWORD,
      },
    });
  }

  async sendGeneral(data: IEmailData): Promise<void> {
    const html = `
      <div style="font-family: sans-serif; padding: 20px; border: 1px solid #eee;">
        <h2>Xin chào ${escapeHtml(data.name || "bạn")}!</h2>
        <p>${escapeHtml(data.body)}</p>
        ${
          data.verificationLink
            ? `<a href="${escapeHtml(data.verificationLink)}" style="background-color: #2c3e50; color: white; padding: 10px 20px; text-decoration: none; border-radius: 4px; display: inline-block;">Xác minh</a>`
            : ""
        }
      </div>
    `;
    await this.send(data.to, data.subject, html);
  }

  async sendOtp(to: string, otp: string): Promise<void> {
    const html = `
      <div style="font-family: sans-serif; padding: 20px; border: 1px solid #eee;">
        <h2>Mã xác nhận của bạn</h2>
        <p>Vui lòng sử dụng mã dưới đây để tiếp tục:</p>
        <h1 style="color: #2c3e50; letter-spacing: 5px;">${escapeHtml(otp)}</h1>
        <p>Mã có hiệu lực trong 5 phút. Không chia sẻ mã này với người khác.</p>
      </div>
    `;
    await this.send(to, "Mã OTP Xác Thực", html);
  }

  async sendOrderConfirmation(to: string, order: OrderEmailData): Promise<void> {
    const html = this.renderOrderEmail(order, {
      headerColor: "#13ec5b",
      title: "🎉 Cảm ơn bạn đã đặt hàng!",
      intro:
        "Chúng tôi xin cảm ơn bạn đã tin tưởng và lựa chọn mua hàng từ cửa hàng chúng tôi. Đơn hàng của bạn đã được tiếp nhận và sẽ được xử lý trong thời gian sớm nhất.",
    });
    await this.send(to, `✨ Xác nhận đơn hàng ${order.orderCode}`, html);
  }

  async sendOrderStatus(to: string, order: OrderEmailData, status: OrderEmailStatus): Promise<void> {
    const copy = STATUS_COPY[status];
    const extra =
      status === "cancelled" && order.cancelReason
        ? `<p style="margin: 8px 0; color: #333;"><strong>Lý do:</strong> ${escapeHtml(order.cancelReason)}</p>`
        : "";
    const html = this.renderOrderEmail(order, {
      headerColor: copy.color,
      title: copy.title,
      intro: copy.body,
      extraInfo: extra,
      cta:
        status === "completed"
          ? { label: "Đánh giá sản phẩm", href: `${getClientUrl()}/profile?tab=orders&orderId=${encodeURIComponent(order.orderId)}` }
          : undefined,
    });
    await this.send(to, `${copy.subject} — ${order.orderCode}`, html);
  }

  private renderOrderEmail(
    order: OrderEmailData,
    opts: { headerColor: string; title: string; intro: string; extraInfo?: string; cta?: { label: string; href: string } },
  ): string {
    const orderUrl = `${getClientUrl()}/profile?tab=orders&orderId=${encodeURIComponent(order.orderId)}`;
    const orderDate = new Date(order.createdAt).toLocaleDateString("vi-VN", {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

    const itemsHtml = order.items
      .map(
        (item) => `
      <tr style="border-bottom: 1px solid #eee;">
        <td style="padding: 10px; text-align: left;">${escapeHtml(item.productName)}</td>
        <td style="padding: 10px; text-align: center;">x${item.quantity}</td>
        <td style="padding: 10px; text-align: right;">${money(item.price)}</td>
        <td style="padding: 10px; text-align: right; font-weight: bold;">${money(item.subtotal)}</td>
      </tr>`,
      )
      .join("");

    const paymentLabel = order.paymentMethod ? PAYMENT_METHOD_LABELS[order.paymentMethod] || order.paymentMethod : "";
    const paymentState =
      order.paymentStatus === "paid"
        ? "Đã thanh toán"
        : order.paymentStatus === "refunded"
          ? "Đã hoàn tiền"
          : order.paymentStatus === "refund_pending"
            ? "Chờ hoàn tiền"
            : "Chưa thanh toán";

    const cta = opts.cta ?? { label: "Xem chi tiết đơn hàng", href: orderUrl };

    const deliveryDateText = order.deliveryDate
      ? new Date(`${order.deliveryDate}T00:00:00+07:00`).toLocaleDateString("vi-VN", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" })
      : "";
    const deliveryLine =
      deliveryDateText || order.deliverySlotLabel
        ? `<p style="margin: 8px 0; color: #333;"><strong>Thời gian giao:</strong> ${escapeHtml([deliveryDateText, order.deliverySlotLabel].filter(Boolean).join(" · "))}</p>`
        : "";

    const chargeRow = (label: string, value: string, color = "#555") =>
      `<div style="font-size: 14px; color: ${color}; margin-bottom: 6px;"><span style="margin-right: 12px;">${label}:</span><span>${value}</span></div>`;
    const hasBreakdown = order.subtotal != null;
    const chargeLines = hasBreakdown
      ? [
          chargeRow("Tạm tính", money(order.subtotal)),
          order.shippingFee ? chargeRow("Phí giao hàng", money(order.shippingFee)) : chargeRow("Phí giao hàng", "Miễn phí"),
          order.surcharge ? chargeRow("Phụ thu", money(order.surcharge)) : "",
          order.discountAmount
            ? chargeRow(`Giảm giá${order.couponCode ? ` (${escapeHtml(order.couponCode)})` : ""}`, `-${money(order.discountAmount)}`, "#16a34a")
            : "",
        ].join("")
      : "";

    return `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto;">
        <div style="background-color: ${opts.headerColor}; padding: 20px; border-radius: 8px 8px 0 0; text-align: center;">
          <h1 style="color: white; margin: 0; font-size: 24px;">${opts.title}</h1>
        </div>
        <div style="background-color: #f9f9f9; padding: 30px; border: 1px solid #eee;">
          <p style="font-size: 16px; color: #333; margin-bottom: 20px;">Xin chào <strong>${escapeHtml(order.customerName)}</strong>,</p>
          <p style="font-size: 14px; color: #666; line-height: 1.6; margin-bottom: 20px;">${opts.intro}</p>

          <div style="background-color: white; padding: 20px; border-radius: 8px; margin-bottom: 20px; border: 1px solid #eee;">
            <h2 style="color: ${opts.headerColor}; font-size: 18px; margin-top: 0; border-bottom: 2px solid ${opts.headerColor}; padding-bottom: 10px;">📋 Thông tin đơn hàng</h2>
            <div style="margin-top: 15px;">
              <p style="margin: 8px 0; color: #333;"><strong>Mã đơn hàng:</strong> <span style="font-weight: bold; font-family: monospace;">${escapeHtml(order.orderCode)}</span></p>
              <p style="margin: 8px 0; color: #333;"><strong>Ngày đặt hàng:</strong> ${orderDate}</p>
              ${order.recipientName ? `<p style="margin: 8px 0; color: #333;"><strong>Người nhận:</strong> ${escapeHtml(order.recipientName)}</p>` : ""}
              <p style="margin: 8px 0; color: #333;"><strong>Điện thoại:</strong> ${escapeHtml(order.shippingPhone)}</p>
              <p style="margin: 8px 0; color: #333;"><strong>Địa chỉ giao hàng:</strong> ${escapeHtml(order.shippingAddress)}</p>
              ${paymentLabel ? `<p style="margin: 8px 0; color: #333;"><strong>Thanh toán:</strong> ${escapeHtml(paymentLabel)} — ${paymentState}</p>` : ""}
              ${deliveryLine}
              ${order.senderName ? `<p style="margin: 8px 0; color: #333;"><strong>Người gửi:</strong> ${escapeHtml(order.senderName)}${order.isAnonymous ? " (giao ẩn danh)" : ""}</p>` : ""}
              ${order.cardMessage ? `<p style="margin: 8px 0; color: #333;"><strong>Lời nhắn trên thiệp:</strong> <em>${escapeHtml(order.cardMessage)}</em></p>` : ""}
              ${order.note ? `<p style="margin: 8px 0; color: #333;"><strong>Ghi chú:</strong> ${escapeHtml(order.note)}</p>` : ""}
              ${opts.extraInfo ?? ""}
            </div>
          </div>

          <div style="background-color: white; padding: 20px; border-radius: 8px; margin-bottom: 20px; border: 1px solid #eee;">
            <h2 style="color: ${opts.headerColor}; font-size: 18px; margin-top: 0; border-bottom: 2px solid ${opts.headerColor}; padding-bottom: 10px;">🛍️ Chi tiết sản phẩm</h2>
            <table style="width: 100%; border-collapse: collapse; margin-top: 15px;">
              <thead>
                <tr style="background-color: #f0f0f0;">
                  <th style="padding: 10px; text-align: left;">Sản phẩm</th>
                  <th style="padding: 10px; text-align: center;">SL</th>
                  <th style="padding: 10px; text-align: right;">Giá</th>
                  <th style="padding: 10px; text-align: right;">Tổng</th>
                </tr>
              </thead>
              <tbody>${itemsHtml}</tbody>
            </table>
            <div style="margin-top: 20px; padding-top: 20px; border-top: 2px solid ${opts.headerColor}; text-align: right;">
              ${chargeLines}
              <span style="font-size: 16px; font-weight: bold; color: #333; margin-right: 12px;">Tổng cộng:</span>
              <span style="font-size: 22px; font-weight: bold; color: ${opts.headerColor};">${money(order.totalPrice)}</span>
            </div>
          </div>

          <div style="text-align: center; margin: 24px 0;">
            <a href="${cta.href}" style="display: inline-block; background-color: ${opts.headerColor}; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">${cta.label}</a>
          </div>

          <p style="color: #999; margin: 0; font-size: 13px; text-align: center;">Nếu có bất kỳ câu hỏi nào, vui lòng liên hệ với chúng tôi qua hệ thống hỗ trợ trên website.</p>
        </div>
        <div style="background-color: #f0f0f0; padding: 15px; border-radius: 0 0 8px 8px; text-align: center; border: 1px solid #eee; border-top: none;">
          <p style="color: #999; margin: 0; font-size: 12px;">© ${new Date().getFullYear()} ${escapeHtml(this.senderName)}</p>
        </div>
      </div>
    `;
  }

  async send(to: string, subject: string, html: string): Promise<void> {
    try {
      await this.transporter.sendMail({
        from: `"${this.senderName}" <${this.senderEmail}>`,
        to,
        subject,
        html,
      });
    } catch (error: any) {
      logger.error(`[Email] Gửi email tới ${to} thất bại: ${error?.message ?? error}`);
      throw new AppError("Lỗi hệ thống khi gửi email.", 500);
    }
  }
}
