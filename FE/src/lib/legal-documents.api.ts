import { api } from './api';

export type LegalDocumentType = 'TERMS' | 'PRIVACY';
export type LegalHighlightVariant = 'NONE' | 'INFO' | 'WARNING';

export type LegalIconKey =
  | 'safety-certificate'
  | 'camera'
  | 'warning'
  | 'credit-card'
  | 'audit'
  | 'safety'
  | 'database'
  | 'share'
  | 'lock'
  | 'file-protect'
  | 'info';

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

export interface UpdateLegalDocumentPayload {
  title?: string;
  intro?: string | null;
}

export interface CreateLegalSectionPayload {
  title: string;
  content: string;
  iconKey?: LegalIconKey | null;
  highlightVariant?: LegalHighlightVariant;
  sortOrder?: number;
  isActive?: boolean;
}

export interface UpdateLegalSectionPayload {
  title?: string;
  content?: string;
  iconKey?: LegalIconKey | null;
  highlightVariant?: LegalHighlightVariant;
  sortOrder?: number;
  isActive?: boolean;
}

export const legalDocumentsApi = {
  listPublic: async (): Promise<LegalDocumentView[]> => {
    const res = await api.get<LegalDocumentView[]>('/api/v1/legal-documents');
    return res.data;
  },

  getPublic: async (type: LegalDocumentType): Promise<LegalDocumentView> => {
    const res = await api.get<LegalDocumentView>(`/api/v1/legal-documents/${type}`);
    return res.data;
  },
};

export const adminLegalDocumentsApi = {
  list: async (): Promise<LegalDocumentView[]> => {
    const res = await api.get<LegalDocumentView[]>('/api/v1/admin/legal-documents');
    return res.data;
  },

  get: async (type: LegalDocumentType): Promise<LegalDocumentView> => {
    const res = await api.get<LegalDocumentView>(`/api/v1/admin/legal-documents/${type}`);
    return res.data;
  },

  updateDocument: async (
    type: LegalDocumentType,
    payload: UpdateLegalDocumentPayload,
  ): Promise<LegalDocumentView> => {
    const res = await api.patch<LegalDocumentView>(
      `/api/v1/admin/legal-documents/${type}`,
      payload,
    );
    return res.data;
  },

  createSection: async (
    type: LegalDocumentType,
    payload: CreateLegalSectionPayload,
  ): Promise<LegalSectionView> => {
    const res = await api.post<LegalSectionView>(
      `/api/v1/admin/legal-documents/${type}/sections`,
      payload,
    );
    return res.data;
  },

  updateSection: async (
    sectionId: string,
    payload: UpdateLegalSectionPayload,
  ): Promise<LegalSectionView> => {
    const res = await api.patch<LegalSectionView>(
      `/api/v1/admin/legal-documents/sections/${sectionId}`,
      payload,
    );
    return res.data;
  },

  deleteSection: async (sectionId: string): Promise<{ deleted: boolean; id: string }> => {
    const res = await api.delete<{ deleted: boolean; id: string }>(
      `/api/v1/admin/legal-documents/sections/${sectionId}`,
    );
    return res.data;
  },

  reorderSections: async (
    type: LegalDocumentType,
    sectionIds: string[],
  ): Promise<LegalDocumentView> => {
    const res = await api.put<LegalDocumentView>(
      `/api/v1/admin/legal-documents/${type}/reorder`,
      { sectionIds },
    );
    return res.data;
  },

  resetDefaults: async (type: LegalDocumentType): Promise<LegalDocumentView> => {
    const res = await api.post<LegalDocumentView>(
      `/api/v1/admin/legal-documents/${type}/reset-defaults`,
    );
    return res.data;
  },
};

