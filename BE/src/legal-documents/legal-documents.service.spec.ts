import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DEFAULT_LEGAL_DOCUMENTS } from './legal-documents.defaults';
import { LegalDocumentSection } from './entities/legal-document-section.entity';
import { LegalDocument } from './entities/legal-document.entity';
import { LegalDocumentsService } from './legal-documents.service';

function makeInMemoryLegalMocks() {
  let idSeq = 1;
  const docs: LegalDocument[] = [];
  const sections: LegalDocumentSection[] = [];

  const nextId = () =>
    `00000000-0000-4000-8000-${String(idSeq++).padStart(12, '0')}`;

  const filterNonDeleted = <T extends { deletedAt: Date | null }>(rows: T[]) =>
    rows.filter((r) => r.deletedAt === null);

  const matchWhere = <T extends Record<string, unknown>>(
    row: T,
    where?: Record<string, unknown>,
  ) => {
    if (!where) return true;
    return Object.entries(where).every(([k, v]) => row[k] === v);
  };

  const docRepo = {
    findOne: jest.fn(({ where }: { where: Record<string, unknown> }) => {
      return Promise.resolve(
        filterNonDeleted(docs).find((d) =>
          matchWhere(d as unknown as Record<string, unknown>, where),
        ) ?? null,
      );
    }),
  };

  const sectionRepo = {
    find: jest.fn(({ where }: { where?: Record<string, unknown> } = {}) => {
      return Promise.resolve(
        filterNonDeleted(sections).filter((s) =>
          matchWhere(s as unknown as Record<string, unknown>, where),
        ),
      );
    }),
  };

  const buildManager = () => {
    const manager = {
      createQueryBuilder: jest.fn(() => {
        let insertVal: Record<string, unknown> | null = null;
        return {
          insert: () => ({
            into: () => ({
              values: (val: Record<string, unknown>) => {
                insertVal = val;
                return {
                  orIgnore: () => ({
                    execute: () => {
                      if (
                        insertVal &&
                        !docs.some((d) => d.type === insertVal?.type)
                      ) {
                        const now = new Date();
                        docs.push({
                          id: nextId(),
                          type: insertVal.type as LegalDocument['type'],
                          title: String(insertVal.title),
                          intro: (insertVal.intro as string | null) ?? null,
                          createdAt: now,
                          updatedAt: now,
                          deletedAt: null,
                          version: 1,
                          sections: [],
                        });
                      }
                      return Promise.resolve({ identifiers: [] });
                    },
                  }),
                };
              },
            }),
          }),
        };
      }),
      findOne: jest.fn(
        (entity: unknown, { where }: { where: Record<string, unknown> }) => {
          if (entity === LegalDocument) {
            return Promise.resolve(
              filterNonDeleted(docs).find((d) =>
                matchWhere(d as unknown as Record<string, unknown>, where),
              ) ?? null,
            );
          }
          if (entity === LegalDocumentSection) {
            return Promise.resolve(
              filterNonDeleted(sections).find((s) =>
                matchWhere(s as unknown as Record<string, unknown>, where),
              ) ?? null,
            );
          }
          return Promise.resolve(null);
        },
      ),
      find: jest.fn(
        (
          entity: unknown,
          { where }: { where?: Record<string, unknown> } = {},
        ) => {
          if (entity === LegalDocumentSection) {
            return Promise.resolve(
              filterNonDeleted(sections).filter((s) =>
                matchWhere(s as unknown as Record<string, unknown>, where),
              ),
            );
          }
          return Promise.resolve([]);
        },
      ),
      count: jest.fn(
        (
          entity: unknown,
          {
            where,
            withDeleted,
          }: { where?: Record<string, unknown>; withDeleted?: boolean } = {},
        ) => {
          if (entity === LegalDocumentSection) {
            const list = withDeleted ? sections : filterNonDeleted(sections);
            return Promise.resolve(
              list.filter((s) =>
                matchWhere(s as unknown as Record<string, unknown>, where),
              ).length,
            );
          }
          return Promise.resolve(0);
        },
      ),
      create: jest.fn((_: unknown, data: Record<string, unknown>) => ({
        ...data,
      })),
      save: jest.fn((entity: unknown, data: unknown) => {
        const now = new Date();
        if (entity === LegalDocument) {
          const item = data as LegalDocument;
          const idx = docs.findIndex((d) => d.id === item.id);
          if (idx >= 0) {
            docs[idx] = { ...docs[idx], ...item };
            return Promise.resolve(docs[idx]);
          }
          const created = {
            ...item,
            id: item.id || nextId(),
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            version: 1,
          };
          docs.push(created);
          return Promise.resolve(created);
        }
        if (entity === LegalDocumentSection) {
          const saveOne = (raw: Partial<LegalDocumentSection>) => {
            if (raw.id) {
              const idx = sections.findIndex((s) => s.id === raw.id);
              if (idx >= 0) {
                sections[idx] = { ...sections[idx], ...raw, updatedAt: now };
                return sections[idx];
              }
            }
            const created: LegalDocumentSection = {
              id: nextId(),
              documentId: raw.documentId!,
              title: raw.title!,
              content: raw.content!,
              iconKey: raw.iconKey ?? null,
              highlightVariant: raw.highlightVariant ?? 'NONE',
              sortOrder: raw.sortOrder ?? 0,
              isActive: raw.isActive ?? true,
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
              version: 1,
              document: undefined as unknown as LegalDocument,
            };
            sections.push(created);
            return created;
          };
          return Promise.resolve(
            Array.isArray(data)
              ? data.map(saveOne)
              : saveOne(data as Partial<LegalDocumentSection>),
          );
        }
        return Promise.resolve(data);
      }),
      update: jest.fn(
        (
          entity: unknown,
          criteria: { id?: string },
          partial: Record<string, unknown>,
        ) => {
          if (entity === LegalDocument && criteria.id) {
            const doc = docs.find((d) => d.id === criteria.id);
            if (doc) Object.assign(doc, partial);
          }
          return Promise.resolve({ affected: 1 });
        },
      ),
      softDelete: jest.fn(
        (entity: unknown, criteria: { id?: string; documentId?: string }) => {
          if (entity === LegalDocumentSection) {
            const now = new Date();
            for (const sec of sections) {
              if (
                sec.deletedAt === null &&
                ((criteria.id && sec.id === criteria.id) ||
                  (criteria.documentId &&
                    sec.documentId === criteria.documentId))
              ) {
                sec.deletedAt = now;
              }
            }
          }
          return Promise.resolve({ affected: 1 });
        },
      ),
      getRepository: jest.fn((entity: unknown) => {
        if (entity === LegalDocumentSection) {
          return {
            find: ({ where }: { where?: Record<string, unknown> } = {}) =>
              sectionRepo.find({ where }),
          };
        }
        return docRepo;
      }),
    };
    return manager;
  };

  const dataSource = {
    transaction: jest.fn(
      (cb: (m: ReturnType<typeof buildManager>) => Promise<unknown>) =>
        Promise.resolve(cb(buildManager())),
    ),
  };

  const service = new LegalDocumentsService(
    dataSource as never,
    docRepo as never,
    sectionRepo as never,
  );

  return { service, docs, sections };
}

describe('LegalDocumentsService', () => {
  it('từ chối loại văn bản không hợp lệ', async () => {
    const { service } = makeInMemoryLegalMocks();
    await expect(service.getPublicDocument('CONTRACT')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('tự động seed 12 mục TERMS và 11 mục PRIVACY khi DB trống', async () => {
    const { service } = makeInMemoryLegalMocks();

    const terms = await service.getPublicDocument('terms');
    expect(terms.type).toBe('TERMS');
    expect(terms.title).toBe(DEFAULT_LEGAL_DOCUMENTS.TERMS.title);
    expect(terms.sections).toHaveLength(12);
    expect(terms.sections[0].sortOrder).toBe(1);

    const privacy = await service.getPublicDocument('PRIVACY');
    expect(privacy.type).toBe('PRIVACY');
    expect(privacy.sections).toHaveLength(11);
  });

  it('ẩn mục có isActive = false khỏi API public nhưng vẫn giữ ở API admin', async () => {
    const { service } = makeInMemoryLegalMocks();
    const initial = await service.getAdminDocument('TERMS');
    const targetId = initial.sections[0].id;

    await service.updateSection(targetId, { isActive: false });

    const pub = await service.getPublicDocument('TERMS');
    const admin = await service.getAdminDocument('TERMS');
    expect(pub.sections).toHaveLength(11);
    expect(pub.sections.some((s) => s.id === targetId)).toBe(false);
    expect(admin.sections).toHaveLength(12);
  });

  it('tạo mới, cập nhật và xóa mềm mục điều khoản mà không tự seed lại mục đã xóa', async () => {
    const { service } = makeInMemoryLegalMocks();
    const seeded = await service.getAdminDocument('PRIVACY');

    for (const sec of seeded.sections) {
      await service.deleteSection(sec.id);
    }
    const emptyAfterDelete = await service.getPublicDocument('PRIVACY');
    expect(emptyAfterDelete.sections).toHaveLength(0);

    const created = await service.createSection('PRIVACY', {
      title: '1. Điều khoản mới',
      content: 'Nội dung mới được thêm từ Admin.',
      iconKey: 'lock',
      highlightVariant: 'INFO',
    });
    expect(created.sortOrder).toBe(1);
    expect(created.iconKey).toBe('lock');

    const updated = await service.updateSection(created.id, {
      title: '1. Điều khoản mới (đã sửa)',
      highlightVariant: 'WARNING',
    });
    expect(updated.title).toBe('1. Điều khoản mới (đã sửa)');
    expect(updated.highlightVariant).toBe('WARNING');
  });

  it('ném NotFoundException khi sửa hoặc xóa section không tồn tại', async () => {
    const { service } = makeInMemoryLegalMocks();
    const unknownId = '00000000-0000-4000-8000-999999999999';

    await expect(
      service.updateSection(unknownId, { title: 'ABC' }),
    ).rejects.toThrow(NotFoundException);
    await expect(service.deleteSection(unknownId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('sắp xếp lại thứ tự các mục và từ chối danh sách ID sai', async () => {
    const { service } = makeInMemoryLegalMocks();
    const doc = await service.getAdminDocument('PRIVACY');
    const ids = doc.sections.map((s) => s.id);
    const reversed = [...ids].reverse();

    const reordered = await service.reorderSections('PRIVACY', reversed);
    expect(reordered.sections[0].id).toBe(reversed[0]);
    expect(reordered.sections[0].sortOrder).toBe(1);
    expect(reordered.sections[reversed.length - 1].sortOrder).toBe(
      reversed.length,
    );

    await expect(
      service.reorderSections('PRIVACY', [ids[0], ids[0]]),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.reorderSections('PRIVACY', ids.slice(0, 3)),
    ).rejects.toThrow(BadRequestException);
  });

  it('khôi phục mặc định xóa bản cũ và nạp lại đủ tiêu đề + danh sách gốc', async () => {
    const { service } = makeInMemoryLegalMocks();
    await service.updateDocument('TERMS', {
      title: 'Tiêu đề tạm',
      intro: 'Mở đầu tạm',
    });
    const first = (await service.getAdminDocument('TERMS')).sections[0];
    await service.deleteSection(first.id);

    const restored = await service.resetDefaults('TERMS');
    expect(restored.title).toBe(DEFAULT_LEGAL_DOCUMENTS.TERMS.title);
    expect(restored.intro).toBe(DEFAULT_LEGAL_DOCUMENTS.TERMS.intro);
    expect(restored.sections).toHaveLength(12);
  });

  it('mặc định TERMS mục 4 có 500 m và mục 5 dùng 2 giờ (không còn 24h)', () => {
    const sec4 = DEFAULT_LEGAL_DOCUMENTS.TERMS.sections.find(
      (s) => s.sortOrder === 4,
    );
    const sec5 = DEFAULT_LEGAL_DOCUMENTS.TERMS.sections.find(
      (s) => s.sortOrder === 5,
    );
    expect(sec4).toBeDefined();
    expect(sec4!.content).toContain('500 m');

    expect(sec5).toBeDefined();
    expect(sec5!.content).toContain('2 giờ');
    expect(sec5!.content).not.toContain('24h');
  });

  it('mặc định TERMS mục 6 khớp luật cờ rủi ro (không còn miễn trừ hay nguy kịch)', () => {
    const sec6 = DEFAULT_LEGAL_DOCUMENTS.TERMS.sections.find(
      (s) => s.sortOrder === 6,
    );
    expect(sec6).toBeDefined();
    expect(sec6!.content).toContain('Xấu');
    expect(sec6!.content).toContain('không tính là lỗi của Nhà vườn');
    expect(sec6!.content).not.toContain('miễn trừ');
    expect(sec6!.content).not.toContain('nguy kịch');
  });
});
