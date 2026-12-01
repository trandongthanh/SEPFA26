import { api } from './api';

export interface BankItem {
  bin: string;
  code: string;
  shortName: string;
  name: string;
  logo: string;
}

let cachedBanks: BankItem[] | null = null;
let inflightRequest: Promise<BankItem[]> | null = null;

export const banksApi = {
  /**
   * GET /api/v1/banks — Danh sách 76 ngân hàng chuẩn VietQR (công khai, cache trong RAM).
   */
  list: async (): Promise<BankItem[]> => {
    if (cachedBanks) return cachedBanks;
    if (inflightRequest) return inflightRequest;

    inflightRequest = api
      .get<BankItem[]>('/api/v1/banks')
      .then((res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        cachedBanks = list;
        return list;
      })
      .finally(() => {
        inflightRequest = null;
      });

    return inflightRequest;
  },
};

