import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import AppError from "../utils/appError";
import { JwtPayload } from "@/types/express";
import { getCache, setCache } from "@/utils/cache";

// Lấy JWT secret từ environment variable
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is not defined in environment variables");
}

// Trích xuất token từ header Authorization
const extractTokenFromHeader = (
  authHeader: string | undefined,
): string | null => {
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }
  const token = authHeader.split(" ")[1];
  return token || null;
};

const verifyJWT = (token: string): JwtPayload => {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
};

// Xác thực người dùng thông qua JWT token
// SECURITY: Kiểm tra cả blacklist Redis để đảm bảo token đã logout không thể dùng lại
export const requireAuth = async (
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const token = extractTokenFromHeader(req.headers.authorization);
    if (!token) {
      return next(new AppError("Unauthorized", 401));
    }

    const isBlacklisted = await getCache<string>(`auth:blacklist:${token}`);
    if (isBlacklisted) {
      return next(new AppError("Token đã bị thu hồi, vui lòng đăng nhập lại", 401));
    }

    const payload = verifyJWT(token);

    // Tài khoản vừa bị khoá/đổi quyền: cờ ngắn hạn trong cache chặn ngay cả khi access
    // token chưa hết hạn (refresh token đã bị thu hồi nên không gia hạn được)
    const revoked = await getCache<string>(`auth:revoked:${payload.userId}`);
    if (revoked) {
      return next(new AppError("Phiên đăng nhập đã bị thu hồi, vui lòng đăng nhập lại", 401));
    }

    req.user = payload;
    next();
  } catch {
    next(new AppError("Invalid or expired token", 401));
  }
};

// Đặt cờ thu hồi phiên cho một người dùng (khoá tài khoản, đổi vai trò, xoá)
export const markSessionsRevoked = async (userId: string): Promise<void> => {
  // Bằng thời hạn access token (15 phút) + dự phòng
  await setCache(`auth:revoked:${userId}`, "1", 20 * 60, { jitter: false });
};

// Gắn req.user nếu có token hợp lệ; KHÔNG lỗi khi thiếu/sai token.
// Dùng cho route công khai cần biết người gọi là admin hay khách (vd. lọc sản phẩm nháp).
export const optionalAuth = async (
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  const token = extractTokenFromHeader(req.headers.authorization);
  if (!token) return next();
  try {
    const isBlacklisted = await getCache<string>(`auth:blacklist:${token}`);
    if (!isBlacklisted) {
      req.user = verifyJWT(token);
    }
  } catch {
    // Token hỏng/hết hạn → coi như khách vãng lai
  }
  next();
};

// Kiểm tra quyền truy cập của người dùng dựa trên role
export const requireRole = (...roles: string[]) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError("Unauthorized", 401));
    }
    if (!roles.includes(req.user.role)) {
      return next(new AppError("Forbidden", 403));
    }
    next();
  };
};

// Người dùng có vai trò quản trị (ADMIN hoặc STAFF)
export const isStaffRole = (role?: string): boolean =>
  role === "ADMIN" || role === "STAFF";
