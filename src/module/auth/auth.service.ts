import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import AppError from "@/utils/appError";
import { IUserRepository } from "@/module/user/user.repository";
import { IRefreshTokenRepository } from "@/module/auth/refreshToken/refreshToken.repository";
import { IOtpRepository } from "@/module/auth/otp/otp.repository";
import { IOtpService } from "@/module/auth/otp/otp.service";
import {
  LoginRequest,
  RegisterRequest,
  ResetPasswordRequest,
  ChangePasswordRequest,
} from "./auth.request";
import { AuthResponseDto } from "./auth.response";
import { setCache, deleteCache } from "@/utils/cache";
import { OAuth2Client } from "google-auth-library";
import { User } from "@prisma/client";
import { permissionsOf } from "@/config/permissions";

// Kết quả nội bộ — thêm refreshTokenExpiresAt để controller set cookie chính xác
interface AuthResult {
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: User;
  rememberMe: boolean;
}

export interface IAuthService {
  register(dto: RegisterRequest): Promise<{ message: string }>;
  verifyRegistration(email: string, otp: string): Promise<AuthResponseDto>;
  // requireStaff = true: chỉ ADMIN/STAFF (trang đăng nhập quản trị)
  login(dto: LoginRequest, userAgent?: string | null, requireStaff?: boolean): Promise<AuthResponseDto>;
  loginWithGoogle(idToken: string, userAgent?: string | null): Promise<AuthResponseDto>;
  refresh(refreshToken: string, userAgent?: string | null): Promise<AuthResponseDto>;
  logout(refreshToken: string, accessToken?: string): Promise<void>;
  resetPassword(dto: ResetPasswordRequest): Promise<void>;
  changePassword(userId: string, dto: ChangePasswordRequest): Promise<void>;
  me(userId: string): Promise<MeResponse>;
}

export interface MeResponse {
  id: string;
  fullName: string;
  email: string;
  role: string;
  phone: string | null;
  avatar: string | null;
  hasPassword: boolean;
  permissions: string[];
  createdAt: string;
}

// Cửa sổ dung thứ khi xoay vòng refresh token (nhiều tab refresh gần như cùng lúc)
const ROTATION_GRACE_MS = 10_000;

// Một chỗ duy nhất quyết định tài khoản có được đăng nhập/giữ phiên hay không
export const assertUserCanLogin = (user: User | null): User => {
  if (!user || user.deletedAt) {
    throw new AppError("Tài khoản không tồn tại", 401);
  }
  if (user.blockedAt) {
    throw new AppError("Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.", 403);
  }
  if (!user.isActive) {
    throw new AppError("Tài khoản chưa được kích hoạt. Vui lòng xác thực email.", 403);
  }
  return user;
};

export class AuthService implements IAuthService {
  private readonly CACHE_KEY_BLACKLIST = "auth:blacklist:";

  constructor(
    private readonly userRepo: IUserRepository,
    private readonly refreshRepo: IRefreshTokenRepository,
    private readonly otpRepo: IOtpRepository,
    private readonly otpService: IOtpService,
  ) {}

  async register(dto: RegisterRequest): Promise<{ message: string }> {
    const existed = await this.userRepo.findByEmail(dto.email);

    // Chỉ cho đăng ký lại khi tài khoản cũ chưa từng xác thực email và không bị khoá.
    // Tài khoản đã xác thực (dù đang bị khoá) → báo trùng, không cho ghi đè.
    if (existed && (existed.emailVerified || existed.isActive || existed.blockedAt)) {
      throw new AppError("Email đã tồn tại trên hệ thống", 409);
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);

    let user: User;
    if (existed) {
      user = await this.userRepo.updateByEmail(dto.email, {
        fullName: dto.fullName,
        password: hashedPassword,
        phone: dto.phone,
      });
    } else {
      user = await this.userRepo.create({
        ...dto,
        password: hashedPassword,
        role: "CUSTOMER",
        isActive: false, // Kích hoạt sau khi xác thực OTP
        emailVerified: false,
      });
    }

    await this.otpService.send(user.email, "REGISTER");

    return { message: "Vui lòng kiểm tra email để nhận mã xác thực (OTP)." };
  }

  async verifyRegistration(email: string, otp: string): Promise<AuthResponseDto> {
    const user = await this.userRepo.findByEmail(email);
    if (!user) throw new AppError("Người dùng không tồn tại", 404);
    if (user.blockedAt) {
      throw new AppError("Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.", 403);
    }
    if (user.emailVerified && user.isActive) {
      throw new AppError("Tài khoản đã được kích hoạt, vui lòng đăng nhập.", 400);
    }

    // Chỉ chấp nhận OTP mục đích REGISTER
    await this.otpService.verifyRegister(email, otp);

    const activated = await this.userRepo.updateByEmail(email, {
      isActive: true,
      emailVerified: true,
    });

    return this.toAuthResponse(await this.generateAuthResult(activated, false));
  }

  async login(dto: LoginRequest, userAgent?: string | null, requireStaff = false): Promise<AuthResponseDto> {
    const user = await this.userRepo.findByEmail(dto.email);
    if (!user || !user.password) {
      // Nhân viên mới chưa đặt mật khẩu → hướng dẫn rõ thay vì "sai mật khẩu"
      if (user && !user.password && requireStaff && (user.role === "ADMIN" || user.role === "STAFF")) {
        throw new AppError("Tài khoản chưa đặt mật khẩu. Vui lòng dùng Quên mật khẩu để tạo mật khẩu.", 401);
      }
      throw new AppError("Email hoặc mật khẩu không chính xác", 401);
    }

    const isValid = await bcrypt.compare(dto.password, user.password);
    if (!isValid) {
      throw new AppError("Email hoặc mật khẩu không chính xác", 401);
    }

    assertUserCanLogin(user);

    // Trang đăng nhập admin chỉ chấp nhận vai trò quản trị — kiểm trước khi phát token
    if ((requireStaff || (dto.role && dto.role !== "CUSTOMER")) && user.role === "CUSTOMER") {
      throw new AppError("Tài khoản này không có quyền truy cập trang quản trị", 403);
    }

    await this.userRepo.updateById(user.id, { lastLogin: new Date() }).catch(() => null);

    return this.toAuthResponse(await this.generateAuthResult(user, !!dto.rememberMe, userAgent));
  }

  async loginWithGoogle(idToken: string, userAgent?: string | null): Promise<AuthResponseDto> {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      throw new AppError("Google Client ID chưa được cấu hình", 500);
    }

    // Chỉ chấp nhận ID token có audience đúng là app này — access token của
    // một ứng dụng Google khác không thể dùng để đăng nhập.
    const client = new OAuth2Client(clientId);
    let payload;
    try {
      const ticket = await client.verifyIdToken({ idToken, audience: clientId });
      payload = ticket.getPayload();
    } catch {
      throw new AppError("Token Google không hợp lệ hoặc đã hết hạn", 401);
    }

    if (!payload?.email || !payload.sub) {
      throw new AppError("Không lấy được thông tin email từ Google", 400);
    }
    if (payload.email_verified === false) {
      throw new AppError("Email Google của bạn chưa được xác minh", 401);
    }

    const { email, sub: googleId, name, picture } = payload;

    let user = await this.userRepo.findByEmail(email);

    if (user) {
      if (user.blockedAt) {
        throw new AppError("Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.", 403);
      }
      // Tài khoản local chưa xác thực email: Google đã xác minh email này → kích hoạt
      if (user.provider !== "GOOGLE" || !user.providerId || !user.isActive) {
        user = await this.userRepo.updateByEmail(email, {
          provider: "GOOGLE",
          providerId: googleId,
          isActive: true,
          emailVerified: true,
          ...(user.avatar ? {} : { avatar: picture }),
        });
      }
    } else {
      user = await this.userRepo.create({
        email,
        fullName: name || "Google User",
        provider: "GOOGLE",
        providerId: googleId,
        avatar: picture,
        role: "CUSTOMER",
        isActive: true,
        emailVerified: true,
      });
    }

    assertUserCanLogin(user);
    await this.userRepo.updateById(user.id, { lastLogin: new Date() }).catch(() => null);

    return this.toAuthResponse(await this.generateAuthResult(user, true, userAgent));
  }

  async refresh(refreshToken: string, userAgent?: string | null): Promise<AuthResponseDto> {
    if (!refreshToken) throw new AppError("Không tìm thấy Refresh Token", 401);

    const refreshSecret = process.env.JWT_REFRESH_SECRET;

    let decoded: { userId?: string; rememberMe?: boolean };
    try {
      decoded = jwt.verify(refreshToken, refreshSecret as string) as typeof decoded;
    } catch {
      throw new AppError("Refresh Token không hợp lệ hoặc đã hết hạn", 401);
    }

    // Luôn tra DB (token có index unique) — không tin cache để thu hồi có hiệu lực ngay
    const stored = await this.refreshRepo.findByToken(refreshToken);
    if (!stored) throw new AppError("Phiên làm việc hết hạn", 401);

    // Token đã bị xoay vòng: nhiều tab cùng refresh trong vài giây → trả lại token mới
    // đã cấp thay vì đăng xuất; dùng lại sau cửa sổ dung thứ → coi là bị đánh cắp.
    if (stored.revoked && stored.replacedByToken && stored.replacedAt) {
      const ageMs = Date.now() - stored.replacedAt.getTime();
      if (ageMs <= ROTATION_GRACE_MS) {
        const replacement = await this.refreshRepo.findValid(stored.replacedByToken);
        const user = await this.userRepo.findById(stored.userId);
        if (replacement && user) {
          assertUserCanLogin(user);
          return this.toAuthResponse(this.issueAccessToken(user, replacement.token, replacement.expiresAt, !!decoded.rememberMe));
        }
      } else {
        await this.refreshRepo.revokeAllByUser(stored.userId);
        throw new AppError("Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại", 401);
      }
    }

    if (stored.revoked || stored.expiresAt <= new Date()) {
      throw new AppError("Phiên làm việc hết hạn", 401);
    }

    const user = await this.userRepo.findById(stored.userId);
    // Tài khoản bị khoá/xoá/hạ quyền → phiên cũ không được gia hạn
    assertUserCanLogin(user);

    const result = await this.generateAuthResult(user!, !!decoded.rememberMe, userAgent);
    await this.refreshRepo.rotate(refreshToken, result.refreshToken);
    return this.toAuthResponse(result);
  }

  // Cấp access token mới cho refresh token hiện có (không xoay vòng)
  private issueAccessToken(user: User, refreshToken: string, refreshTokenExpiresAt: Date, rememberMe: boolean): AuthResult {
    const accessSecret = process.env.JWT_SECRET;
    if (!accessSecret) throw new AppError("Lỗi cấu hình JWT", 500);
    const accessToken = jwt.sign({ userId: user.id, role: user.role, rememberMe }, accessSecret, { expiresIn: "15m" });
    return { accessToken, refreshToken, refreshTokenExpiresAt, user, rememberMe };
  }

  async logout(refreshToken: string, accessToken?: string): Promise<void> {
    if (refreshToken) {
      await this.refreshRepo.revoke(refreshToken);
    }

    if (accessToken) {
      const decoded = jwt.decode(accessToken) as { exp?: number } | null;
      const exp = decoded?.exp;
      if (exp) {
        const remainingTime = exp - Math.floor(Date.now() / 1000);
        if (remainingTime > 0) {
          await setCache(
            `${this.CACHE_KEY_BLACKLIST}${accessToken}`,
            "true",
            remainingTime,
            { jitter: false },
          );
        }
      }
    }
  }

  // Đặt lại mật khẩu bằng resetToken (nhận được sau khi xác thực OTP quên mật khẩu)
  async resetPassword(dto: ResetPasswordRequest): Promise<void> {
    const resetSecret = process.env.JWT_RESET_SECRET;
    if (!resetSecret) throw new AppError("Lỗi cấu hình bảo mật hệ thống.", 500);

    let payload: { userId?: string; email?: string; otpId?: string; scope?: string };
    try {
      payload = jwt.verify(dto.resetToken, resetSecret) as typeof payload;
    } catch {
      throw new AppError("Phiên đặt lại mật khẩu không hợp lệ hoặc đã hết hạn", 401);
    }
    if (payload.scope !== "reset_password" || !payload.email || !payload.otpId) {
      throw new AppError("Phiên đặt lại mật khẩu không hợp lệ", 401);
    }

    // Bản ghi OTP đã xác thực đóng vai trò "vé dùng một lần": không còn → token đã dùng
    const record = await this.otpRepo.findValid(payload.email, "RESET_PASSWORD");
    if (!record || record.id !== payload.otpId || !record.verified) {
      throw new AppError("Phiên đặt lại mật khẩu đã được sử dụng hoặc hết hạn", 401);
    }

    const user = await this.userRepo.findByEmail(payload.email);
    if (!user || user.id !== payload.userId) {
      throw new AppError("Người dùng không tồn tại", 404);
    }
    if (user.blockedAt) {
      throw new AppError("Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.", 403);
    }

    if (user.password) {
      const sameAsOld = await bcrypt.compare(dto.newPassword, user.password);
      if (sameAsOld) {
        throw new AppError("Mật khẩu mới không được trùng với mật khẩu cũ", 400);
      }
    }

    const hashedPassword = await bcrypt.hash(dto.newPassword, 10);
    await this.userRepo.updateById(user.id, { password: hashedPassword });

    await Promise.all([
      this.refreshRepo.revokeAllByUser(user.id), // Đăng xuất mọi thiết bị
      this.otpRepo.deleteByEmail(payload.email, "RESET_PASSWORD"), // Vô hiệu hoá resetToken
      deleteCache(`users:id:${user.id}`),
    ]);
  }

  async changePassword(userId: string, dto: ChangePasswordRequest): Promise<void> {
    const user = await this.userRepo.findById(userId);
    if (!user) {
      throw new AppError("Người dùng không tồn tại", 404);
    }
    if (!user.password) {
      throw new AppError(
        "Tài khoản này đăng nhập bằng Google và chưa có mật khẩu. Hãy dùng chức năng quên mật khẩu để tạo mật khẩu.",
        400,
      );
    }

    const isValid = await bcrypt.compare(dto.currentPassword, user.password);
    if (!isValid) {
      throw new AppError("Mật khẩu hiện tại không chính xác", 401);
    }

    const hashedPassword = await bcrypt.hash(dto.newPassword, 10);
    await this.userRepo.updateById(userId, { password: hashedPassword });

    await Promise.all([
      this.refreshRepo.revokeAllByUser(userId),
      deleteCache(`users:id:${userId}`),
    ]);
  }

  async me(userId: string): Promise<MeResponse> {
    const user = assertUserCanLogin(await this.userRepo.findById(userId));
    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      phone: user.phone,
      avatar: user.avatar,
      hasPassword: !!user.password,
      permissions: permissionsOf(user.role),
      createdAt: user.createdAt.toISOString(),
    };
  }

  private toAuthResponse(result: AuthResult): AuthResponseDto {
    return AuthResponseDto.from(
      result.user,
      result.accessToken,
      result.refreshToken,
      result.refreshTokenExpiresAt,
      result.rememberMe,
    );
  }

  private async generateAuthResult(user: User, rememberMe = false, userAgent?: string | null): Promise<AuthResult> {
    const accessSecret = process.env.JWT_SECRET;
    const refreshSecret = process.env.JWT_REFRESH_SECRET;
    if (!accessSecret || !refreshSecret) {
      throw new AppError("Lỗi cấu hình JWT", 500);
    }

    const userIdStr = user.id.toString();

    const accessToken = jwt.sign(
      { userId: userIdStr, role: user.role, rememberMe },
      accessSecret,
      { expiresIn: "15m" },
    );

    const refreshTokenTTL = rememberMe
      ? 14 * 24 * 60 * 60 * 1000 // 14 ngày
      : 24 * 60 * 60 * 1000; // 1 ngày
    const refreshTokenExpiresAt = new Date(Date.now() + refreshTokenTTL);

    const refreshToken = jwt.sign({ userId: userIdStr, rememberMe }, refreshSecret, {
      expiresIn: rememberMe ? "14d" : "1d",
    });

    await this.refreshRepo.create({
      userId: userIdStr,
      token: refreshToken,
      expiresAt: refreshTokenExpiresAt,
      userAgent,
    });

    return { accessToken, refreshToken, refreshTokenExpiresAt, user, rememberMe };
  }
}
