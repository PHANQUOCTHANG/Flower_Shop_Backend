import express, { Application } from "express";
import cors from "cors";
import helmet from "helmet";
import { globalRateLimiter } from "./middleware/rateLimiter.middleware";

const app: Application = express();

// Số lớp proxy phía trước (Render = 1). Sai số này → mọi khách chung một IP → chung hạn mức.
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS ?? 1));
app.disable("x-powered-by");

// 1. Helmet — bảo vệ HTTP headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);

// 2. CORS trước rate limiter để phản hồi 429 vẫn có header CORS (trình duyệt hiển thị
//    đúng thông báo "thử lại sau" thay vì lỗi CORS)
const allowedOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)
  : ["http://localhost:3000", "http://localhost:5173"];

app.use(
  cors({
    origin: allowedOrigins,
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE",
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  }),
);

// 3. Global Rate Limiter - bảo vệ cơ bản
app.use("/api", globalRateLimiter);

export default app;
