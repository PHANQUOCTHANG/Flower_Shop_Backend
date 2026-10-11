// Giá trị cài đặt mặc định — dùng cho prisma/seed.ts và khi DB chưa có khoá
export const DEFAULT_SETTINGS: Record<string, unknown> = {
  shopConfig: {
    shopName: "FlowerShop",
    phone: "1900 6868",
    email: "support@flowershop.vn",
    address: "273 Đ. An Dương Vương, Phường 3, Quận 5, Hồ Chí Minh, Việt Nam",
    slogan:
      "Trạm dừng chân của những tâm hồn yêu hoa. Hệ thống đặt hoa uy tín cung cấp hàng ngàn mẫu hoa đẹp nhất mỗi ngày.",
    mapIframeUrl: "",
  },
  socialLinks: {
    zalo: "",
    facebook: "",
    instagram: "",
    tiktok: "",
  },
  chatSettings: {
    welcomeMessage: "Xin chào! 👋 Tôi có thể giúp gì cho bạn?",
    waitMessage: "Chúng tôi thường trả lời trong vài phút",
    quickReplies: [
      "Cảm ơn bạn đã liên hệ, shop sẽ phản hồi ngay ạ.",
      "Đơn của bạn đang được chuẩn bị, dự kiến giao trong khung giờ đã chọn.",
      "Shop có thể giúp bạn chọn mẫu hoa theo dịp và ngân sách, bạn cho shop biết thêm nhé!",
    ],
  },
  homeBanners: [],
  aboutPage: {
    heroImage: "",
    badgeText: "Về chúng tôi",
    title: "Câu chuyện của chúng tôi",
    titleItalic: "chúng tôi",
    description: [
      "Khởi nguồn từ niềm đam mê với vẻ đẹp thuần khiết của những đóa hoa, Flower Shop không chỉ là một cửa hàng, mà là nơi những cảm xúc được kết tinh qua đôi bàn tay khéo léo.",
    ],
    coreValues: [
      {
        title: "Hoa tươi nhập mới",
        description: "Hoa được tuyển chọn mỗi sớm mai từ các nông trại uy tín.",
        iconName: "Leaf",
      },
      {
        title: "Thiết kế độc bản",
        description: "Mỗi bó hoa được cá nhân hoá theo thông điệp bạn muốn gửi gắm.",
        iconName: "Paintbrush",
      },
      {
        title: "Giao đúng khung giờ",
        description: "Bạn chọn ngày và khung giờ nhận; shop giao đúng hẹn.",
        iconName: "Zap",
      },
    ],
  },
  paymentConfig: {
    bankTransfer: {
      bankName: "",
      bankCode: "",
      accountNumber: "",
      accountName: "",
      branch: "",
      qrCodeUrl: "",
    },
    codEnabled: true,
    codMaxOrderValue: 0,
  },
  deliveryConfig: {
    slots: [
      { id: "morning", label: "Sáng (08:00 – 11:00)", start: "08:00", end: "11:00", surcharge: 0, isExpress: false },
      { id: "noon", label: "Trưa (11:00 – 14:00)", start: "11:00", end: "14:00", surcharge: 0, isExpress: false },
      { id: "afternoon", label: "Chiều (14:00 – 18:00)", start: "14:00", end: "18:00", surcharge: 0, isExpress: false },
      { id: "evening", label: "Tối (18:00 – 21:00)", start: "18:00", end: "21:00", surcharge: 20000, isExpress: false },
    ],
    sameDayCutoff: "16:00",
    minLeadHours: 2,
    maxDaysAhead: 14,
    holidays: [],
    peakDays: [],
  },
  shippingConfig: {
    defaultFee: null,
    freeShippingThreshold: null,
  },
  policies: {
    shipping: "",
    returns: "",
    privacy: "",
    terms: "",
    payment: "",
    faq: [],
  },
};
