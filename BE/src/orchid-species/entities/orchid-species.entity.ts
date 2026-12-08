import { Check, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';

export const ORCHID_SPECIES_KINDS = ['SPECIES', 'HYBRID_GROUP'] as const;
export type OrchidSpeciesKind = (typeof ORCHID_SPECIES_KINDS)[number];

/**
 * Danh mục loại lan cho ô chọn "Loại lan" lúc đặt đơn (mentor 07/12: chọn từ danh sách có sẵn,
 * không gõ tự do). Chỉ là danh mục tra cứu: đơn vẫn chụp lại TÊN vào plants.species_name,
 * không có khoá ngoại sang bảng này — sửa/ẩn một dòng không làm đổi đơn cũ.
 * Dữ liệu nạp bằng sql/2026-12-07-orchid-species.sql (tên khoa học đối chiếu Kew POWO).
 */
@Entity({ name: 'orchid_species' })
@Check('CHK_orchid_species_kind', `"kind" IN ('SPECIES','HYBRID_GROUP')`)
export class OrchidSpecies extends BaseEntity {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_orchid_species_id',
  })
  id!: string;

  // Mã cố định (slug) để chạy lại file SQL không sinh dòng trùng.
  @Index('UQ_orchid_species_code', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  code!: string;

  // Tên hiện ở dropdown, ví dụ "Phi điệp tím".
  @Column({ type: 'varchar', length: 150, name: 'vietnamese_name' })
  vietnameseName!: string;

  // Tên gọi khác theo vùng miền, ví dụ "Giả hạc".
  @Column({
    type: 'varchar',
    length: 255,
    name: 'other_names',
    nullable: true,
  })
  otherNames!: string | null;

  // Tên khoa học; nhóm lai thương mại ghi tên chi kèm "(lai)".
  @Column({ type: 'varchar', length: 150, name: 'scientific_name' })
  scientificName!: string;

  @Column({ type: 'varchar', length: 80 })
  genus!: string;

  // SPECIES = loài (lan rừng); HYBRID_GROUP = nhóm lan lai thương mại theo chi.
  @Column({ type: 'varchar', length: 20 })
  kind!: OrchidSpeciesKind;

  // Nguồn đối chiếu tên, ví dụ "Kew POWO" — để trả lời "lấy danh sách ở đâu".
  @Column({ type: 'varchar', length: 255 })
  source!: string;

  // Chữ thường, bỏ dấu, đ→d, gộp 3 tên (xem toSearchText) — cột để tìm.
  @Column({ type: 'text', name: 'search_text' })
  searchText!: string;

  // Nhỏ hơn đứng trước: loại hay gửi chăm lên đầu dropdown.
  @Column({ type: 'integer', name: 'sort_order', default: 100 })
  sortOrder!: number;

  @Column({ type: 'boolean', name: 'is_active', default: true })
  isActive!: boolean;
}
