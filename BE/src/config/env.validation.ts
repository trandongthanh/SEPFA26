import * as Joi from 'joi';

// SMTP được coi là bật khi SMTP_HOST có giá trị (không rỗng).
const SMTP_ENABLED = Joi.string().min(1).required();

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: Joi.number().port().default(3000),

  // Cloud tiêm DATABASE_URL (1 chuỗi) — có nó thì bộ DB_* rời không bắt buộc.
  DATABASE_URL: Joi.string().uri().optional(),
  DB_HOST: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.required(),
  }),
  DB_PORT: Joi.number().port().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.required(),
  }),
  DB_USERNAME: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.required(),
  }),
  DB_PASSWORD: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.required(),
  }),
  DB_NAME: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.required(),
  }),

  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_ACCESS_EXPIRES: Joi.string().default('15m'),
  JWT_REFRESH_SECRET: Joi.string()
    .min(32)
    .required()
    .disallow(Joi.ref('JWT_ACCESS_SECRET')),
  JWT_REFRESH_EXPIRES: Joi.string().default('7d'),

  BCRYPT_SALT_ROUNDS: Joi.number().integer().min(10).max(15).default(12),

  DATA_ENCRYPTION_KEY: Joi.string().hex().length(64).required(),

  SEED_ADMIN_EMAIL: Joi.string().email().required(),
  SEED_ADMIN_PASSWORD: Joi.string().min(8).required(),
  STREAM_API_KEY: Joi.string().required(),
  STREAM_API_SECRET: Joi.string().required(),

  // ===== Video call 1-1 (src/video-calls) — đều có mặc định =====
  // Call type riêng trên GetStream (tạo bằng script src/video-calls/scripts/setup-stream-call-type.ts).
  STREAM_CALL_TYPE: Joi.string()
    .pattern(/^[a-z0-9_]+$/)
    .default('lancare_call'),
  // User hệ thống đứng tên mọi cuộc gọi trên GetStream.
  STREAM_SYSTEM_USER_ID: Joi.string().default('lancare-system'),
  // Đổ chuông bao lâu thì thành cuộc gọi nhỡ (MISSED).
  VIDEO_CALL_RING_TIMEOUT_SECONDS: Joi.number()
    .integer()
    .min(10)
    .max(300)
    .default(45),
  // Đang nói mà thiếu người được chờ quay lại bao lâu trước khi DROPPED.
  VIDEO_CALL_RECONNECT_GRACE_SECONDS: Joi.number()
    .integer()
    .min(10)
    .max(600)
    .default(300),
  // Thời lượng tối đa tính từ lúc nghe (TIMEOUT).
  VIDEO_CALL_MAX_DURATION_SECONDS: Joi.number()
    .integer()
    .min(60)
    .max(14400)
    .default(3600),

  CLOUDINARY_URL: Joi.string()
    .pattern(/^cloudinary:\/\//)
    .optional(),
  APP_BASE_URL: Joi.string().uri().when('SMTP_HOST', {
    is: SMTP_ENABLED,
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),

  // Đã dùng ở main.ts/typeorm.config.ts từ trước nhưng chưa khai schema — bổ sung cho tường minh.
  CORS_ORIGIN: Joi.string().optional(),
  DB_SSL: Joi.string().valid('true', 'false').optional(),

  // Bảo vệ trang /api/docs. Để trống ở local → vào thẳng; set trên prod → đòi Basic Auth.
  SWAGGER_USER: Joi.string().optional(),
  SWAGGER_PASSWORD: Joi.string().optional(),

  // Webhook SePay xác thực bằng API key (so sánh constant-time) — KHÔNG JWT.
  SEPAY_WEBHOOK_KEY: Joi.string().min(16).required(),

  // Đo km lấy cây qua Goong DistanceMatrix. Production BẮT BUỘC (thiếu key = phí sai âm thầm);
  // development/test để trống → đường chim bay × 1.3 (cách lấy key: .env.example).
  GOONG_API_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(1).required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  // Khoá bí mật sinh mã kỳ 4 số trong ảnh báo cáo (giám sát cây). Production BẮT BUỘC ≥ 16 ký tự;
  // dev/test để trống → khoá dev cố định trong code. Mã đã nộp lưu ở care_reports.period_code.
  MONITORING_CODE_SECRET: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(16).required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  // Tiền bảo đảm khai giá của khách: khai vượt MIN_MULTIPLIER × giá gói thì nộp PERCENT % giá khai.
  // PERCENT = 0 → tắt tính năng. Số chốt vào từng cây lúc tạo đơn, đổi env không ảnh hưởng đơn đã tạo.
  DECLARED_DEPOSIT_PERCENT: Joi.number().integer().min(0).max(100).default(10),
  DECLARED_DEPOSIT_MIN_MULTIPLIER: Joi.number().integer().min(0).default(2),
  // Lệnh chi cho vườn chờ bao nhiêu PHÚT để admin đối soát trước khi chi (mặc định 4320 = 3 ngày).
  // Máy demo đặt vài phút hoặc 0 để chi tiền công ngay sau khi đơn hoàn tất. Chỉ áp cho lệnh tạo SAU khi đổi.
  DISBURSE_HOLD_MINUTES: Joi.number().integer().min(0).default(4320),
  // Vườn bấm "Bắt đầu bàn giao cây" được từ giờ hẹn trừ bao nhiêu PHÚT (mặc định 180). Máy demo đặt số lớn để bấm ngay.
  HANDOVER_OPEN_BEFORE_MINUTES: Joi.number().integer().min(0).default(180),
  // Ảnh tại chỗ của vườn phải cách điểm lấy cây tối đa bao nhiêu MÉT lúc nhận cây (mặc định 500). 0 = tắt kiểm.
  PICKUP_PHOTO_MAX_DISTANCE_M: Joi.number().integer().min(0).default(500),
  // Khách khiếu nại việc vườn giữ phí lấy cây trong bao nhiêu PHÚT kể từ lúc đơn huỷ (mặc định 4320 = 3 ngày).
  // Lệnh chi phí lấy cây chờ ít nhất bằng số này, kể cả khi DISBURSE_HOLD_MINUTES nhỏ hơn.
  PICKUP_FEE_COMPLAINT_MINUTES: Joi.number().integer().min(0).default(4320),
  PLANTNET_API_KEY: Joi.string().allow('').optional(),
  PLANTNET_PROJECT: Joi.string().default('all'),
  PLANT_ID_API_KEY: Joi.string().allow('').optional(),

  // Tài khoản nhận tiền in lên mã VietQR (default chỉ để dev/demo).
  BANK_BIN: Joi.string().default('970422'),
  BANK_ACCOUNT_NUMBER: Joi.string().default('0000000000'),
  BANK_ACCOUNT_NAME: Joi.string().default('LANCARE HUB'),

  // ===== AI eKYC Service (Self-hosted Python/FastAPI) =====
  AI_SERVICE_URL: Joi.string().uri().default('http://localhost:8000'),
  // LLM xử lý chuẩn hóa mẫu giá lan; tuyệt đối không đưa biến này vào FE/MOBILE.
  OPENAI_API_KEY: Joi.string().allow('').optional(),
  OPENAI_ORCHID_PRICE_MODEL: Joi.string().default('gpt-4o-mini'),
  ORCHID_PRICE_AI_URL: Joi.string().uri().default('http://localhost:8010'),
  ORCHID_PRICE_AI_TIMEOUT_MS: Joi.number().integer().min(5000).default(30000),

  // ===== Google Sign-In =====
  // Client ID OAuth (web, android, ios...) cách nhau dấu phẩy — aud hợp lệ của ID token.
  // Để trống → POST /auth/google trả 503 GOOGLE_AUTH_NOT_CONFIGURED.
  GOOGLE_CLIENT_IDS: Joi.string().allow('').optional(),

  // ===== SMTP (gửi mật khẩu cho tài khoản tạo bằng Google) =====
  // Để trống SMTP_HOST → không gửi mail, chỉ log cảnh báo (dev).
  // Có SMTP_HOST → bắt buộc USER/PASS + APP_BASE_URL (link "Đổi mật khẩu" trong mail
  // phải là URL tuyệt đối) — thiếu thì app không khởi động thay vì gửi mail hỏng.
  SMTP_HOST: Joi.string().allow('').optional(),
  SMTP_PORT: Joi.number().port().default(587),
  SMTP_USER: Joi.string().when('SMTP_HOST', {
    is: SMTP_ENABLED,
    then: Joi.required(),
    otherwise: Joi.allow('').optional(),
  }),
  SMTP_PASS: Joi.string().when('SMTP_HOST', {
    is: SMTP_ENABLED,
    then: Joi.required(),
    otherwise: Joi.allow('').optional(),
  }),
  MAIL_FROM: Joi.string().allow('').optional(),

  // 'true' → tin X-Forwarded-For (có proxy đứng trước: nginx, Render...). Trên Vercel tự bật
  // (process.env.VERCEL) — không cần đặt. Chạy thẳng không qua proxy: KHÔNG đặt (xem main.ts).
  TRUST_PROXY: Joi.string().valid('true', 'false').optional(),

  // ===== Rate limit (@nestjs/throttler) =====
  // 'true' → tắt hẳn rate limit (CHỈ cho e2e — test đăng nhập hàng chục lần/phút).
  // Production cấm bật: lỡ copy .env test lên server là app không khởi động.
  THROTTLE_DISABLED: Joi.string()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.valid('false'),
      otherwise: Joi.valid('true', 'false'),
    })
    .optional(),

  // ===== FPT.AI eKYC (Deprecated - kept for backward compatibility) =====
  FPTAI_API_KEY: Joi.string().allow('').optional().default(''),
});
