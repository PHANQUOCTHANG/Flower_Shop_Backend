import prisma from "@/lib/prisma";
import { AuthService, IAuthService } from "@/module/auth/auth.service";
import { EmailService, IEmailService } from "@/module/auth/email/email.service";
import {
  IOtpRepository,
  OtpRepository,
} from "@/module/auth/otp/otp.repository";
import { IOtpService, OtpService } from "@/module/auth/otp/otp.service";
import {
  IRefreshTokenRepository,
  RefreshTokenRepository,
} from "@/module/auth/refreshToken/refreshToken.repository";
import {
  AddressRepository,
  IAddressRepository,
} from "@/module/address/address.repository";
import {
  AddressService,
  IAddressService,
} from "@/module/address/address.service";
import { CartRepository, ICartRepository } from "@/module/cart/cart.repository";
import { CartService, ICartService } from "@/module/cart/cart.service";
import {
  CategoryRepository,
  ICategoryRepository,
} from "@/module/category/category.repository";
import { CategoryService, ICategoryService } from "@/module/category/category.service";
import { ChatRepository, IChatRepository } from "@/module/chat/chat.repository";
import { ChatService, IChatService } from "@/module/chat/chat.service";
import {
  IOrderRepository,
  OrderRepository,
} from "@/module/order/order.repository";
import { IOrderService, OrderService } from "@/module/order/order.service";
import {
  CampaignRepository,
  ICampaignRepository,
} from "@/module/campaign/campaign.repository";
import { CampaignService, ICampaignService } from "@/module/campaign/campaign.service";
import { ImageService, IImageService } from "@/module/product/image.service";
import { ISalePricingService, SalePricingService } from "@/module/campaign/sale-pricing.service";
import {
  IProductRepository,
  ProductRepository,
} from "@/module/product/product.repository";
import { ProductService, IProductService } from "@/module/product/product.service";
import { IUserRepository, UserRepository } from "@/module/user/user.repository";
import { UserService, IUserService } from "@/module/user/user.service";
import { IReviewService, ReviewService } from "@/module/review/review.service";
import {
  IReviewRepository,
  ReviewRepository,
} from "@/module/review/review.repository";
import { ReviewImageService, IReviewImageService } from "@/module/review/review.image.service";
import {
  IActivityLogRepository,
  ActivityLogRepository,
} from "@/module/activity-log/activity-log.repository";
import {
  IActivityLogService,
  ActivityLogService,
} from "@/module/activity-log/activity-log.service";
import {
  IWishlistRepository,
  WishlistRepository,
} from "@/module/wishlist/wishlist.repository";
import {
  IWishlistService,
  WishlistService,
} from "@/module/wishlist/wishlist.service";
import { VnpayService, IVnpayService } from "@/module/vnpay/vnpay.service";
import { ZalopayService, IZalopayService } from "@/module/zalopay/zalopay.service";
import {
  INotificationService,
  NotificationService,
} from "@/module/notification/notification.service";
import { DeliveryService, IDeliveryService } from "@/module/delivery/delivery.service";
import { IReportRepository, ReportRepository } from "@/module/report/report.repository";
import { IReportService, ReportService } from "@/module/report/report.service";
import { ShippingService, IShippingService } from "@/module/shipping/shipping.service";
import { CouponService, ICouponService } from "@/module/coupon/coupon.service";
import { IOrderPricingService, OrderPricingService } from "@/module/order/pricing.service";

// Nhật ký hoạt động (khai báo sớm — mọi service quản trị ghi audit qua đây)
const activityLogRepository: IActivityLogRepository = new ActivityLogRepository(prisma);
export const activityLogService: IActivityLogService = new ActivityLogService(activityLogRepository);

// Email
export const emailService: IEmailService = new EmailService();

// Refresh Token (khai báo sớm — UserService cần để thu hồi phiên khi khoá/đổi quyền)
export const refreshTokenRepository: IRefreshTokenRepository =
  new RefreshTokenRepository(prisma);

// User
const userRepository: IUserRepository = new UserRepository(prisma);
export const userService: IUserService = new UserService(
  userRepository,
  refreshTokenRepository,
  emailService,
  activityLogService,
);

// Campaign (khai báo sớm — giá sale dùng ở Product/Cart/Wishlist)
const campaignRepository: ICampaignRepository = new CampaignRepository(prisma);
export const campaignService: ICampaignService = new CampaignService(campaignRepository, activityLogService);
export const salePricingService: ISalePricingService = new SalePricingService(campaignRepository);

// Product
const productRepository: IProductRepository = new ProductRepository(prisma);
export const imageService: IImageService = new ImageService();
export const productService: IProductService = new ProductService(
  productRepository,
  imageService,
  salePricingService,
  campaignRepository,
  activityLogService,
);

// Category
const categoryRepository: ICategoryRepository = new CategoryRepository(prisma);
export const categoryService: ICategoryService = new CategoryService(categoryRepository, activityLogService);

// Otp
const otpRepository: IOtpRepository = new OtpRepository(prisma);
export const otpService: IOtpService = new OtpService(
  otpRepository,
  userRepository,
);

// Auth
export const authService: IAuthService = new AuthService(
  userRepository,
  refreshTokenRepository,
  otpRepository,
  otpService,
);

// Cart
const cartRepository: ICartRepository = new CartRepository(prisma);
export const cartService: ICartService = new CartService(
  cartRepository,
  productRepository,
  salePricingService,
);

// Thông báo (email qua hàng đợi)
export const notificationService: INotificationService = new NotificationService(emailService);

// Cổng thanh toán (khai báo trước Order vì OrderService phụ thuộc vào chúng)
export const vnpayService: IVnpayService = new VnpayService();
export const zalopayService: IZalopayService = new ZalopayService();

// GĐ3: giao hàng theo khung giờ, phí ship theo vùng, mã giảm giá, tính tiền đơn
export const deliveryService: IDeliveryService = new DeliveryService();
export const shippingService: IShippingService = new ShippingService(prisma);
export const couponService: ICouponService = new CouponService(prisma, activityLogService);
export const orderPricingService: IOrderPricingService = new OrderPricingService(
  salePricingService,
  shippingService,
  deliveryService,
  couponService,
);

// Order
const orderRepository: IOrderRepository = new OrderRepository(prisma);
export const orderService: IOrderService = new OrderService(
  orderRepository,
  cartRepository,
  userRepository,
  activityLogService,
  notificationService,
  orderPricingService,
  couponService,
  vnpayService,
  zalopayService,
);

// Chat
const chatRepository: IChatRepository = new ChatRepository(prisma);
export const chatService: IChatService = new ChatService(
  chatRepository,
  prisma,
);

// Address
const addressRepository: IAddressRepository = new AddressRepository(prisma);
export const addressService: IAddressService = new AddressService(
  addressRepository,
);

// Review
const reviewRepository: IReviewRepository = new ReviewRepository(prisma);
export const reviewImageService: IReviewImageService = new ReviewImageService();
export const reviewService: IReviewService = new ReviewService(
  reviewRepository,
  reviewImageService,
);

// Wishlist
const wishlistRepository: IWishlistRepository = new WishlistRepository(prisma);
export const wishlistService: IWishlistService = new WishlistService(
  wishlistRepository,
);

// Báo cáo
const reportRepository: IReportRepository = new ReportRepository(prisma);
export const reportService: IReportService = new ReportService(reportRepository);


