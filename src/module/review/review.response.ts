export class ReviewMediaResponseDto {
  url: string;
  type: string;

  constructor(data: any) {
    this.url = data.url;
    this.type = data.type;
  }
}

export class ReviewResponseDto {
  id: string;
  rating: number;
  content: string | null;
  createdAt: string;
  isVisible: boolean;
  orderItemId: string | null;

  user: {
    id?: string;
    fullName: string;
    avatar: string | null;
  };

  product?: {
    id: string;
    name: string;
    slug: string;
    thumbnailUrl: string | null;
  };

  media: ReviewMediaResponseDto[];

  // Phản hồi của shop
  reply: string | null;
  repliedAt: string | null;

  constructor(data: any, opts: { admin?: boolean } = {}) {
    this.id = data.id;
    this.rating = data.rating;
    this.content = data.content;
    this.createdAt = new Date(data.createdAt).toISOString();
    this.isVisible = data.isVisible ?? true;
    this.orderItemId = data.orderItemId ?? null;

    this.user = {
      ...(opts.admin && data.user?.id ? { id: data.user.id } : {}),
      fullName: data.user?.fullName || "Khách hàng",
      avatar: data.user?.avatar || null,
    };

    if (data.product) {
      this.product = {
        id: data.product.id,
        name: data.product.name,
        slug: data.product.slug,
        thumbnailUrl: data.product.thumbnailUrl ?? null,
      };
    }

    this.media = data.media ? data.media.map((m: any) => new ReviewMediaResponseDto(m)) : [];
    this.reply = data.reply ?? null;
    this.repliedAt = data.repliedAt ? new Date(data.repliedAt).toISOString() : null;
  }

  static from(data: any, opts?: { admin?: boolean }) {
    return new ReviewResponseDto(data, opts);
  }

  static fromList(list: any[], opts?: { admin?: boolean }) {
    return list.map((item) => new ReviewResponseDto(item, opts));
  }
}
