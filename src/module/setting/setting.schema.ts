import { z } from "zod";

// Mỗi khoá cài đặt có schema riêng; key lạ hoặc dữ liệu sai dạng bị từ chối (GĐ2 mục 2.9).
// `public: true` → trả về cho khách qua GET /settings; còn lại chỉ admin thấy.

const url = z.string().trim().url("Link không hợp lệ").max(2000);
const optionalUrl = z.union([url, z.literal(""), z.literal("#")]).optional();
const text = (max: number) => z.string().trim().max(max);

export const shopConfigSchema = z.object({
  shopName: text(100).min(1, "Tên shop không được để trống"),
  phone: text(30),
  email: z.string().trim().email("Email không hợp lệ").max(150).or(z.literal("")),
  address: text(500),
  slogan: text(500).optional().default(""),
  mapIframeUrl: text(2000).optional().default(""),
});

export const socialLinksSchema = z.object({
  zalo: optionalUrl.default(""),
  facebook: optionalUrl.default(""),
  instagram: optionalUrl.default(""),
  tiktok: optionalUrl.default(""),
});

export const chatSettingsSchema = z.object({
  welcomeMessage: text(300),
  waitMessage: text(300),
  // Câu trả lời mẫu cho nhân viên (GĐ4)
  quickReplies: z.array(text(500)).max(20).optional().default([]),
});

export const homeBannersSchema = z
  .array(
    z.object({
      image: url,
      badgeText: text(60).optional().default(""),
      title: text(150),
      titleHighlight: text(60).optional().default(""),
      description: text(500).optional().default(""),
      primaryBtn: text(40).optional().default(""),
      secondaryBtn: text(40).optional().default(""),
      primaryLink: text(300).optional().default("/products"),
      secondaryLink: text(300).optional().default("/products"),
    }),
  )
  .max(10);

export const aboutPageSchema = z.object({
  heroImage: url.or(z.literal("")),
  badgeText: text(60).optional().default(""),
  title: text(150),
  titleItalic: text(60).optional().default(""),
  description: z.array(text(2000)).max(10),
  coreValues: z
    .array(
      z.object({
        title: text(100),
        description: text(500),
        iconName: text(40),
      }),
    )
    .max(8),
});

export const paymentConfigSchema = z.object({
  bankTransfer: z.object({
    bankName: text(100),
    // Mã ngân hàng theo VietQR (MB, VCB, TCB, ...) — dùng để sinh QR động theo mã đơn
    bankCode: text(20).optional().default(""),
    accountNumber: text(30),
    accountName: text(100),
    branch: text(100).optional().default(""),
    qrCodeUrl: url.or(z.literal("")).optional().default(""),
  }),
  // Có cho phép COD không và trần giá trị đơn COD (0 = không giới hạn)
  codEnabled: z.boolean().optional().default(true),
  codMaxOrderValue: z.number().int().min(0).optional().default(0),
});

// GĐ3: cấu hình giao hàng
export const deliveryConfigSchema = z.object({
  // Khung giờ nhận giao, định dạng "08:00-10:00"
  slots: z
    .array(
      z.object({
        id: text(30),
        label: text(60),
        start: z.string().regex(/^\d{2}:\d{2}$/),
        end: z.string().regex(/^\d{2}:\d{2}$/),
        surcharge: z.number().min(0).optional().default(0),
        isExpress: z.boolean().optional().default(false),
      }),
    )
    .max(12),
  // Giờ chốt nhận đơn giao trong ngày (HH:mm)
  sameDayCutoff: z.string().regex(/^\d{2}:\d{2}$/).default("16:00"),
  // Số giờ chuẩn bị tối thiểu
  minLeadHours: z.number().int().min(0).max(72).default(2),
  // Số ngày đặt trước tối đa
  maxDaysAhead: z.number().int().min(1).max(60).default(14),
  // Ngày nghỉ (YYYY-MM-DD)
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(60).default([]),
  // Ngày lễ phụ thu: { date, surchargePercent | surchargeAmount }
  peakDays: z
    .array(
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        label: text(60).optional().default(""),
        surchargePercent: z.number().min(0).max(100).optional().default(0),
        surchargeAmount: z.number().min(0).optional().default(0),
      }),
    )
    .max(60)
    .default([]),
});

// GĐ3: phí giao hàng
export const shippingConfigSchema = z.object({
  // Phí mặc định khi không có vùng khớp (null = không hỗ trợ)
  defaultFee: z.number().min(0).nullable().default(null),
  freeShippingThreshold: z.number().min(0).nullable().default(null),
});

// GĐ3: trang chính sách (HTML đã lọc ở server)
export const policiesSchema = z.object({
  shipping: text(20000).optional().default(""),
  returns: text(20000).optional().default(""),
  privacy: text(20000).optional().default(""),
  terms: text(20000).optional().default(""),
  payment: text(20000).optional().default(""),
  faq: z.array(z.object({ q: text(300), a: text(3000) })).max(50).optional().default([]),
});

export const SETTING_DEFINITIONS = {
  shopConfig: { schema: shopConfigSchema, public: true },
  socialLinks: { schema: socialLinksSchema, public: true },
  chatSettings: { schema: chatSettingsSchema, public: true },
  homeBanners: { schema: homeBannersSchema, public: true },
  aboutPage: { schema: aboutPageSchema, public: true },
  paymentConfig: { schema: paymentConfigSchema, public: true },
  deliveryConfig: { schema: deliveryConfigSchema, public: true },
  shippingConfig: { schema: shippingConfigSchema, public: true },
  policies: { schema: policiesSchema, public: true },
} as const;

export type SettingKey = keyof typeof SETTING_DEFINITIONS;
export const SETTING_KEYS = Object.keys(SETTING_DEFINITIONS) as SettingKey[];
export const isSettingKey = (key: string): key is SettingKey => key in SETTING_DEFINITIONS;
export const PUBLIC_SETTING_KEYS = SETTING_KEYS.filter((k) => SETTING_DEFINITIONS[k].public);

// Giới hạn kích thước JSON của một khoá (chống nhồi dữ liệu)
export const MAX_SETTING_BYTES = 200 * 1024;
