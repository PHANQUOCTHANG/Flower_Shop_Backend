import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";

class SettingRepository {
  async getAll(): Promise<Record<string, unknown>> {
    const settings = await prisma.systemSetting.findMany();
    const result: Record<string, unknown> = {};
    settings.forEach((s) => {
      result[s.key] = s.value;
    });
    return result;
  }

  async getByKey(key: string): Promise<unknown | null> {
    const row = await prisma.systemSetting.findUnique({ where: { key } });
    return row?.value ?? null;
  }

  async upsert(key: string, value: unknown) {
    return prisma.systemSetting.upsert({
      where: { key },
      update: { value: value as Prisma.InputJsonValue },
      create: { key, value: value as Prisma.InputJsonValue },
    });
  }
}

export default new SettingRepository();
