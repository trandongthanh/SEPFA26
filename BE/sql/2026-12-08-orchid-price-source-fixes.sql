-- Vô hiệu hóa URL Hoàng Thảo Kèn đã trả 404 trong lần quét gần nhất.
-- Có thể chạy lặp lại an toàn.
UPDATE "orchid_price_sources"
SET "enabled" = false, "updated_at" = now()
WHERE "url" = 'https://thanhorchid.com/san-pham/hoang-thao-ken/'
  AND "deleted_at" IS NULL;
