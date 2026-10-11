import { PrismaClient, Otp } from "@prisma/client";

// Mục đích của OTP — tách kho để OTP quên mật khẩu không dùng được cho đăng ký và ngược lại
export type OtpPurpose = "REGISTER" | "RESET_PASSWORD";

export interface IOtpRepository {
  create(data: {
    email: string;
    otpHash: string;
    expiresAt: Date;
    purpose: OtpPurpose;
  }): Promise<Otp>;
  findValid(email: string, purpose: OtpPurpose): Promise<Otp | null>;
  incrementAttempts(id: string): Promise<number>;
  markVerified(id: string): Promise<void>;
  deleteByEmail(email: string, purpose?: OtpPurpose): Promise<void>;
}

export class OtpRepository implements IOtpRepository {
  constructor(private readonly prisma: PrismaClient) {}

  // Lưu mã OTP mới vào database
  async create(data: {
    email: string;
    otpHash: string;
    expiresAt: Date;
    purpose: OtpPurpose;
  }): Promise<Otp> {
    return this.prisma.otp.create({
      data: {
        email: data.email,
        otpHash: data.otpHash,
        expiresAt: data.expiresAt,
        purpose: data.purpose,
      },
    });
  }

  // Mã OTP còn hạn, đúng email và đúng mục đích (lấy bản mới nhất)
  async findValid(email: string, purpose: OtpPurpose): Promise<Otp | null> {
    return this.prisma.otp.findFirst({
      where: {
        email,
        purpose,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  // Tăng số lần nhập sai, trả về số lần hiện tại
  async incrementAttempts(id: string): Promise<number> {
    const updated = await this.prisma.otp.update({
      where: { id },
      data: { attempts: { increment: 1 } },
      select: { attempts: true },
    });
    return updated.attempts;
  }

  // Đánh dấu đã xác thực (dùng cho bước quên mật khẩu, trước khi đổi mật khẩu)
  async markVerified(id: string): Promise<void> {
    await this.prisma.otp.update({
      where: { id },
      data: { verified: true },
    });
  }

  // Xoá OTP của một email (theo mục đích nếu có)
  async deleteByEmail(email: string, purpose?: OtpPurpose): Promise<void> {
    await this.prisma.otp.deleteMany({
      where: { email, ...(purpose ? { purpose } : {}) },
    });
  }
}
