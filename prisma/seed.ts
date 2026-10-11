/**
 * Dữ liệu khởi tạo: tài khoản admin đầu tiên, tài khoản AI, cài đặt mặc định.
 * Chạy: npm run db:seed  (idempotent — chạy lại không tạo trùng)
 *
 * Biến môi trường tuỳ chọn: SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD, SEED_ADMIN_NAME
 */
import "dotenv/config";
import bcrypt from "bcrypt";
import { PrismaClient, Prisma } from "@prisma/client";
import { DEFAULT_SETTINGS } from "../src/module/setting/setting.defaults";

const prisma = new PrismaClient();
const AI_ID = "00000000-0000-0000-0000-000000000000";

async function main() {
  // 1. Cài đặt mặc định — chỉ thêm khoá còn thiếu, không ghi đè cấu hình đã có
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await prisma.systemSetting.upsert({
      where: { key },
      update: {},
      create: { key, value: value as Prisma.InputJsonValue },
    });
  }
  console.log(`✓ Settings: ${Object.keys(DEFAULT_SETTINGS).length} khoá`);

  // 2. Tài khoản AI (người gửi của tin nhắn trợ lý)
  await prisma.user.upsert({
    where: { id: AI_ID },
    update: {},
    create: {
      id: AI_ID,
      fullName: "Rosie (Trợ lý AI)",
      email: "ai@flowershop.local",
      role: "STAFF",
      provider: "LOCAL",
      isActive: true,
      emailVerified: true,
      password: null,
    },
  });
  console.log("✓ Tài khoản AI");

  // 3. Admin đầu tiên (chỉ khi chưa có admin nào)
  const adminCount = await prisma.user.count({ where: { role: "ADMIN", deletedAt: null } });
  if (adminCount === 0) {
    const email = (process.env.SEED_ADMIN_EMAIL || "admin@flowershop.local").toLowerCase();
    const password = process.env.SEED_ADMIN_PASSWORD || "Admin12345";
    await prisma.user.create({
      data: {
        fullName: process.env.SEED_ADMIN_NAME || "Quản trị viên",
        email,
        password: await bcrypt.hash(password, 10),
        role: "ADMIN",
        isActive: true,
        emailVerified: true,
      },
    });
    console.log(`✓ Admin đầu tiên: ${email} (đổi mật khẩu ngay sau khi đăng nhập)`);
  } else {
    console.log("• Đã có admin, bỏ qua");
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
