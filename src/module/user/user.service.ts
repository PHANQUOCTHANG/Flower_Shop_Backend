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

export interface IUserService {
  create(dto: CreateUserRequestDto): Promise<UserResponseDto>;
  findAll(query?: any): Promise<any>;
  findById(id: string): Promise<UserResponseDto>;
  update(id: string, dto: UpdateUserRequestDto, actorId: string): Promise<UserResponseDto>;
  updateProfile(id: string, dto: UpdateProfileRequestDto): Promise<UserResponseDto>;
  updateAvatar(id: string, avatarUrl: string): Promise<UserResponseDto>;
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
  ) {}

  async create(dto: CreateUserRequestDto): Promise<UserResponseDto> {
    const existed = await this.userRepo.findByEmail(dto.email);
    if (existed) throw new AppError("Email đã tồn tại", 409);

    const passwordHash = dto.password
      ? await bcrypt.hash(dto.password, 10)
      : undefined;

    // Tài khoản do admin tạo được coi là đã kích hoạt
    const user = await this.userRepo.create({
      ...dto,
      password: passwordHash,
      isActive: true,
      emailVerified: true,
    });

    await deleteCacheByPattern(`${this.CACHE_KEY}:list:*`);

    return UserResponseDto.from(user);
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
    if (mustRevokeSessions) {
      await this.refreshRepo.revokeAllByUser(id);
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
    await this.invalidate(id);
  }

  private async invalidate(id: string) {
    await Promise.all([
      deleteCache(`${this.CACHE_KEY}:id:${id}`),
      deleteCacheByPattern(`${this.CACHE_KEY}:list:*`),
    ]);
  }
}
