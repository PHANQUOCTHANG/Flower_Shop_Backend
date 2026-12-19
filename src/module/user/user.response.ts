import { User, UserRole, AuthProvider } from "@prisma/client";

// DTO trả về cho client (không expose password)
export class UserResponseDto {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  role: UserRole;
  avatar: string | null;
  // ACTIVE: đang hoạt động | INACTIVE: chưa xác thực email | BLOCKED: bị khoá
  status: "ACTIVE" | "INACTIVE" | "BLOCKED";
  blockedAt: string | null;
  blockedReason: string | null;
  emailVerified: boolean;
  provider: AuthProvider;
  hasPassword: boolean;
  lastLogin: string | null;
  // Ghi chú nội bộ của nhân viên về khách (chỉ API quản trị dùng)
  internalNote: string | null;
  createdAt: string;
  updatedAt: string;

  constructor(user: User) {
    this.id = user.id;
    this.fullName = user.fullName;
    this.email = user.email;
    this.phone = user.phone;
    this.role = user.role;
    this.avatar = user.avatar;
    this.status = user.blockedAt ? "BLOCKED" : user.isActive ? "ACTIVE" : "INACTIVE";
    this.blockedAt = user.blockedAt?.toISOString() ?? null;
    this.blockedReason = user.blockedReason ?? null;
    this.emailVerified = user.emailVerified;
    this.provider = user.provider;
    this.hasPassword = !!user.password;
    this.lastLogin = user.lastLogin?.toISOString() ?? null;
    this.internalNote = user.internalNote ?? null;
    this.createdAt = user.createdAt.toISOString();
    this.updatedAt = user.updatedAt.toISOString();
  }

  static from(user: User): UserResponseDto {
    return new UserResponseDto(user);
  }

  static fromList(users: User[]): UserResponseDto[] {
    return users.map((u) => new UserResponseDto(u));
  }
}
