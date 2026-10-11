// Tiện ích thời gian theo giờ Việt Nam (UTC+7) — server có thể chạy UTC.

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface VnDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number;
  minute: number;
  /** YYYY-MM-DD theo giờ VN */
  dateKey: string;
  /** phút kể từ 0h theo giờ VN */
  minutesOfDay: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

export const toVnParts = (date: Date = new Date()): VnDateParts => {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const year = vn.getUTCFullYear();
  const month = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  const hour = vn.getUTCHours();
  const minute = vn.getUTCMinutes();
  return {
    year,
    month,
    day,
    hour,
    minute,
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
    minutesOfDay: hour * 60 + minute,
  };
};

/** "HH:mm" → số phút kể từ 0h */
export const parseHHmm = (value: string): number => {
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** Thêm n ngày vào chuỗi YYYY-MM-DD (theo lịch, không phụ thuộc múi giờ) */
export const addDaysToDateKey = (dateKey: string, days: number): string => {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

/** Số ngày từ dateKey a tới dateKey b */
export const diffDays = (a: string, b: string): number => {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
};

export const isValidDateKey = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/** YYYY-MM-DD → Date (UTC midnight) để lưu vào cột @db.Date */
export const dateKeyToDate = (dateKey: string): Date => {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

/** Date (cột @db.Date) → YYYY-MM-DD */
export const dateToDateKey = (date: Date): string => date.toISOString().slice(0, 10);

/** Khoảng [start, end) của một ngày theo giờ VN, trả về Date UTC */
export const vnDayRange = (dateKey: string): { start: Date; end: Date } => {
  const [y, m, d] = dateKey.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, d) - VN_OFFSET_MS);
  return { start, end: new Date(start.getTime() + 86_400_000) };
};

/** Khoảng tháng theo giờ VN: tháng chứa `date` (offset 0) hoặc tháng trước (-1) */
export const vnMonthRange = (date: Date, offsetMonths = 0): { start: Date; end: Date } => {
  const parts = toVnParts(date);
  const startUtc = Date.UTC(parts.year, parts.month - 1 + offsetMonths, 1) - VN_OFFSET_MS;
  const endUtc = Date.UTC(parts.year, parts.month + offsetMonths, 1) - VN_OFFSET_MS;
  return { start: new Date(startUtc), end: new Date(endUtc) };
};
