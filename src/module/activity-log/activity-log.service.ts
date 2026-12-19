import { ActivityLog } from "@prisma/client";
import { IActivityLogRepository, ActivityLogCreate, ActivityLogQuery } from "./activity-log.repository";
import logger from "@/utils/logger";

// Nhãn tiếng Việt cho từng loại nhật ký (frontend dùng chung qua GET /activity-logs/types)
export const ACTIVITY_LOG_TYPES: Record<string, string> = {
  ORDER_CREATED: "Đơn hàng mới",
  ORDER_STATUS_CHANGED: "Đổi trạng thái đơn",
  ORDER_CANCELLED: "Huỷ đơn hàng",
  PAYMENT_MARKED_PAID: "Ghi nhận đã thu tiền",
  PAYMENT_REFUND_PENDING: "Cần hoàn tiền",
  PAYMENT_REFUNDED: "Đã hoàn tiền",
  PRODUCT_CREATED: "Tạo sản phẩm",
  PRODUCT_UPDATED: "Sửa sản phẩm",
  PRODUCT_PRICE_CHANGED: "Đổi giá sản phẩm",
  PRODUCT_DELETED: "Xoá sản phẩm",
  PRODUCT_RESTORED: "Khôi phục sản phẩm",
  PRODUCT_BULK_UPDATED: "Sửa hàng loạt sản phẩm",
  CATEGORY_CHANGED: "Thay đổi danh mục",
  CAMPAIGN_CHANGED: "Thay đổi chiến dịch",
  COUPON_CHANGED: "Thay đổi mã giảm giá",
  SETTING_UPDATED: "Đổi cài đặt",
  USER_BLOCKED: "Khoá tài khoản",
  USER_UNBLOCKED: "Mở khoá tài khoản",
  USER_ROLE_CHANGED: "Đổi vai trò",
  USER_CREATED: "Tạo tài khoản",
  REVIEW_MODERATED: "Kiểm duyệt đánh giá",
};

export interface AuditActor {
  id?: string | null;
  type: "CUSTOMER" | "ADMIN" | "SYSTEM";
}

export interface IActivityLogService {
  // Tương thích ngược (đơn hàng cũ gọi create)
  create(data: { type: string; message: string; data?: object }): Promise<ActivityLog>;
  // Ghi nhật ký có người thực hiện + đối tượng; không bao giờ ném lỗi ra ngoài
  record(entry: ActivityLogCreate): Promise<void>;
  findAll(query: ActivityLogQuery, viewerId: string): Promise<any>;
  markAsRead(id: string, viewerId: string): Promise<boolean>;
  markAllAsRead(viewerId: string): Promise<number>;
  countUnread(viewerId: string): Promise<number>;
  cleanupOld(months?: number): Promise<number>;
}

export class ActivityLogService implements IActivityLogService {
  constructor(private readonly repo: IActivityLogRepository) {}

  async create(data: { type: string; message: string; data?: object }) {
    return this.repo.create(data);
  }

  async record(entry: ActivityLogCreate): Promise<void> {
    try {
      await this.repo.create(entry);
    } catch (error: any) {
      logger.warn(`[Audit] Không ghi được nhật ký ${entry.type}: ${error.message}`);
    }
  }

  async findAll(query: ActivityLogQuery, viewerId: string) {
    return this.repo.findAll(query, viewerId);
  }

  async markAsRead(id: string, viewerId: string) {
    return this.repo.markAsRead(id, viewerId);
  }

  async markAllAsRead(viewerId: string) {
    return this.repo.markAllAsRead(viewerId);
  }

  async countUnread(viewerId: string) {
    return this.repo.countUnread(viewerId);
  }

  async cleanupOld(months = 12): Promise<number> {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - months);
    return this.repo.deleteOlderThan(cutoff);
  }
}
