import bcrypt from "bcrypt";
import { Prisma } from "@prisma/client";
import AppError from "@/utils/appError";
import { IUserRepository } from "@/module/user/user.repository";
import { UserResponseDto } from "@/module/user/user.response";
import {
  UpdateUserRequestDto,
  CreateUserRequestDto,
  UpdateProfileRequestDto,
} from "@/module/user/user.request";
import { IRefreshTokenRepository } from "@/module/auth/refreshToken/refreshToken.repository";
import {
  getCache,
  setCache,
  deleteCache,
  deleteCacheByPattern,
  CACHE_NULL,
  isCacheNull,
} from "@/utils/cache";
import { IEmailService, escapeHtml, getClientUrl } from "@/module/auth/email/email.service";
import { IActivityLogService } from "@/module/activity-log/activity-log.service";
import { markSessionsRevoked } from "@/middleware/auth.middleware";
import { Actor } from "@/utils/actor";
import logger from "@/utils/logger";

export interface IUserService {
  create(dto: CreateUserRequestDto, actor?: Actor): Promise<UserResponseDto>;
  findAll(query?: any): Promise<any>;
  findById(id: string): Promise<UserResponseDto>;
  update(id: string, dto: UpdateUserRequestDto, actorId: string): Promise<UserResponseDto>;
  updateProfile(id: string, dto: UpdateProfileRequestDto): Promise<UserResponseDto>;
  updateAvatar(id: string, avatarUrl: string): Promise<UserResponseDto>;
  updateInternalNote(id: string, note: string): Promise<UserResponseDto>;
  resendInvite(id: string): Promise<void>;
  delete(id: string, actorId: string): Promise<void>;
}

export class UserService implements IUserService {
  private readonly CACHE_KEY = "users";
  private readonly CACHE_TTL_LIST = 600;
  private readonly CACHE_TTL_DETAIL = 900;
  private readonly CACHE_TTL_NOT_FOUND = 30;

  constructor(
    private readonly userRepo: IUserRepository,
    private readonly refreshRepo: IRefreshTokenRepository,
    private readonly emailService: IEmailService,
    private readonly activityLog: IActivityLogService,
  ) {}

  async create(dto: CreateUserRequestDto, actor?: Actor): Promise<UserResponseDto> {
    const existed = await this.userRepo.findByEmail(dto.email);
    if (existed) throw new AppError("Email đã tồn tại", 409);

    const isStaff = dto.role === "ADMIN" || dto.role === "STAFF";
    // Nhân viên tự đặt mật khẩu qua email — admin không đặt hộ
    const passwordHash = dto.password && !isStaff ? await bcrypt.hash(dto.password, 10) : undefined;

    // Tài khoản do admin tạo được coi là đã kích hoạt
    const user = await this.userRepo.create({
      ...dto,
      password: passwordHash,
      isActive: true,
      emailVerified: true,
    });

    await deleteCacheByPattern(`${this.CACHE_KEY}:list:*`);

    if (isStaff) {
      await this.sendInviteEmail(user.email, user.fullName).catch((e) =>
        logger.warn(`[User] Không gửi được email mời cho ${user.email}: ${e.message}`),
      );
    }

    await this.activityLog.record({
      type: "USER_CREATED",
      message: `Tạo tài khoản ${user.role === "CUSTOMER" ? "khách hàng" : "nhân viên"} ${user.fullName} (${user.email})`,
      actorId: actor?.id ?? null,
      actorType: actor?.type ?? "SYSTEM",
      entityType: "user",
      entityId: user.id,
      data: { role: user.role },
    });

    return UserResponseDto.from(user);
  }

  // Email mời nhân viên: dùng luồng Quên mật khẩu (OTP → đặt mật khẩu) ở trang đăng nhập quản trị
  private async sendInviteEmail(email: string, fullName: string) {
    const link = `${getClientUrl()}/admin/forgot-password?email=${encodeURIComponent(email)}`;
    await this.emailService.send(
      email,
      "Bạn được thêm vào hệ thống quản trị",
      `<div style="font-family: sans-serif; padding: 20px; border: 1px solid #eee; max-width: 560px;">
        <h2>Xin chào ${escapeHtml(fullName)},</h2>
        <p>Bạn vừa được cấp tài khoản nhân viên với email <strong>${escapeHtml(email)}</strong>.</p>
        <p>Để bắt đầu, hãy đặt mật khẩu cho tài khoản (mã xác nhận sẽ được gửi về email này):</p>
        <p><a href="${escapeHtml(link)}" style="background:#0f172a;color:#13ec5b;padding:10px 20px;text-decoration:none;border-radius:6px;display:inline-block;font-weight:bold;">Đặt mật khẩu</a></p>
        <p style="color:#666;font-size:13px;">Nếu bạn không mong đợi email này, hãy bỏ qua.</p>
      </div>`,
    );
  }

  async resendInvite(id: string): Promise<void> {
    const user = await this.userRepo.findById(id);
    if (!user) throw new AppError("Người dùng không tồn tại", 404);
    if (user.role === "CUSTOMER") throw new AppError("Chỉ gửi email mời cho tài khoản nhân viên", 400);
    await this.sendInviteEmail(user.email, user.fullName);
  }

  async updateInternalNote(id: string, note: string): Promise<UserResponseDto> {
    const updated = await this.userRepo.updateById(id, { internalNote: note.trim() || null });
    if (!updated) throw new AppError("Người dùng không tồn tại", 404);
    await this.invalidate(id);
    return UserResponseDto.from(updated);
  }

  async findAll(query: any): Promise<any> {
    const cacheKey = `${this.CACHE_KEY}:list:${JSON.stringify(query)}`;
    const cached = await getCache<any>(cacheKey);
    if (cached) return cached;

    const result = await this.userRepo.findAll(query);
    const response = {
      ...result,
      data: UserResponseDto.fromList(result.data),
    };

    await setCache(cacheKey, response, this.CACHE_TTL_LIST);
    return response;
  }

  async findById(id: string): Promise<UserResponseDto> {
    const cacheKey = `${this.CACHE_KEY}:id:${id}`;
    const cached = await getCache<UserResponseDto | typeof CACHE_NULL>(cacheKey);
    if (cached) {
      if (isCacheNull(cached)) throw new AppError("Không tìm thấy người dùng", 404);
      return cached as UserResponseDto;
    }

    const user = await this.userRepo.findById(id);
    if (!user) {
      await setCache(cacheKey, CACHE_NULL, this.CACHE_TTL_NOT_FOUND);
      throw new AppError("Không tìm thấy người dùng", 404);
    }

    const response = UserResponseDto.from(user);
    await setCache(cacheKey, response, this.CACHE_TTL_DETAIL);
    return response;
  }

  // Admin cập nhật người dùng (vai trò, khoá/mở khoá, đặt lại mật khẩu, hồ sơ)
  async update(
    id: string,
    dto: UpdateUserRequestDto,
    actorId: string,
  ): Promise<UserResponseDto> {
    const exists = await this.userRepo.findById(id);
    if (!exists) throw new AppError("Người dùng không tồn tại", 404);

    const { blocked, blockedReason, password, role, ...rest } = dto;
    const updateData: Prisma.UserUpdateInput = { ...rest };
    let mustRevokeSessions = false;

    // Không cho tự khoá / tự hạ quyền chính mình
    if (id === actorId) {
      if (blocked === true) throw new AppError("Bạn không thể tự khoá tài khoản của mình", 400);
      if (role && role !== exists.role) {
        throw new AppError("Bạn không thể tự thay đổi vai trò của mình", 400);
      }
    }

    if (role && role !== exists.role) {
      if (exists.role === "ADMIN" && (await this.userRepo.countActiveAdmins()) <= 1) {
        throw new AppError("Không thể hạ quyền quản trị viên cuối cùng", 400);
      }
      updateData.role = role;
      mustRevokeSessions = true;
    }

    if (password) {
      updateData.password = await bcrypt.hash(password, 10);
      mustRevokeSessions = true;
    }

    if (blocked !== undefined) {
      if (blocked) {
        if (exists.role === "ADMIN" && (await this.userRepo.countActiveAdmins()) <= 1) {
          throw new AppError("Không thể khoá quản trị viên cuối cùng", 400);
        }
        updateData.blockedAt = exists.blockedAt ?? new Date();
        updateData.blockedReason = blockedReason ?? exists.blockedReason ?? null;
        mustRevokeSessions = true;
      } else {
        updateData.blockedAt = null;
        updateData.blockedReason = null;
      }
    } else if (blockedReason !== undefined) {
      updateData.blockedReason = blockedReason;
    }

    const updated = await this.userRepo.updateById(id, updateData);
    if (!updated) throw new AppError("Cập nhật thất bại", 500);

    // Khoá / đổi quyền / đổi mật khẩu → kết thúc mọi phiên đăng nhập hiện có
    // (refresh token thu hồi + cờ chặn access token còn hạn)
    if (mustRevokeSessions) {
      await this.refreshRepo.revokeAllByUser(id);
      await markSessionsRevoked(id);
    }

    const actor: Actor = { type: "ADMIN", id: actorId };
    if (role && role !== exists.role) {
      await this.activityLog.record({
        type: "USER_ROLE_CHANGED",
        message: `Đổi vai trò ${exists.fullName}: ${exists.role} → ${role}`,
        actorId: actor.id,
        actorType: actor.type,
        entityType: "user",
        entityId: id,
        data: { from: exists.role, to: role },
      });
    }
    if (blocked !== undefined && blocked !== !!exists.blockedAt) {
      await this.activityLog.record({
        type: blocked ? "USER_BLOCKED" : "USER_UNBLOCKED",
        message: `${blocked ? "Khoá" : "Mở khoá"} tài khoản ${exists.fullName} (${exists.email})${blocked && blockedReason ? ` — ${blockedReason}` : ""}`,
        actorId: actor.id,
        actorType: actor.type,
        entityType: "user",
        entityId: id,
        data: { reason: blockedReason ?? null },
      });
    }

    await this.invalidate(id);
    return UserResponseDto.from(updated);
  }

  // Người dùng tự sửa hồ sơ
  async updateProfile(id: string, dto: UpdateProfileRequestDto): Promise<UserResponseDto> {
    const updated = await this.userRepo.updateById(id, dto);
    if (!updated) throw new AppError("Người dùng không tồn tại", 404);
    await this.invalidate(id);
    return UserResponseDto.from(updated);
  }

  async updateAvatar(id: string, avatarUrl: string): Promise<UserResponseDto> {
    const updated = await this.userRepo.updateById(id, { avatar: avatarUrl });
    if (!updated) throw new AppError("Người dùng không tồn tại", 404);
    await this.invalidate(id);
    return UserResponseDto.from(updated);
  }

  async delete(id: string, actorId: string): Promise<void> {
    const exists = await this.userRepo.findById(id);
    if (!exists) throw new AppError("Người dùng không tồn tại để xóa", 404);
    if (id === actorId) throw new AppError("Bạn không thể xoá tài khoản của chính mình", 400);
    if (exists.role === "ADMIN" && (await this.userRepo.countActiveAdmins()) <= 1) {
      throw new AppError("Không thể xoá quản trị viên cuối cùng", 400);
    }

    await this.userRepo.softDelete(id);
    await this.refreshRepo.revokeAllByUser(id);
    await markSessionsRevoked(id);
    await this.invalidate(id);
  }

  private async invalidate(id: string) {
    await Promise.all([
      deleteCache(`${this.CACHE_KEY}:id:${id}`),
      deleteCacheByPattern(`${this.CACHE_KEY}:list:*`),
    ]);
  }
}
