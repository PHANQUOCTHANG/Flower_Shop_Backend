// Hạng khách hàng theo tổng chi tiêu (đơn hoàn tất, chưa hoàn tiền) — một chỗ duy nhất
// thay cho ngưỡng viết cứng rải rác ở frontend/backend.

export type CustomerTier = "VIP" | "GOLD" | "SILVER" | "BRONZE";

export const CUSTOMER_TIER_THRESHOLDS: { tier: CustomerTier; min: number; label: string }[] = [
  { tier: "VIP", min: 20_000_000, label: "VIP" },
  { tier: "GOLD", min: 10_000_000, label: "Vàng" },
  { tier: "SILVER", min: 5_000_000, label: "Bạc" },
  { tier: "BRONZE", min: 0, label: "Đồng" },
];

export const tierOf = (totalSpent: number): CustomerTier =>
  CUSTOMER_TIER_THRESHOLDS.find((t) => totalSpent >= t.min)?.tier ?? "BRONZE";

export const tierLabel = (tier: CustomerTier): string =>
  CUSTOMER_TIER_THRESHOLDS.find((t) => t.tier === tier)?.label ?? tier;

// Khoảng [min, max) của một hạng để lọc bằng SQL
export const tierRange = (tier: CustomerTier): { min: number; max: number | null } => {
  const idx = CUSTOMER_TIER_THRESHOLDS.findIndex((t) => t.tier === tier);
  if (idx < 0) return { min: 0, max: null };
  return { min: CUSTOMER_TIER_THRESHOLDS[idx].min, max: idx === 0 ? null : CUSTOMER_TIER_THRESHOLDS[idx - 1].min };
};
