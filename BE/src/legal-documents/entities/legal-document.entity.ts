import {
  Check,
  Column,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';
import type { LegalDocumentType } from '../legal-documents.defaults';
import { LegalDocumentSection } from './legal-document-section.entity';

/**
 * Văn bản pháp lý nền tảng (Điều khoản dịch vụ & Chính sách bảo mật).
 * Admin quản lý tiêu đề/lời mở đầu và các mục điều khoản qua console.
 */
@Entity({ name: 'legal_documents' })
@Check(`"type" IN ('TERMS','PRIVACY')`)
export class LegalDocument extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 20 })
  type!: LegalDocumentType;

  @Column({ type: 'varchar', length: 200 })
  title!: string;

  @Column({ type: 'text', nullable: true })
  intro!: string | null;

  @OneToMany(() => LegalDocumentSection, (section) => section.document)
  sections!: LegalDocumentSection[];
}
