import { BaseQuery, normalizeQuery } from "@/utils/query";
import { firstString } from "@/utils/validation";

export interface ProductQuery extends BaseQuery {
  category?: string;
  priceMax?: number;
  priceMin?: number;
  status?: string;
}

// Chuẩn hóa các tham số truy vấn sản phẩm
export const normalizeQueryProduct = (query: any): ProductQuery => ({
  ...normalizeQuery(query),
  category: firstString(query.category),
  priceMax: Number(firstString(query.priceMax)) || undefined,
  priceMin: Number(firstString(query.priceMin)) || undefined,
  status: firstString(query.status),
});
