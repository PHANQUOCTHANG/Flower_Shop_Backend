import type { Request } from "express";

export type ActorType = "CUSTOMER" | "ADMIN" | "SYSTEM";

export interface Actor {
  type: ActorType;
  id?: string | null;
}

// Người thực hiện thao tác suy từ request (dùng cho lịch sử đơn + nhật ký hoạt động)
export const actorOf = (req: Request): Actor => ({
  type: req.user?.role === "ADMIN" || req.user?.role === "STAFF" ? "ADMIN" : "CUSTOMER",
  id: req.user?.userId ?? null,
});

export const SYSTEM_ACTOR: Actor = { type: "SYSTEM", id: null };
