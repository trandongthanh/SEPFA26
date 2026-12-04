import { apiClient } from '../config/api';

export interface BankItem {
  bin: string;
  code: string;
  shortName: string;
  name: string;
  logo: string;
}

let cachedBanks: BankItem[] | null = null;
let inflight: Promise<BankItem[]> | null = null;

export const bankService = {
  /**
   * GET /banks — Danh sách 76 ngân hàng chuẩn VietQR (công khai, cache trong RAM).
   */
  getBanks: async (): Promise<BankItem[]> => {
    if (cachedBanks) return cachedBanks;
    if (inflight) return inflight;

    inflight = apiClient
      .get<BankItem[]>('/banks')
      .then((res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        cachedBanks = list;
        return list;
      })
      .finally(() => {
        inflight = null;
      });

    return inflight;
  },
};

