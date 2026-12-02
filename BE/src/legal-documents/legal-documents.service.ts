import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  CreateLegalSectionDto,
  UpdateLegalDocumentDto,
  UpdateLegalSectionDto,
} from './dto/legal-documents.dto';
import { LegalDocumentSection } from './entities/legal-document-section.entity';
import { LegalDocument } from './entities/legal-document.entity';
import {
  DEFAULT_LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_TYPES,
  LegalDocumentType,
  LegalHighlightVariant,
  LegalIconKey,
} from './legal-documents.defaults';

export interface LegalSectionView {
  id: string;
  documentId: string;
  title: string;
  content: string;
  iconKey: LegalIconKey | null;
  highlightVariant: LegalHighlightVariant;
  sortOrder: number;
  isActive: boolean;
  updatedAt: string;
}

export interface LegalDocumentView {
  id: string;
  type: LegalDocumentType;
  title: string;
  intro: string | null;
  updatedAt: string;
  sections: LegalSectionView[];
}

@Injectable()
export class LegalDocumentsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(LegalDocument)
    private readonly docRepo: Repository<LegalDocument>,
    @InjectRepository(LegalDocumentSection)
    private readonly sectionRepo: Repository<LegalDocumentSection>,
  ) {}

  normalizeType(rawType: string): LegalDocumentType {
    const normalized = rawType.trim().toUpperCase();
    if (!LEGAL_DOCUMENT_TYPES.includes(normalized as LegalDocumentType)) {
      throw new BadRequestException('LEGAL_DOCUMENT_TYPE_INVALID');
    }
    return normalized as LegalDocumentType;
  }

  private async ensureDocumentInitialized(
    type: LegalDocumentType,
    externalManager?: EntityManager,
  ): Promise<LegalDocument> {
    if (!externalManager) {
      const existing = await this.docRepo.findOne({ where: { type } });
      if (existing) {
        return existing;
      }
      return this.dataSource.transaction((manager) =>
        this.ensureDocumentInitializedInTx(type, manager),
      );
    }
    return this.ensureDocumentInitializedInTx(type, externalManager);
  }

  private async ensureDocumentInitializedInTx(
    type: LegalDocumentType,
    manager: EntityManager,
  ): Promise<LegalDocument> {
    const seed = DEFAULT_LEGAL_DOCUMENTS[type];

    await manager
      .createQueryBuilder()
      .insert()
      .into(LegalDocument)
      .values({
        type,
        title: seed.title,
        intro: seed.intro,
      })
      .orIgnore()
      .execute();

    const doc = await manager.findOne(LegalDocument, {
      where: { type },
      lock: { mode: 'pessimistic_write' },
    });
    if (!doc) {
      throw new NotFoundException('LEGAL_DOCUMENT_NOT_FOUND');
    }

    // Đếm cả bản ghi đã soft-delete để admin xóa mục không bị tự sinh lại bản mặc định.
    const existingSectionCount = await manager.count(LegalDocumentSection, {
      where: { documentId: doc.id },
      withDeleted: true,
    });

    if (existingSectionCount === 0) {
      const initialSections = seed.sections.map((section) =>
        manager.create(LegalDocumentSection, {
          documentId: doc.id,
          title: section.title,
          content: section.content,
          iconKey: section.iconKey,
          highlightVariant: section.highlightVariant,
          sortOrder: section.sortOrder,
          isActive: section.isActive,
        }),
      );
      await manager.save(LegalDocumentSection, initialSections);
    }

    return doc;
  }

  private toSectionView(section: LegalDocumentSection): LegalSectionView {
    return {
      id: section.id,
      documentId: section.documentId,
      title: section.title,
      content: section.content,
      iconKey: section.iconKey,
      highlightVariant: section.highlightVariant,
      sortOrder: section.sortOrder,
      isActive: section.isActive,
      updatedAt: section.updatedAt.toISOString(),
    };
  }

  private toDocumentView(
    doc: LegalDocument,
    sections: LegalDocumentSection[],
  ): LegalDocumentView {
    const sorted = [...sections].sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) {
        return a.sortOrder - b.sortOrder;
      }
      return a.createdAt.getTime() - b.createdAt.getTime();
    });

    return {
      id: doc.id,
      type: doc.type,
      title: doc.title,
      intro: doc.intro,
      updatedAt: doc.updatedAt.toISOString(),
      sections: sorted.map((s) => this.toSectionView(s)),
    };
  }

  private async loadDocumentView(
    type: LegalDocumentType,
    onlyActive: boolean,
    manager?: EntityManager,
  ): Promise<LegalDocumentView> {
    const doc = await this.ensureDocumentInitialized(type, manager);
    const sectionRepo = manager
      ? manager.getRepository(LegalDocumentSection)
      : this.sectionRepo;

    const sections = await sectionRepo.find({
      where: onlyActive
        ? { documentId: doc.id, isActive: true }
        : { documentId: doc.id },
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });

    return this.toDocumentView(doc, sections);
  }

  async listPublicDocuments(): Promise<LegalDocumentView[]> {
    return Promise.all(
      LEGAL_DOCUMENT_TYPES.map((type) => this.loadDocumentView(type, true)),
    );
  }

  async getPublicDocument(rawType: string): Promise<LegalDocumentView> {
    const type = this.normalizeType(rawType);
    return this.loadDocumentView(type, true);
  }

  async listAdminDocuments(): Promise<LegalDocumentView[]> {
    return Promise.all(
      LEGAL_DOCUMENT_TYPES.map((type) => this.loadDocumentView(type, false)),
    );
  }

  async getAdminDocument(rawType: string): Promise<LegalDocumentView> {
    const type = this.normalizeType(rawType);
    return this.loadDocumentView(type, false);
  }

  async updateDocument(
    rawType: string,
    dto: UpdateLegalDocumentDto,
  ): Promise<LegalDocumentView> {
    const type = this.normalizeType(rawType);
    return this.dataSource.transaction(async (manager) => {
      const doc = await this.ensureDocumentInitialized(type, manager);

      if (dto.title !== undefined) {
        doc.title = dto.title;
      }
      if (dto.intro !== undefined) {
        doc.intro = dto.intro && dto.intro.length > 0 ? dto.intro : null;
      }
      doc.updatedAt = new Date();
      await manager.save(LegalDocument, doc);

      return this.loadDocumentView(type, false, manager);
    });
  }

  async createSection(
    rawType: string,
    dto: CreateLegalSectionDto,
  ): Promise<LegalSectionView> {
    const type = this.normalizeType(rawType);
    return this.dataSource.transaction(async (manager) => {
      const doc = await this.ensureDocumentInitialized(type, manager);
      const existing = await manager.find(LegalDocumentSection, {
        where: { documentId: doc.id },
        order: { sortOrder: 'ASC', createdAt: 'ASC' },
      });

      const maxOrder = existing.reduce(
        (max, item) => Math.max(max, item.sortOrder),
        0,
      );

      const section = manager.create(LegalDocumentSection, {
        documentId: doc.id,
        title: dto.title,
        content: dto.content,
        iconKey: dto.iconKey ?? null,
        highlightVariant: dto.highlightVariant ?? 'NONE',
        sortOrder: dto.sortOrder ?? maxOrder + 1,
        isActive: dto.isActive ?? true,
      });

      const saved = await manager.save(LegalDocumentSection, section);
      await manager.update(
        LegalDocument,
        { id: doc.id },
        { updatedAt: new Date() },
      );

      return this.toSectionView(saved);
    });
  }

  async updateSection(
    sectionId: string,
    dto: UpdateLegalSectionDto,
  ): Promise<LegalSectionView> {
    return this.dataSource.transaction(async (manager) => {
      const section = await manager.findOne(LegalDocumentSection, {
        where: { id: sectionId },
      });
      if (!section) {
        throw new NotFoundException('LEGAL_SECTION_NOT_FOUND');
      }

      if (dto.title !== undefined) section.title = dto.title;
      if (dto.content !== undefined) section.content = dto.content;
      if (dto.iconKey !== undefined) section.iconKey = dto.iconKey;
      if (dto.highlightVariant !== undefined) {
        section.highlightVariant = dto.highlightVariant;
      }
      if (dto.sortOrder !== undefined) section.sortOrder = dto.sortOrder;
      if (dto.isActive !== undefined) section.isActive = dto.isActive;

      const saved = await manager.save(LegalDocumentSection, section);
      await manager.update(
        LegalDocument,
        { id: section.documentId },
        { updatedAt: new Date() },
      );

      return this.toSectionView(saved);
    });
  }

  async deleteSection(
    sectionId: string,
  ): Promise<{ success: boolean; id: string }> {
    return this.dataSource.transaction(async (manager) => {
      const section = await manager.findOne(LegalDocumentSection, {
        where: { id: sectionId },
      });
      if (!section) {
        throw new NotFoundException('LEGAL_SECTION_NOT_FOUND');
      }

      await manager.softDelete(LegalDocumentSection, { id: sectionId });
      await manager.update(
        LegalDocument,
        { id: section.documentId },
        { updatedAt: new Date() },
      );

      return { success: true, id: sectionId };
    });
  }

  async reorderSections(
    rawType: string,
    sectionIds: string[],
  ): Promise<LegalDocumentView> {
    const type = this.normalizeType(rawType);
    const uniqueIds = new Set(sectionIds);
    if (uniqueIds.size !== sectionIds.length) {
      throw new BadRequestException('LEGAL_SECTION_REORDER_INVALID');
    }

    return this.dataSource.transaction(async (manager) => {
      const doc = await this.ensureDocumentInitialized(type, manager);
      const existing = await manager.find(LegalDocumentSection, {
        where: { documentId: doc.id },
      });

      if (existing.length !== sectionIds.length) {
        throw new BadRequestException('LEGAL_SECTION_REORDER_INVALID');
      }

      const byId = new Map(existing.map((item) => [item.id, item]));
      const updated = sectionIds.map((id, index) => {
        const target = byId.get(id);
        if (!target) {
          throw new BadRequestException('LEGAL_SECTION_REORDER_INVALID');
        }
        target.sortOrder = index + 1;
        return target;
      });

      await manager.save(LegalDocumentSection, updated);
      await manager.update(
        LegalDocument,
        { id: doc.id },
        { updatedAt: new Date() },
      );

      return this.loadDocumentView(type, false, manager);
    });
  }

  async resetDefaults(rawType: string): Promise<LegalDocumentView> {
    const type = this.normalizeType(rawType);
    const seed = DEFAULT_LEGAL_DOCUMENTS[type];

    return this.dataSource.transaction(async (manager) => {
      const doc = await this.ensureDocumentInitialized(type, manager);

      await manager.softDelete(LegalDocumentSection, { documentId: doc.id });

      doc.title = seed.title;
      doc.intro = seed.intro;
      doc.updatedAt = new Date();
      await manager.save(LegalDocument, doc);

      const freshSections = seed.sections.map((section) =>
        manager.create(LegalDocumentSection, {
          documentId: doc.id,
          title: section.title,
          content: section.content,
          iconKey: section.iconKey,
          highlightVariant: section.highlightVariant,
          sortOrder: section.sortOrder,
          isActive: section.isActive,
        }),
      );
      await manager.save(LegalDocumentSection, freshSections);

      return this.loadDocumentView(type, false, manager);
    });
  }
}
