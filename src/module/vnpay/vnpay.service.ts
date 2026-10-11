import crypto from "crypto";
import logger from "@/utils/logger";

/**
 * Format Date → "yyyyMMddHHmmss" theo giờ Việt Nam (yêu cầu của VNPay)
 */
export function formatVnpayDate(date: Date): string {
  const vnDate = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    vnDate.getUTCFullYear().toString() +
    pad(vnDate.getUTCMonth() + 1) +
    pad(vnDate.getUTCDate()) +
    pad(vnDate.getUTCHours()) +
    pad(vnDate.getUTCMinutes()) +
    pad(vnDate.getUTCSeconds())
  );
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface VnpayPaymentParams {
  txnRef: string; // mã giao dịch phía shop — mỗi lần thử một mã
  amount: number; // VNĐ (chưa nhân 100)
  orderInfo: string;
  ipAddress: string;
}

export interface VnpayVerifyResult {
  isValid: boolean;
  txnRef: string;
  responseCode: string;
  transactionStatus: string;
  transactionNo: string;
  amount: number;
}

export interface VnpayQueryResult {
  isPaid: boolean;
  amount: number;
  transactionNo: string | null;
  raw: unknown;
}

export interface IVnpayService {
  createPaymentUrl(params: VnpayPaymentParams): string;
  verifyReturnUrl(query: Record<string, string>): VnpayVerifyResult;
  verifyIpn(query: Record<string, string>): VnpayVerifyResult;
  // Truy vấn kết quả giao dịch (querydr) — dùng khi IPN chưa tới
  queryTransaction(txnRef: string, createdAt: Date): Promise<VnpayQueryResult>;
}

const FETCH_TIMEOUT_MS = 10_000;

// ─── Service ─────────────────────────────────────────────────────────────────

export class VnpayService implements IVnpayService {
  private readonly tmnCode: string;
  private readonly hashSecret: string;
  private readonly vnpUrl: string;
  private readonly apiUrl: string;
  private readonly returnUrl: string;

  constructor() {
    this.tmnCode = process.env.VNP_TMN_CODE || "";
    this.hashSecret = process.env.VNP_HASH_SECRET || "";
    this.vnpUrl = process.env.VNP_URL || "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html";
    this.apiUrl = process.env.VNP_API_URL || "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction";
    this.returnUrl = process.env.VNP_RETURN_URL || "http://localhost:5000/api/v1/vnpay/return";

    if (!this.tmnCode || !this.hashSecret) {
      logger.warn("[VnpayService] VNP_TMN_CODE hoặc VNP_HASH_SECRET chưa được cấu hình!");
    }
  }

  createPaymentUrl(params: VnpayPaymentParams): string {
    const { txnRef, amount, orderInfo, ipAddress } = params;

    const now = new Date();
    const createDate = formatVnpayDate(now);
    const expireDate = formatVnpayDate(new Date(now.getTime() + 15 * 60 * 1000));

    const vnpParams: Record<string, string> = {
      vnp_Version: "2.1.0",
      vnp_Command: "pay",
      vnp_TmnCode: this.tmnCode,
      vnp_Locale: "vn",
      vnp_CurrCode: "VND",
      vnp_TxnRef: txnRef,
      vnp_OrderInfo: orderInfo,
      vnp_OrderType: "other",
      vnp_Amount: String(Math.round(amount * 100)),
      vnp_ReturnUrl: this.returnUrl,
      vnp_IpAddr: ipAddress,
      vnp_CreateDate: createDate,
      vnp_ExpireDate: expireDate,
    };

    const sortedParams = this.sortObject(vnpParams);
    const signData = new URLSearchParams(sortedParams).toString();
    const signed = crypto.createHmac("sha512", this.hashSecret).update(Buffer.from(signData, "utf-8")).digest("hex");
    sortedParams["vnp_SecureHash"] = signed;

    return `${this.vnpUrl}?${new URLSearchParams(sortedParams).toString()}`;
  }

  verifyReturnUrl(query: Record<string, string>): VnpayVerifyResult {
    return this.verifyChecksum(query);
  }

  verifyIpn(query: Record<string, string>): VnpayVerifyResult {
    return this.verifyChecksum(query);
  }

  // https://sandbox.vnpayment.vn/apis/docs/truy-van-hoan-tien/querydr&refund.html
  async queryTransaction(txnRef: string, createdAt: Date): Promise<VnpayQueryResult> {
    const requestId = crypto.randomUUID().replace(/-/g, "").slice(0, 32);
    const version = "2.1.0";
    const command = "querydr";
    const orderInfo = `Truy van giao dich ${txnRef}`;
    const transactionDate = formatVnpayDate(createdAt);
    const createDate = formatVnpayDate(new Date());
    const ipAddr = "127.0.0.1";

    const signData = [requestId, version, command, this.tmnCode, txnRef, transactionDate, createDate, ipAddr, orderInfo].join("|");
    const secureHash = crypto.createHmac("sha512", this.hashSecret).update(Buffer.from(signData, "utf-8")).digest("hex");

    const body = {
      vnp_RequestId: requestId,
      vnp_Version: version,
      vnp_Command: command,
      vnp_TmnCode: this.tmnCode,
      vnp_TxnRef: txnRef,
      vnp_OrderInfo: orderInfo,
      vnp_TransactionDate: transactionDate,
      vnp_CreateDate: createDate,
      vnp_IpAddr: ipAddr,
      vnp_SecureHash: secureHash,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(this.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const result = (await response.json()) as Record<string, string>;
      const isPaid = result.vnp_ResponseCode === "00" && result.vnp_TransactionStatus === "00";
      return {
        isPaid,
        amount: Number(result.vnp_Amount || 0) / 100,
        transactionNo: result.vnp_TransactionNo || null,
        raw: result,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private verifyChecksum(query: Record<string, string>): VnpayVerifyResult {
    const secureHash = query["vnp_SecureHash"];

    const verifyParams = { ...query };
    delete verifyParams["vnp_SecureHash"];
    delete verifyParams["vnp_SecureHashType"];

    const sortedParams = this.sortObject(verifyParams);
    const signData = new URLSearchParams(sortedParams).toString();
    const signed = crypto.createHmac("sha512", this.hashSecret).update(Buffer.from(signData, "utf-8")).digest("hex");

    return {
      isValid: this.safeCompare(secureHash, signed),
      txnRef: query["vnp_TxnRef"] || "",
      responseCode: query["vnp_ResponseCode"] || "",
      transactionStatus: query["vnp_TransactionStatus"] || "",
      transactionNo: query["vnp_TransactionNo"] || "",
      amount: Number(query["vnp_Amount"] || 0) / 100,
    };
  }

  private safeCompare(a?: string, b?: string): boolean {
    if (!a || !b) return false;
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  private sortObject(obj: Record<string, string>): Record<string, string> {
    const sorted: Record<string, string> = {};
    for (const key of Object.keys(obj).sort()) sorted[key] = obj[key];
    return sorted;
  }
}
