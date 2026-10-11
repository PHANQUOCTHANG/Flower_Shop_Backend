import crypto from "crypto";
import AppError from "@/utils/appError";
import logger from "@/utils/logger";

/**
 * Format ngày → "yyMMdd" theo giờ VN (yêu cầu của ZaloPay cho app_trans_id)
 */
export function formatZalopayTransDate(date: Date): string {
  const vnDate = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return vnDate.getUTCFullYear().toString().slice(2) + pad(vnDate.getUTCMonth() + 1) + pad(vnDate.getUTCDate());
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ZalopayPaymentParams {
  appTransId: string; // txnRef đã sinh sẵn (yyMMdd_xxx, ≤ 40 ký tự)
  orderId: string;
  amount: number; // VNĐ nguyên (ZaloPay KHÔNG nhân 100)
  orderInfo: string;
}

export interface ZalopayCreateOrderResult {
  orderUrl: string;
  appTransId: string;
}

export interface ZalopayCallbackResult {
  isValid: boolean;
  orderId: string;
  appTransId: string;
  zpTransId: string | null;
  amount: number;
  raw: unknown;
}

export interface ZalopayQueryResult {
  isPaid: boolean;
  isProcessing: boolean;
  amount: number;
  zpTransId: string | null;
  raw: unknown;
}

export interface IZalopayService {
  buildAppTransId(orderCode: string, attempt: number, date?: Date): string;
  createOrder(params: ZalopayPaymentParams): Promise<ZalopayCreateOrderResult>;
  verifyCallback(body: { data?: string; mac?: string }): ZalopayCallbackResult;
  queryOrderStatus(appTransId: string): Promise<ZalopayQueryResult>;
}

const FETCH_TIMEOUT_MS = 10_000;

// ─── Service ─────────────────────────────────────────────────────────────────

export class ZalopayService implements IZalopayService {
  private readonly appId: string;
  private readonly key1: string;
  private readonly key2: string;
  private readonly endpoint: string;
  private readonly queryEndpoint: string;
  private readonly callbackUrl: string;
  private readonly redirectUrl: string;
  private readonly appUser = "flowerweb";

  constructor() {
    this.appId = process.env.ZLP_APP_ID || "";
    this.key1 = process.env.ZLP_KEY1 || "";
    this.key2 = process.env.ZLP_KEY2 || "";
    this.endpoint = process.env.ZLP_ENDPOINT || "https://sb-openapi.zalopay.vn/v2/create";
    this.queryEndpoint = process.env.ZLP_QUERY_ENDPOINT || "https://sb-openapi.zalopay.vn/v2/query";
    this.callbackUrl = process.env.ZLP_CALLBACK_URL || "";
    this.redirectUrl = process.env.ZLP_REDIRECT_URL || "http://localhost:3000/order-completed";

    if (!this.appId || !this.key1 || !this.key2) {
      logger.warn("[ZalopayService] ZLP_APP_ID/ZLP_KEY1/ZLP_KEY2 chưa được cấu hình!");
    }
  }

  // app_trans_id phải bắt đầu bằng yyMMdd và duy nhất — ghép mã đơn + lần thử
  buildAppTransId(orderCode: string, attempt: number, date = new Date()): string {
    return `${formatZalopayTransDate(date)}_${orderCode}-${attempt}`.slice(0, 40);
  }

  async createOrder(params: ZalopayPaymentParams): Promise<ZalopayCreateOrderResult> {
    const { appTransId, orderId, amount, orderInfo } = params;

    const appTime = Date.now();
    const roundedAmount = Math.round(amount);
    const item = JSON.stringify([]);
    // embed_data mang orderId để trang kết quả biết hiển thị đơn nào (không dùng để xác nhận tiền)
    const redirectUrlWithOrderId = `${this.redirectUrl}${this.redirectUrl.includes("?") ? "&" : "?"}id=${orderId}&gateway=zalopay`;
    const embedData = JSON.stringify({ orderId, redirecturl: redirectUrlWithOrderId });

    const signData = [this.appId, appTransId, this.appUser, roundedAmount, appTime, embedData, item].join("|");
    const mac = crypto.createHmac("sha256", this.key1).update(signData).digest("hex");

    const body = new URLSearchParams({
      app_id: this.appId,
      app_trans_id: appTransId,
      app_user: this.appUser,
      app_time: String(appTime),
      amount: String(roundedAmount),
      item,
      embed_data: embedData,
      description: orderInfo,
      bank_code: "",
      mac,
      ...(this.callbackUrl ? { callback_url: this.callbackUrl } : {}),
    });

    const result = (await this.post(this.endpoint, body)) as {
      return_code: number;
      return_message: string;
      sub_return_message?: string;
      order_url?: string;
    };

    if (result.return_code !== 1 || !result.order_url) {
      throw new AppError(`Tạo đơn ZaloPay thất bại: ${result.sub_return_message || result.return_message}`, 502);
    }

    return { orderUrl: result.order_url, appTransId };
  }

  verifyCallback(body: { data?: string; mac?: string }): ZalopayCallbackResult {
    const { data, mac } = body;
    const invalid: ZalopayCallbackResult = { isValid: false, orderId: "", appTransId: "", zpTransId: null, amount: 0, raw: body };

    if (!data || !mac) return invalid;

    const expectedMac = crypto.createHmac("sha256", this.key2).update(data).digest("hex");
    if (!this.safeCompare(mac, expectedMac)) return invalid;

    try {
      const parsed = JSON.parse(data) as {
        app_trans_id: string;
        zp_trans_id?: number | string;
        amount: number;
        embed_data?: string;
      };
      const embed = JSON.parse(parsed.embed_data || "{}") as { orderId?: string };

      return {
        isValid: true,
        orderId: embed.orderId || "",
        appTransId: parsed.app_trans_id,
        zpTransId: parsed.zp_trans_id != null ? String(parsed.zp_trans_id) : null,
        amount: Number(parsed.amount || 0),
        raw: parsed,
      };
    } catch {
      return invalid;
    }
  }

  async queryOrderStatus(appTransId: string): Promise<ZalopayQueryResult> {
    const signData = `${this.appId}|${appTransId}|${this.key1}`;
    const mac = crypto.createHmac("sha256", this.key1).update(signData).digest("hex");

    const body = new URLSearchParams({ app_id: this.appId, app_trans_id: appTransId, mac });
    const result = (await this.post(this.queryEndpoint, body)) as {
      return_code: number;
      amount?: number;
      zp_trans_id?: number | string;
    };

    // return_code: 1 = thành công, 2 = thất bại, 3 = đang xử lý
    return {
      isPaid: result.return_code === 1,
      isProcessing: result.return_code === 3,
      amount: Number(result.amount || 0),
      zpTransId: result.zp_trans_id != null ? String(result.zp_trans_id) : null,
      raw: result,
    };
  }

  private async post(url: string, body: URLSearchParams): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: controller.signal,
      });
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  private safeCompare(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }
}
