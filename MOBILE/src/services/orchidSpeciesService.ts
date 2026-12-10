import { apiClient } from '../config/api';

// Khớp OrchidSpeciesItem của BE (GET /orchid-species, không cần đăng nhập).
export interface OrchidSpecies {
  id: string;
  code: string;
  vietnameseName: string;
  otherNames: string | null;
  scientificName: string;
  genus: string;
  kind: 'SPECIES' | 'HYBRID_GROUP';
}

export const orchidSpeciesService = {
  /** q tìm không phân biệt dấu (BE tự bỏ dấu); không có q → các loại phổ biến nhất. limit 1–100. */
  async list(q?: string, limit = 20): Promise<OrchidSpecies[]> {
    const keyword = q?.trim();
    const response = await apiClient.get<OrchidSpecies[]>('/orchid-species', {
      params: { q: keyword ? keyword.slice(0, 100) : undefined, limit },
    });
    return response.data;
  },
};
