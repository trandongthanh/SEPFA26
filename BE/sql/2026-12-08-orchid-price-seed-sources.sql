-- Bổ sung các nguồn giá lan theo từng nhóm loài.
-- Chạy sau 2026-12-08-orchid-price-ai.sql. Có thể chạy lặp lại an toàn.
BEGIN;

WITH defaults(name, url, source_type, price_scope, default_species) AS (
  VALUES
    ('Vinh Thắm Orchids - Bảng giá', 'https://vinhthamorchids.com.vn/bang-gia/', 'website', 'Giá lan Hồ Điệp theo sản phẩm', 'Phalaenopsis'),
    ('BAB Orchids', 'https://www.bab-orchids.com/', 'website', 'Giá Lan Hồ Điệp theo chậu/sản phẩm', 'Phalaenopsis'),
    ('Beautiful Orchids', 'https://lanhodiepdep.com/collections/all?page=1', 'website', 'Giá Lan Hồ Điệp theo sản phẩm', 'Phalaenopsis'),
    ('Tâm Như Hoa - Phalaenopsis', 'https://tamnhuhoa.com/en/product-category/lan-ho-diep/', 'website', 'Giá Lan Hồ Điệp theo sản phẩm', 'Phalaenopsis'),
    ('Orchids World - Lan Hồ Điệp giống', 'https://phonglanvietnam.com/lan-ho-diep/lan-ho-diep-giong', 'website', 'Giá cây Lan Hồ Điệp giống/trưởng thành', 'Phalaenopsis'),
    ('Hoa Lan Khánh Linh', 'https://hoalankhanhlinh.com/gia-hoa-lan-ho-diep-hien-nay-bao-nhieu', 'website', 'Bài tổng hợp giá Lan Hồ Điệp', 'Phalaenopsis'),
    ('Hoa 10h - nhiều loại lan', 'https://hoa10h.vn/lan-ho-diep/', 'website', 'Giá sản phẩm lan theo chậu/cành', NULL),
    ('Cửa hàng Jack - Vanda', 'https://cuahangjack.com/blogs/news/gia-ban-hoa-lan-vanda-tai-vuon-hoa-lan-long-an-cua-hang-jack', 'website', 'Giá Lan Vanda tại vườn', 'Vanda'),
    ('Cửa hàng Jack - Cattleya', 'https://cuahangjack.com/blogs/news/lan-cattleya', 'website', 'Giá Lan Cattleya theo quy cách cây', 'Cattleya'),
    ('Vườn Lan Thành Nguyễn - Hoàng Thảo Kèn', 'https://thanhorchid.com/san-pham/hoang-thao-ken/', 'website', 'Giá giò Hoàng Thảo Kèn', 'Lan Hoàng Thảo Kèn'),
    ('Siêu thị Hoa Lan - Hoàng Thảo Vôi', 'https://sieuthihoalan.com/lan-rung-rung-lai-tao/3203-hoang-thao-voi.html', 'website', 'Giá Hoàng Thảo Vôi', 'Dendrobium cretaceum'),
    ('Tripi - Hạc Vỹ', 'https://www.tripi.vn/blog/vi/kinh-nghiem-hay/ky-thuat-trong-va-cham-soc-lan-hac-vy-de-hoa-no-deu-toa-sac-ruc-ro-tripi', 'website', 'Giá Lan Hạc Vỹ', 'Dendrobium aphyllum'),
    ('Tuổi Trẻ - Ngọc Điểm', 'https://tuoitre.vn/khoahocphothong/trong-lan-ngoc-diem-loi-nhuan-cao-104204783.htm', 'news', 'Giá Lan Ngọc Điểm/Đai Châu', 'Rhynchostylis gigantea'),
    ('Flosa - Tam Bảo Sắc', 'https://flosa.vn/de/blogs/y-nghia-hoa/hoa-lan-tam-bao-sac', 'website', 'Giá Lan Tam Bảo Sắc', 'Aerides falcata'),
    ('Khu Vườn Xanh - Lan Trầm', 'https://khuvuonxanh.com/cay-lan-tram/', 'website', 'Giá Lan Trầm', 'Lan Trầm'),
    ('Cửa hàng Jack - Hải Yến', 'https://cuahangjack.com/blogs/news/hoa-lan-hai-yen-la-gi', 'website', 'Giá Lan Hải Yến', 'Lan Hải Yến'),
    ('Vườn Lan - Hỏa Hoàng', 'https://vuonlan.net/ky-thuat-trong-cham-soc-va-phan-thuoc-cho-lan-hoa-hoang/', 'website', 'Giá Lan Hỏa Hoàng', 'Ascocentrum miniatum'),
    ('VnExpress - Địa Lan Trần Mộng', 'https://vnexpress.net/lan-tien-vua-mat-nua-gia-4839424.html', 'news', 'Giá Địa Lan Trần Mộng', 'Cymbidium trần mộng'),
    ('SGGP - Mokara và Dendrobium', 'https://www.sggp.org.vn/lan-mokara-va-dendrobium-cua-tphcm-hut-hang-post507957.html', 'news', 'Giá Lan Mokara/Dendrobium', 'Mokara'),
    ('VietnamNet - thị trường hoa lan', 'https://vietnamnet.vn/en/flower-markets-see-peak-activity-on-pre-tet-days-710067.html', 'news', 'Giá tham khảo thị trường Lan Hồ Điệp', 'Phalaenopsis')
)
INSERT INTO "orchid_price_sources" ("name", "url", "source_type", "price_scope", "default_species", "enabled", "created_at", "updated_at", "version")
SELECT d.name, d.url, d.source_type, d.price_scope, d.default_species, true, now(), now(), 1
FROM defaults d
WHERE NOT EXISTS (
  SELECT 1 FROM "orchid_price_sources" s
  WHERE s.url = d.url AND s.deleted_at IS NULL
);

COMMIT;
