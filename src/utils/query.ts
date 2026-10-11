export interface BaseQuery {
  page?: number;
  limit?: number;
  search?: string;
  sort?: string;
}

// Tham số có thể bị gửi nhiều lần (?search=a&search=b) → lấy giá trị đầu, tránh 500
const first = (value: unknown): string | undefined => {
  if (Array.isArray(value)) value = value[0];
  return typeof value === "string" ? value : undefined;
};

// Chuẩn hóa query, tránh undefined & giới hạn dữ liệu xấu
export const normalizeQuery = (query: any): BaseQuery => ({
  page: Math.max(Number(first(query.page)) || 1, 1),
  limit: Math.min(Number(first(query.limit)) || 10, 100),
  search: (first(query.search) ?? "").trim().slice(0, 200),
  sort: first(query.sort) || "newest",
});

// Kết quả phân trang chuẩn
export interface IPaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  statusCounts?: Record<string, number>; // Đếm số lượng sản phẩm theo từng trạng thái
}
