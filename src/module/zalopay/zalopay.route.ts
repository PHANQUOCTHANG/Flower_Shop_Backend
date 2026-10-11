import { Router } from "express";
import * as zalopayCtrl from "./zalopay.controller";

const router = Router();

// [POST] ZaloPay gọi server-to-server để thông báo kết quả — không cần auth
router.post("/callback", zalopayCtrl.zalopayCallback);

// Truy vấn trạng thái thanh toán dùng chung cho mọi cổng: GET /orders/:id/status

export default router;
