-- Bổ sung nguồn có giá cho các loài hiện đang thiếu dữ liệu.
-- Chạy sau 2026-12-08-orchid-price-seed-sources.sql và source-fixes.sql.
-- Có thể chạy lặp lại an toàn.
BEGIN;

WITH defaults(name, url, source_type, price_scope, default_species) AS (
  VALUES
    ('Sfarm - Giá lan Long Tu', 'https://sfarm.vn/cach-trong-va-cham-soc-lan-long-tu/', 'website', 'Giá lan Long Tu theo cây lớn/cây nhỏ', 'Dendrobium primulinum'),
    ('Nông Nghiệp Phố - Giá lan Trầm công nghiệp', 'https://nongnghieppho.vn/blogs/news/bi-quyet-phan-biet-lan-tram-rung-va-tram-cong-nghiep-nong-nghiep-pho', 'website', 'Giá gốc lan Trầm công nghiệp', 'Lan Trầm'),
    ('Phong Lan Rừng - Bảng giá nhiều loại lan', 'https://www.phonglanrung.com/', 'website', 'Giá niêm yết nhiều loại lan rừng và lan kiếm', NULL),
    ('Shop Thái Hoa - Giá Hoàng Thảo Vôi', 'https://shopthaihoa.vn/hoa-lan-hoang-thao-voi/', 'website', 'Giá Hoàng Thảo Vôi theo kích thước cây trưởng thành', 'Dendrobium cretaceum'),
    ('Khu Vườn Xanh - Giá lan Ngọc Điểm', 'https://khuvuonxanh.com/lan-ngoc-diem-dai-chau/', 'website', 'Giá lan Ngọc Điểm theo số cặp lá', 'Rhynchostylis gigantea'),
    ('Izumi - Giá Hoàng Nhạn và Tam Bảo Sắc', 'https://izumi.edu.vn/blog-2/ky-thuat-trong-lan-tam-bao-sac-vi-cb/', 'website', 'Giá cây Hoàng Nhạn và Tam Bảo Sắc', NULL),
    ('Tripi - Giá chậu Tam Bảo Sắc', 'https://tripi.vn/blog/vi/kinh-nghiem-hay/lan-tam-bao-sac-huong-dan-trong-va-cham-soc-de-hoa-no-ruc-ro-tripi', 'website', 'Giá chậu lan Tam Bảo Sắc', 'Aerides falcata'),
    ('TTXVN/Baomoi - Giá lan Ngọc Điểm', 'https://baomoi.com/lam-giau-tu-trong-hoa-lan-c33368221.epi', 'news', 'Giá lan Ngọc Điểm theo độ lớn cây', 'Rhynchostylis gigantea')
)
INSERT INTO "orchid_price_sources" ("name", "url", "source_type", "price_scope", "default_species", "enabled", "created_at", "updated_at", "version")
SELECT d.name, d.url, d.source_type, d.price_scope, d.default_species, true, now(), now(), 1
FROM defaults d
WHERE NOT EXISTS (
  SELECT 1 FROM "orchid_price_sources" s
  WHERE s.url = d.url AND s.deleted_at IS NULL
);

COMMIT;
