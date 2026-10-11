import multer, { StorageEngine } from "multer";
import { v2 as cloudinary } from "cloudinary";
import { Request, Response, NextFunction } from "express";
import { PassThrough } from "stream";
import { fromBuffer as fileTypeFromBuffer } from "file-type";
import AppError from "@/utils/appError";
import logger from "@/utils/logger";

// ─── Giới hạn & định dạng ────────────────────────────────────────────────────
const MB = 1024 * 1024;
export const UPLOAD_LIMITS = {
  IMAGE: 5 * MB,
  REVIEW_VIDEO: 30 * MB,
  CHAT_FILE: 10 * MB,
  AVATAR: 3 * MB,
};

const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
const IMAGE_MIMES_WITH_GIF = [...IMAGE_MIMES, "image/gif"];
const VIDEO_MIMES = ["video/mp4", "video/webm", "video/quicktime"];
const DOC_MIMES = ["application/pdf"];

// Số byte đầu đủ để nhận diện định dạng thật của file
const SNIFF_BYTES = 4100;

// Kích thước tối thiểu cho ảnh sản phẩm — ảnh nhỏ hơn sẽ luôn mờ ở trang chi tiết
const MIN_PRODUCT_IMAGE_DIMENSION = 800;

type ResourceType = "image" | "video" | "raw" | "auto";

interface StorageOptions {
  folder: string;
  allowedMimes: string[];
  // Ảnh: transformation; video/raw: không
  transformation?: Record<string, unknown>[];
  minImageDimension?: number;
  // Quyết định resource_type theo mimetype (ảnh/video/pdf)
  resourceTypeFor?: (mime: string) => ResourceType;
}

// Mimetype khai báo có thể giả; so với kết quả nhận diện từ nội dung thật
const mimesMatch = (declared: string, detected: string | undefined): boolean => {
  if (!detected) return false;
  if (declared === detected) return true;
  // jpg/jpeg, mov/quicktime và một vài alias phổ biến
  const alias: Record<string, string[]> = {
    "image/jpeg": ["image/jpg"],
    "video/quicktime": ["video/mov"],
  };
  return alias[detected]?.includes(declared) ?? false;
};

/**
 * Đọc SNIFF_BYTES byte đầu của stream để kiểm tra magic bytes rồi mới nối tiếp
 * vào stream upload Cloudinary. File giả đuôi (.exe → .jpg) bị từ chối tại đây.
 */
const sniffThenPipe = (
  file: Express.Multer.File,
  allowedMimes: string[],
  onValid: (passthrough: PassThrough) => void,
  onInvalid: (error: Error) => void,
) => {
  const chunks: Buffer[] = [];
  let collected = 0;
  let decided = false;
  const passthrough = new PassThrough();

  const decide = async () => {
    if (decided) return;
    decided = true;
    const head = Buffer.concat(chunks);
    const detected = await fileTypeFromBuffer(head).catch(() => undefined);
    const detectedMime = detected?.mime;
    // PDF/ảnh/video đều có magic bytes rõ ràng; không nhận diện được → từ chối
    if (!allowedMimes.includes(file.mimetype) || !mimesMatch(file.mimetype, detectedMime)) {
      file.stream.destroy();
      onInvalid(
        new AppError(
          `Nội dung tệp không khớp định dạng khai báo (${file.mimetype}). Chỉ chấp nhận: ${allowedMimes.join(", ")}`,
          400,
        ),
      );
      return;
    }
    onValid(passthrough);
    passthrough.write(head);
    file.stream.pipe(passthrough);
  };

  const onData = (chunk: Buffer) => {
    chunks.push(chunk);
    collected += chunk.length;
    if (collected >= SNIFF_BYTES) {
      file.stream.off("data", onData);
      file.stream.pause();
      void decide().then(() => file.stream.resume());
    }
  };
  file.stream.on("data", onData);
  file.stream.once("end", () => {
    if (!decided) void decide().then(() => passthrough.end());
  });
  file.stream.once("error", (err) => onInvalid(err));
};

class CloudinaryStorage implements StorageEngine {
  constructor(private readonly options: StorageOptions) {}

  _handleFile(
    _req: Request,
    file: Express.Multer.File,
    cb: (error?: any, info?: Partial<Express.Multer.File>) => void,
  ): void {
    const resourceType: ResourceType = this.options.resourceTypeFor
      ? this.options.resourceTypeFor(file.mimetype)
      : file.mimetype.startsWith("video/")
        ? "video"
        : file.mimetype.startsWith("image/")
          ? "image"
          : "raw";
    const isImage = resourceType === "image";

    sniffThenPipe(
      file,
      this.options.allowedMimes,
      (stream) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            folder: this.options.folder,
            resource_type: resourceType,
            ...(isImage && this.options.transformation ? { transformation: this.options.transformation } : {}),
            // Tệp không phải ảnh/video: buộc tải về thay vì mở trong trình duyệt
            ...(resourceType === "raw" ? { flags: "attachment" } : {}),
          },
          (error, result) => {
            if (error || !result) {
              return cb(error ?? new Error("Upload thất bại"));
            }

            if (
              isImage &&
              this.options.minImageDimension &&
              (result.width ?? 0) < this.options.minImageDimension &&
              (result.height ?? 0) < this.options.minImageDimension
            ) {
              cloudinary.uploader.destroy(result.public_id, () => {});
              return cb(
                new AppError(
                  `Ảnh quá nhỏ (${result.width}x${result.height}px). Vui lòng chọn ảnh có độ phân giải tối thiểu ${this.options.minImageDimension}x${this.options.minImageDimension}px.`,
                  400,
                ),
              );
            }

            cb(undefined, {
              path: result.secure_url,
              filename: result.public_id,
              width: result.width,
              height: result.height,
              resourceType: result.resource_type as ResourceType,
            } as Partial<Express.Multer.File>);
          },
        );
        stream.pipe(uploadStream);
      },
      (error) => cb(error),
    );
  }

  _removeFile(_req: Request, file: Express.Multer.File & { filename: string }, cb: (error: Error | null) => void): void {
    const resourceType = (file as any).resourceType ?? "image";
    cloudinary.uploader.destroy(file.filename, { resource_type: resourceType }, (error) => cb(error ?? null));
  }
}

const mimeFilter =
  (allowed: string[], label: string) =>
  (_req: Express.Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new AppError(`Chỉ chấp nhận ${label}`, 400));
  };

// ─── Ảnh sản phẩm (10 gallery + 1 thumbnail) ────────────────────────────────
const productUpload = multer({
  storage: new CloudinaryStorage({
    folder: "products",
    allowedMimes: IMAGE_MIMES,
    transformation: [{ width: 3000, height: 3000, crop: "limit", quality: "auto:best" }],
    minImageDimension: MIN_PRODUCT_IMAGE_DIMENSION,
  }),
  fileFilter: mimeFilter(IMAGE_MIMES, "ảnh JPG, PNG, WEBP"),
  limits: { fileSize: UPLOAD_LIMITS.IMAGE, files: 11 },
});
export const uploadProductImages = productUpload.fields([
  { name: "images", maxCount: 10 },
  { name: "thumbnail", maxCount: 1 },
]);

// ─── Ảnh danh mục ────────────────────────────────────────────────────────────
const categoryUpload = multer({
  storage: new CloudinaryStorage({
    folder: "categories",
    allowedMimes: IMAGE_MIMES,
    transformation: [{ width: 1600, height: 1600, crop: "limit", quality: "auto:good" }],
  }),
  fileFilter: mimeFilter(IMAGE_MIMES, "ảnh JPG, PNG, WEBP"),
  limits: { fileSize: UPLOAD_LIMITS.IMAGE, files: 1 },
});
export const uploadCategoryThumbnail = categoryUpload.single("thumbnail");

// ─── Media đánh giá (ảnh ≤ 5MB, video ≤ 30MB, tối đa 5 tệp) ─────────────────
const reviewUpload = multer({
  storage: new CloudinaryStorage({
    folder: "reviews",
    allowedMimes: [...IMAGE_MIMES, ...VIDEO_MIMES],
    transformation: [{ width: 1200, height: 1200, crop: "limit", quality: "auto:good" }],
  }),
  fileFilter: (req, file, cb) => {
    if (![...IMAGE_MIMES, ...VIDEO_MIMES].includes(file.mimetype)) {
      return cb(new AppError("Chỉ chấp nhận ảnh (JPG, PNG, WEBP) hoặc video (MP4, WebM, MOV)", 400));
    }
    // Multer chỉ có một fileSize chung → ảnh kiểm tra thêm qua Content-Length ước lượng ở service
    (req as any)._uploadKinds = [...((req as any)._uploadKinds ?? []), file.mimetype.split("/")[0]];
    cb(null, true);
  },
  limits: { fileSize: UPLOAD_LIMITS.REVIEW_VIDEO, files: 5 },
});
export const uploadReviewMedia = reviewUpload.array("media", 5);

// ─── Tệp chat: ảnh, video, PDF — 1 tệp ≤ 10MB ───────────────────────────────
const CHAT_MIMES = [...IMAGE_MIMES_WITH_GIF, ...VIDEO_MIMES, ...DOC_MIMES];
const chatUpload = multer({
  storage: new CloudinaryStorage({
    folder: "chat",
    allowedMimes: CHAT_MIMES,
    transformation: [{ width: 1280, height: 1280, crop: "limit", quality: "auto:good" }],
    resourceTypeFor: (mime) => (mime.startsWith("video/") ? "video" : mime.startsWith("image/") ? "image" : "raw"),
  }),
  fileFilter: mimeFilter(CHAT_MIMES, "ảnh, video hoặc PDF"),
  limits: { fileSize: UPLOAD_LIMITS.CHAT_FILE, files: 1 },
});
export const uploadChatMedia = chatUpload.single("file");

// ─── Ảnh cài đặt (banner, about) ────────────────────────────────────────────
const settingUpload = multer({
  storage: new CloudinaryStorage({
    folder: "settings",
    allowedMimes: IMAGE_MIMES_WITH_GIF,
    transformation: [{ width: 1920, height: 1920, crop: "limit", quality: "auto:good" }],
  }),
  fileFilter: mimeFilter(IMAGE_MIMES_WITH_GIF, "ảnh JPG, PNG, WEBP, GIF"),
  limits: { fileSize: UPLOAD_LIMITS.IMAGE, files: 1 },
});
export const uploadSettingImage = settingUpload.single("image");

// ─── Ảnh đại diện người dùng ─────────────────────────────────────────────────
const avatarUpload = multer({
  storage: new CloudinaryStorage({
    folder: "avatars",
    allowedMimes: IMAGE_MIMES,
    transformation: [{ width: 512, height: 512, crop: "fill", gravity: "face", quality: "auto:good" }],
  }),
  fileFilter: mimeFilter(IMAGE_MIMES, "ảnh JPG, PNG, WEBP"),
  limits: { fileSize: UPLOAD_LIMITS.AVATAR, files: 1 },
});
export const uploadAvatar = avatarUpload.single("avatar");

// ─── Dọn file đã lên Cloudinary nếu request kết thúc bằng lỗi ───────────────
// Với multipart không validate body trước khi upload được, nên nếu validate/service
// lỗi sau đó thì xoá file để không tạo "file mồ côi".
export const cleanupUploadsOnError = (req: Request, res: Response, next: NextFunction) => {
  res.on("finish", () => {
    if (res.statusCode < 400) return;
    const files: Express.Multer.File[] = [];
    if (req.file) files.push(req.file);
    if (Array.isArray(req.files)) files.push(...req.files);
    else if (req.files && typeof req.files === "object") {
      for (const list of Object.values(req.files as Record<string, Express.Multer.File[]>)) files.push(...list);
    }
    for (const f of files) {
      if (!f.filename) continue;
      const resourceType = (f as any).resourceType ?? (f.mimetype?.startsWith("video/") ? "video" : "image");
      cloudinary.uploader
        .destroy(f.filename, { resource_type: resourceType })
        .catch((err) => logger.warn(`[Upload] Không dọn được file mồ côi ${f.filename}: ${err?.message}`));
    }
  });
  next();
};
