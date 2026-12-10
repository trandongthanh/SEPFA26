import { apiClient } from '../config/api';

export type LegalDocumentType = 'TERMS' | 'PRIVACY';
export type LegalHighlightVariant = 'NONE' | 'INFO' | 'WARNING';

export interface LegalSectionView {
  id: string;
  documentId: string;
  title: string;
  content: string;
  iconKey: string | null;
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

export const legalDocumentService = {
  getPublicDocument: async (type: LegalDocumentType): Promise<LegalDocumentView> => {
    const res = await apiClient.get<LegalDocumentView>(`/legal-documents/${type}`);
    return res.data;
  },
};

