import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';
import type {
  LegalHighlightVariant,
  LegalIconKey,
} from '../legal-documents.defaults';
import { LegalDocument } from './legal-document.entity';

/**
 * Từng mục điều khoản trong một văn bản pháp lý (Điều khoản dịch vụ / Chính sách bảo mật).
 */
@Entity({ name: 'legal_document_sections' })
@Check(`"highlight_variant" IN ('NONE','INFO','WARNING')`)
@Index('IDX_legal_document_sections_doc_order', ['documentId', 'sortOrder'])
export class LegalDocumentSection extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'document_id' })
  documentId!: string;

  @ManyToOne(() => LegalDocument, (doc) => doc.sections, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'document_id' })
  document!: LegalDocument;

  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'text' })
  content!: string;

  @Column({ type: 'varchar', length: 40, name: 'icon_key', nullable: true })
  iconKey!: LegalIconKey | null;

  @Column({
    type: 'varchar',
    length: 20,
    name: 'highlight_variant',
    default: 'NONE',
  })
  highlightVariant!: LegalHighlightVariant;

  @Column({ type: 'int', name: 'sort_order', default: 0 })
  sortOrder!: number;

  @Column({ type: 'boolean', name: 'is_active', default: true })
  isActive!: boolean;
}
