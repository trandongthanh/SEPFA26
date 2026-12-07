-- =====================================================================================
-- SQL cho DB KHÔNG chạy synchronize (prod / DB dùng chung) — nhánh feature/orchid-species
-- Danh mục loại lan cho ô chọn "Loại lan" lúc đặt đơn (mentor 07/12/2026: chọn từ danh sách có sẵn,
-- dropdown có ô tìm). API: GET /api/v1/orchid-species?q=&limit=
--   orchid_species = bảng mới + 40 dòng (8 nhóm lai thương mại + 32 loài lan rừng có ở Việt Nam)
-- Nguồn: tên khoa học đối chiếu Kew POWO (dữ liệu WCVP bản 2026-06), mọi tên đều là tên được chấp nhận
-- và có phân bố ở Việt Nam; tên Việt theo "Lan Việt Nam và Tên khoa học" (Hội Hoa Lan Việt Nam,
-- lược kê theo Phạm Hoàng Hộ và Trần Hợp). Mokara: sổ RHS nay ghi chi ×Aranda.
-- search_text sinh bằng toSearchText() (src/orchid-species/search-text.ts): chữ thường, bỏ dấu, đ→d.
-- Sửa tay một dòng thì phải sinh lại search_text theo đúng cách đó.
-- Tên index/CHECK/PK khớp entity → sau khi chạy, synchronize không drop/tạo lại.
--
-- Chạy (thư mục BE):  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/2026-12-07-orchid-species.sql
-- Chạy TRƯỚC khi deploy BE mới (thiếu bảng → GET /orchid-species lỗi 500).
-- Chạy lại nhiều lần không lỗi, không nhân đôi (IF NOT EXISTS + ON CONFLICT (code) DO UPDATE).
-- Không đụng bảng nào khác: đơn vẫn lưu tên loài dạng chữ ở plants.species_name.
-- CHƯA chạy trên DB deploy.
-- Kiểm sau khi chạy:
--   SELECT count(*) FROM orchid_species WHERE is_active;   -- 40
-- =====================================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS "orchid_species" (
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  "version" integer NOT NULL DEFAULT 1,
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "code" varchar(64) NOT NULL,
  "vietnamese_name" varchar(150) NOT NULL,
  "other_names" varchar(255),
  "scientific_name" varchar(150) NOT NULL,
  "genus" varchar(80) NOT NULL,
  "kind" varchar(20) NOT NULL,
  "source" varchar(255) NOT NULL,
  "search_text" text NOT NULL,
  "sort_order" integer NOT NULL DEFAULT 100,
  "is_active" boolean NOT NULL DEFAULT true,
  CONSTRAINT "CHK_orchid_species_kind" CHECK ("kind" IN ('SPECIES','HYBRID_GROUP')),
  CONSTRAINT "PK_orchid_species_id" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_orchid_species_code" ON "orchid_species" ("code");

INSERT INTO "orchid_species"
  ("code", "vietnamese_name", "other_names", "scientific_name", "genus", "kind", "source", "search_text", "sort_order")
VALUES
  ('phalaenopsis-hybrid', 'Hồ điệp', 'Lan hồ điệp lai', 'Phalaenopsis (lai)', 'Phalaenopsis', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:30326-1', 'ho diep lan ho diep lai phalaenopsis (lai)', 1),
  ('dendrobium-hybrid', 'Dendro (nắng, màu)', 'Dendro nắng, Dendro màu, Hoàng thảo lai', 'Dendrobium (lai)', 'Dendrobium', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:325886-2', 'dendro (nang, mau) dendro nang, dendro mau, hoang thao lai dendrobium (lai)', 2),
  ('cattleya-hybrid', 'Cát lan', 'Cattleya, Lan hoàng hậu', 'Cattleya (lai)', 'Cattleya', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:28960-1', 'cat lan cattleya, lan hoang hau cattleya (lai)', 3),
  ('mokara-hybrid', 'Mokara', 'Aranda', '×Aranda (lai, trước đây ×Mokara)', 'Aranda', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:30004-1', 'mokara aranda ×aranda (lai, truoc day ×mokara)', 4),
  ('oncidium-hybrid', 'Vũ nữ', 'Oncidium', 'Oncidium (lai)', 'Oncidium', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:331250-2', 'vu nu oncidium oncidium (lai)', 5),
  ('vanda-hybrid', 'Vanda', 'Vân lan', 'Vanda (lai)', 'Vanda', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:30077641-2', 'vanda van lan vanda (lai)', 6),
  ('cymbidium-hybrid', 'Địa lan', 'Lan kiếm lai, Cymbidium', 'Cymbidium (lai)', 'Cymbidium', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:330383-2', 'dia lan lan kiem lai, cymbidium cymbidium (lai)', 7),
  ('paphiopedilum-hybrid', 'Lan hài lai', 'Vệ hài, Tiên hài lai', 'Paphiopedilum (lai)', 'Paphiopedilum', 'HYBRID_GROUP', 'RHS Orchid Register; chi: https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:327473-2', 'lan hai lai ve hai, tien hai lai paphiopedilum (lai)', 8),
  ('dendrobium-anosmum', 'Phi điệp tím', 'Giả hạc, Lưỡng điểm hạc', 'Dendrobium anosmum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:626808-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'phi diep tim gia hac, luong diem hac dendrobium anosmum', 20),
  ('rhynchostylis-gigantea', 'Ngọc điểm', 'Đai châu, Nghinh xuân', 'Rhynchostylis gigantea', 'Rhynchostylis', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:655695-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'ngoc diem dai chau, nghinh xuan rhynchostylis gigantea', 21),
  ('dendrobium-chrysotoxum', 'Kim điệp', 'Hoàng thảo kim điệp, Hoàng lạp', 'Dendrobium chrysotoxum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627099-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'kim diep hoang thao kim diep, hoang lap dendrobium chrysotoxum', 22),
  ('dendrobium-nobile', 'Hoàng thảo dẹt', 'Phi điệp kép, Hoàng thảo đùi gà, Hoàng thảo cẳng gà', 'Dendrobium nobile', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:628105-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'hoang thao det phi diep kep, hoang thao dui ga, hoang thao cang ga dendrobium nobile', 23),
  ('dendrobium-amabile', 'Thủy tiên tím', 'Thủy tiên hường, Hoàng thảo tím', 'Dendrobium amabile', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:626784-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'thuy tien tim thuy tien huong, hoang thao tim dendrobium amabile', 24),
  ('aerides-odorata', 'Quế lan hương', 'Giáng hương', 'Aerides odorata', 'Aerides', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:615287-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'que lan huong giang huong aerides odorata', 25),
  ('rhynchostylis-retusa', 'Đuôi cáo', 'Đuôi chồn', 'Rhynchostylis retusa', 'Rhynchostylis', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:655701-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'duoi cao duoi chon rhynchostylis retusa', 26),
  ('dendrobium-aphyllum', 'Hoàng thảo hạc vĩ', 'Hạc vĩ', 'Dendrobium aphyllum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:626817-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'hoang thao hac vi hac vi dendrobium aphyllum', 100),
  ('dendrobium-gratiosissimum', 'Ý thảo', 'Hoàng thảo ý thảo', 'Dendrobium gratiosissimum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627561-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'y thao hoang thao y thao dendrobium gratiosissimum', 100),
  ('dendrobium-densiflorum', 'Thủy tiên mỡ gà', 'Thủy tiên vàng', 'Dendrobium densiflorum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627283-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'thuy tien mo ga thuy tien vang dendrobium densiflorum', 100),
  ('dendrobium-lindleyi', 'Vảy rồng', 'Kim điệp vảy cá, Vảy rắn', 'Dendrobium lindleyi', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627858-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'vay rong kim diep vay ca, vay ran dendrobium lindleyi', 100),
  ('dendrobium-heterocarpum', 'Nhất điểm hoàng', NULL, 'Dendrobium heterocarpum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627610-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'nhat diem hoang dendrobium heterocarpum', 100),
  ('dendrobium-lituiflorum', 'Hoàng thảo loa kèn', NULL, 'Dendrobium lituiflorum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627868-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'hoang thao loa ken dendrobium lituiflorum', 100),
  ('dendrobium-primulinum', 'Long tu', 'Hoàng thảo long tu', 'Dendrobium primulinum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:628328-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'long tu hoang thao long tu dendrobium primulinum', 100),
  ('dendrobium-parishii', 'Trầm tím', 'Song hồng', 'Dendrobium parishii', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:628214-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'tram tim song hong dendrobium parishii', 100),
  ('dendrobium-devonianum', 'Tam bảo sắc', 'Phương dung, Hoàng thảo mỹ dung', 'Dendrobium devonianum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627290-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'tam bao sac phuong dung, hoang thao my dung dendrobium devonianum', 100),
  ('dendrobium-wardianum', 'Tứ bảo sắc', 'Ngũ tinh', 'Dendrobium wardianum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:628942-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'tu bao sac ngu tinh dendrobium wardianum', 100),
  ('dendrobium-chrysanthum', 'Ngọc vạn vàng', 'Hoàng thảo hoa vàng', 'Dendrobium chrysanthum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627085-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'ngoc van vang hoang thao hoa vang dendrobium chrysanthum', 100),
  ('dendrobium-crystallinum', 'Phi điệp đơn', 'Ngọc vạn pha lê, Hoàng thảo ngọc thạch', 'Dendrobium crystallinum', 'Dendrobium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:627204-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'phi diep don ngoc van pha le, hoang thao ngoc thach dendrobium crystallinum', 100),
  ('aerides-multiflora', 'Giáng hương nhiều hoa', 'Sóc lào', 'Aerides multiflora', 'Aerides', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:1009116-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'giang huong nhieu hoa soc lao aerides multiflora', 100),
  ('holcoglossum-kimballianum', 'Tóc tiên', NULL, 'Holcoglossum kimballianum', 'Holcoglossum', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:638875-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'toc tien holcoglossum kimballianum', 100),
  ('thunia-alba', 'Bạch hạc', 'Hạc đính trắng', 'Thunia alba', 'Thunia', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:660350-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'bach hac hac dinh trang thunia alba', 100),
  ('calanthe-tankervilleae', 'Hạc đính', 'Lan hạc đính nâu, Phaius tankervilleae', 'Calanthe tankervilleae', 'Calanthe', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:77214592-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'hac dinh lan hac dinh nau, phaius tankervilleae calanthe tankervilleae', 100),
  ('cymbidium-ensifolium', 'Thanh ngọc', 'Thanh lan', 'Cymbidium ensifolium', 'Cymbidium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:624992-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'thanh ngoc thanh lan cymbidium ensifolium', 100),
  ('cymbidium-sinense', 'Mặc lan', 'Kiếm tàu, Thanh trường, Đại hoàng', 'Cymbidium sinense', 'Cymbidium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:625174-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'mac lan kiem tau, thanh truong, dai hoang cymbidium sinense', 100),
  ('cymbidium-aloifolium', 'Đoản kiếm lô hội', 'Kiếm lô hội', 'Cymbidium aloifolium', 'Cymbidium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:624936-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'doan kiem lo hoi kiem lo hoi cymbidium aloifolium', 100),
  ('cymbidium-lowianum', 'Trần mộng', 'Hoàng lan, Hoàng phi hạc', 'Cymbidium lowianum', 'Cymbidium', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:625076-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'tran mong hoang lan, hoang phi hac cymbidium lowianum', 100),
  ('renanthera-coccinea', 'Huyết nhung', 'Khô mộc tía, Huyết nhung tía', 'Renanthera coccinea', 'Renanthera', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:655478-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'huyet nhung kho moc tia, huyet nhung tia renanthera coccinea', 100),
  ('renanthera-imschootiana', 'Phượng vĩ', 'Huyết nhung trơn', 'Renanthera imschootiana', 'Renanthera', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:655486-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'phuong vi huyet nhung tron renanthera imschootiana', 100),
  ('vanda-coerulea', 'Vanda xanh', 'Lan xanh', 'Vanda coerulea', 'Vanda', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:660987-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'vanda xanh lan xanh vanda coerulea', 100),
  ('paphiopedilum-delenatii', 'Hài hồng', 'Lan hài đỏ, Vệ hài đỏ', 'Paphiopedilum delenatii', 'Paphiopedilum', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:649747-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'hai hong lan hai do, ve hai do paphiopedilum delenatii', 100),
  ('paphiopedilum-hirsutissimum', 'Hài lông', 'Tiên hài', 'Paphiopedilum hirsutissimum', 'Paphiopedilum', 'SPECIES', 'https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:649776-1; tên Việt: Hội Hoa Lan VN (Phạm Hoàng Hộ, Trần Hợp)', 'hai long tien hai paphiopedilum hirsutissimum', 100)
ON CONFLICT ("code") DO UPDATE SET
  "vietnamese_name" = EXCLUDED."vietnamese_name",
  "other_names"     = EXCLUDED."other_names",
  "scientific_name" = EXCLUDED."scientific_name",
  "genus"           = EXCLUDED."genus",
  "kind"            = EXCLUDED."kind",
  "source"          = EXCLUDED."source",
  "search_text"     = EXCLUDED."search_text",
  "sort_order"      = EXCLUDED."sort_order",
  "updated_at"      = now();

COMMIT;
