import { Application } from "express";
import userRoute from "@/module/user/user.route";
import productRoute from "@/module/product/product.route";
import categoryRoute from "@/module/category/category.route";
import authRoute from "@/module/auth/auth.routes";
import orderRoute from "@/module/order/order.route";
import cartRoute from "@/module/cart/cart.route";
import chatRoute from "@/module/chat/chat.route";
import addressRouter from "@/module/address/address.route";
import { requireAuth } from "@/middleware/auth.middleware";
import reviewRoute from "@/module/review/review.route";
import activityLogRoute from "@/module/activity-log/activity-log.route";
import settingRoute from "@/module/setting/setting.route";
import vnpayRoute from "@/module/vnpay/vnpay.route";
import zalopayRoute from "@/module/zalopay/zalopay.route";
import campaignRoute from "@/module/campaign/campaign.route";
import wishlistRoute from "@/module/wishlist/wishlist.route";
import deliveryRoute from "@/module/delivery/delivery.route";
import shippingRoute from "@/module/shipping/shipping.route";
import locationRoute from "@/module/location/location.route";
import couponRoute from "@/module/coupon/coupon.route";
import reportRoute from "@/module/report/report.route";


const clientRoute = (app: Application) => {
  const path = "/api/v1";
  app.use(path + "/users", requireAuth, userRoute);
  app.use(path + "/products", productRoute);
  app.use(path + "/categories", categoryRoute);
  app.use(path + "/auth", authRoute);
  app.use(path + "/cart", requireAuth, cartRoute);
  app.use(path + "/orders", requireAuth, orderRoute);
  app.use(path + "/addresses", requireAuth, addressRouter);
  app.use(path + "/chats", requireAuth, chatRoute);
  app.use(path + "/reviews", reviewRoute);
  app.use(path + "/activity-logs", requireAuth, activityLogRoute);
  app.use(path + "/settings", settingRoute);
  app.use(path + "/vnpay", vnpayRoute); // Không cần auth — VNPay gọi trực tiếp
  app.use(path + "/zalopay", zalopayRoute); // Không cần auth — ZaloPay gọi trực tiếp
  app.use(path + "/wishlist", requireAuth, wishlistRoute);
  app.use(path + "/campaigns", campaignRoute);
  // GĐ3
  app.use(path + "/delivery", deliveryRoute);
  app.use(path + "/shipping", shippingRoute);
  app.use(path + "/locations", locationRoute);
  app.use(path + "/coupons", couponRoute);
  // GĐ4
  app.use(path + "/reports", reportRoute);
};

export default clientRoute;
