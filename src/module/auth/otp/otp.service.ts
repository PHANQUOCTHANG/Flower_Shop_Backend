import bcrypt from "bcrypt";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import AppError from "@/utils/appError";
import { IOtpRepository, OtpPurpose } from "@/module/auth/otp/otp.repository";
import { IUserRepository } from "@/module/user/user.repository";
import { emailService } from "@/config/container";
import { OtpSentResponseDto, OtpVerifiedResponseDto } from "./otp.response";

export interface IOtpService {
  // Gửi OTP theo mục đích. Với RESET_PASSWORD, email không tồn tại cũng trả về
  // thành công (không tiết lộ email có trong hệ thống hay không).
  send(email: string, purpose: OtpPurpose): Promise<OtpSentResponseDto>;
  // Quên mật khẩu: xác thực OTP và cấp resetToken dùng một lần
  verify(email: string, otp: string): Promise<OtpVerifiedResponseDto>;
  // Đăng ký: xác thực OTP kích hoạt tài khoản
  verifyRegister(email: string, otp: string): Promise<void>;
}

const MAX_ATTEMPTS = 5;

export class OtpService implements IOtpService {
  private readonly OTP_TTL = 300; // 5 phút
  private readonly RESET_TOKEN_TTL = "15m";

  constructor(
    private readonly otpRepo: IOtpRepository,
    private readonly userRepo: IUserRepository,
  ) {}

  async send(email: string, purpose: OtpPurpose): Promise<OtpSentResponseDto> {
    const expiresAt = new Date(Date.now() + this.OTP_TTL * 1000);
    const user = await this.userRepo.findByEmail(email);

    // Quên mật khẩu: không có tài khoản (hoặc tài khoản Google chưa có mật khẩu
    // vẫn được đặt mật khẩu) → im lặng trả về như đã gửi, chống dò email.
    if (!user) {
      if (purpose === "RESET_PASSWORD") return new OtpSentResponseDto(expiresAt);
      throw new AppError("Email không tồn tại trên hệ thống.", 404);
    }
    if (user.blockedAt) {
      throw new AppError("Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.", 403);
    }

    // crypto.randomInt: an toàn hơn Math.random cho mã xác thực
    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = await bcrypt.hash(otp, 10);

    // Mỗi email + mục đích chỉ có một OTP hiệu lực tại một thời điểm
    await this.otpRepo.deleteByEmail(email, purpose);
    await this.otpRepo.create({ email, otpHash, expiresAt, purpose });

    try {
      await emailService.sendOtp(email, otp);
    } catch {
      await this.otpRepo.deleteByEmail(email, purpose);
      throw new AppError("Không thể gửi email OTP, vui lòng thử lại sau.", 500);
    }

    return new OtpSentResponseDto(expiresAt);
  }

  // So khớp OTP với bản ghi; sai quá MAX_ATTEMPTS lần thì huỷ OTP
  private async checkOtp(email: string, otp: string, purpose: OtpPurpose) {
    const record = await this.otpRepo.findValid(email, purpose);
    if (!record) {
      throw new AppError("Mã OTP đã hết hạn hoặc không tồn tại.", 400);
    }

    const isValid = await bcrypt.compare(otp, record.otpHash);
    if (!isValid) {
      const attempts = await this.otpRepo.incrementAttempts(record.id);
      if (attempts >= MAX_ATTEMPTS) {
        await this.otpRepo.deleteByEmail(email, purpose);
        throw new AppError(
          "Bạn đã nhập sai quá nhiều lần. Vui lòng yêu cầu mã OTP mới.",
          400,
        );
      }
      throw new AppError(
        `Mã OTP không chính xác. Còn ${MAX_ATTEMPTS - attempts} lần thử.`,
        400,
      );
    }

    return record;
  }

  async verify(email: string, otp: string): Promise<OtpVerifiedResponseDto> {
    const record = await this.checkOtp(email, otp, "RESET_PASSWORD");

    const user = await this.userRepo.findByEmail(email);
    if (!user) throw new AppError("Người dùng không còn tồn tại.", 404);

    const resetSecret = process.env.JWT_RESET_SECRET;
    if (!resetSecret) throw new AppError("Lỗi cấu hình bảo mật hệ thống.", 500);

    // Đánh dấu đã xác thực; bản ghi OTP được giữ lại làm "vé" dùng một lần cho
    // bước đặt lại mật khẩu (resetPassword sẽ xoá nó).
    await this.otpRepo.markVerified(record.id);

    const resetToken = jwt.sign(
      { userId: user.id, email: user.email, otpId: record.id, scope: "reset_password" },
      resetSecret,
      { expiresIn: this.RESET_TOKEN_TTL },
    );

    return new OtpVerifiedResponseDto(resetToken);
  }

  async verifyRegister(email: string, otp: string): Promise<void> {
    await this.checkOtp(email, otp, "REGISTER");
    // OTP đăng ký chỉ dùng một lần
    await this.otpRepo.deleteByEmail(email, "REGISTER");
  }
}
