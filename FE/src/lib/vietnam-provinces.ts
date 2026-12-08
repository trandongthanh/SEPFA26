/**
 * Danh sách 34 tỉnh, thành phố trực thuộc Trung ương của Việt Nam
 * sau sáp nhập đơn vị hành chính năm 2025 (Nghị quyết 202/2025/QH15).
 * Kèm tên các tỉnh cũ (mergedFrom) để hỗ trợ tìm kiếm không dấu thuận tiện.
 */

export interface VietnamProvince {
  code: string;
  /** Tên hiển thị ngắn gọn, dùng làm giá trị lưu vào hồ sơ */
  name: string;
  /** Tên đầy đủ chính thức */
  fullName: string;
  /** Các tỉnh/thành cũ được sáp nhập vào (nếu có) — phục vụ tìm kiếm */
  mergedFrom?: string[];
}

export const VIETNAM_PROVINCES_2025: VietnamProvince[] = [
  // 6 Thành phố trực thuộc Trung ương
  {
    code: 'HN',
    name: 'TP. Hà Nội',
    fullName: 'Thành phố Hà Nội',
  },
  {
    code: 'HCM',
    name: 'TP. Hồ Chí Minh',
    fullName: 'Thành phố Hồ Chí Minh',
    mergedFrom: ['Bình Dương', 'Bà Rịa - Vũng Tàu', 'TPHCM', 'Sài Gòn'],
  },
  {
    code: 'HP',
    name: 'TP. Hải Phòng',
    fullName: 'Thành phố Hải Phòng',
    mergedFrom: ['Hải Dương'],
  },
  {
    code: 'DN',
    name: 'TP. Đà Nẵng',
    fullName: 'Thành phố Đà Nẵng',
    mergedFrom: ['Quảng Nam'],
  },
  {
    code: 'CT',
    name: 'TP. Cần Thơ',
    fullName: 'Thành phố Cần Thơ',
    mergedFrom: ['Sóc Trăng', 'Hậu Giang'],
  },
  {
    code: 'HUE',
    name: 'TP. Huế',
    fullName: 'Thành phố Huế',
    mergedFrom: ['Thừa Thiên Huế'],
  },

  // 28 Tỉnh (sắp xếp theo bảng chữ cái tiếng Việt)
  {
    code: 'AG',
    name: 'An Giang',
    fullName: 'Tỉnh An Giang',
    mergedFrom: ['Kiên Giang'],
  },
  {
    code: 'BN',
    name: 'Bắc Ninh',
    fullName: 'Tỉnh Bắc Ninh',
    mergedFrom: ['Bắc Giang'],
  },
  {
    code: 'CM',
    name: 'Cà Mau',
    fullName: 'Tỉnh Cà Mau',
    mergedFrom: ['Bạc Liêu'],
  },
  {
    code: 'CB',
    name: 'Cao Bằng',
    fullName: 'Tỉnh Cao Bằng',
  },
  {
    code: 'DL',
    name: 'Đắk Lắk',
    fullName: 'Tỉnh Đắk Lắk',
    mergedFrom: ['Phú Yên'],
  },
  {
    code: 'DB',
    name: 'Điện Biên',
    fullName: 'Tỉnh Điện Biên',
  },
  {
    code: 'DNA',
    name: 'Đồng Nai',
    fullName: 'Tỉnh Đồng Nai',
    mergedFrom: ['Bình Phước'],
  },
  {
    code: 'DT',
    name: 'Đồng Tháp',
    fullName: 'Tỉnh Đồng Tháp',
    mergedFrom: ['Tiền Giang'],
  },
  {
    code: 'GL',
    name: 'Gia Lai',
    fullName: 'Tỉnh Gia Lai',
    mergedFrom: ['Bình Định'],
  },
  {
    code: 'HT',
    name: 'Hà Tĩnh',
    fullName: 'Tỉnh Hà Tĩnh',
  },
  {
    code: 'HY',
    name: 'Hưng Yên',
    fullName: 'Tỉnh Hưng Yên',
    mergedFrom: ['Thái Bình'],
  },
  {
    code: 'KH',
    name: 'Khánh Hòa',
    fullName: 'Tỉnh Khánh Hòa',
    mergedFrom: ['Ninh Thuận'],
  },
  {
    code: 'LC',
    name: 'Lai Châu',
    fullName: 'Tỉnh Lai Châu',
  },
  {
    code: 'LD',
    name: 'Lâm Đồng',
    fullName: 'Tỉnh Lâm Đồng',
    mergedFrom: ['Đắk Nông', 'Bình Thuận'],
  },
  {
    code: 'LS',
    name: 'Lạng Sơn',
    fullName: 'Tỉnh Lạng Sơn',
  },
  {
    code: 'LCA',
    name: 'Lào Cai',
    fullName: 'Tỉnh Lào Cai',
    mergedFrom: ['Yên Bái'],
  },
  {
    code: 'NA',
    name: 'Nghệ An',
    fullName: 'Tỉnh Nghệ An',
  },
  {
    code: 'NB',
    name: 'Ninh Bình',
    fullName: 'Tỉnh Ninh Bình',
    mergedFrom: ['Hà Nam', 'Nam Định'],
  },
  {
    code: 'PT',
    name: 'Phú Thọ',
    fullName: 'Tỉnh Phú Thọ',
    mergedFrom: ['Vĩnh Phúc', 'Hòa Bình'],
  },
  {
    code: 'QNG',
    name: 'Quảng Ngãi',
    fullName: 'Tỉnh Quảng Ngãi',
    mergedFrom: ['Kon Tum'],
  },
  {
    code: 'QNI',
    name: 'Quảng Ninh',
    fullName: 'Tỉnh Quảng Ninh',
  },
  {
    code: 'QT',
    name: 'Quảng Trị',
    fullName: 'Tỉnh Quảng Trị',
    mergedFrom: ['Quảng Bình'],
  },
  {
    code: 'SL',
    name: 'Sơn La',
    fullName: 'Tỉnh Sơn La',
  },
  {
    code: 'TN',
    name: 'Tây Ninh',
    fullName: 'Tỉnh Tây Ninh',
    mergedFrom: ['Long An'],
  },
  {
    code: 'TNG',
    name: 'Thái Nguyên',
    fullName: 'Tỉnh Thái Nguyên',
    mergedFrom: ['Bắc Kạn'],
  },
  {
    code: 'TH',
    name: 'Thanh Hóa',
    fullName: 'Tỉnh Thanh Hóa',
  },
  {
    code: 'TQ',
    name: 'Tuyên Quang',
    fullName: 'Tỉnh Tuyên Quang',
    mergedFrom: ['Hà Giang'],
  },
  {
    code: 'VL',
    name: 'Vĩnh Long',
    fullName: 'Tỉnh Vĩnh Long',
    mergedFrom: ['Bến Tre', 'Trà Vinh'],
  },
];

export function normalizeVietnamese(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function buildProvinceSearchText(p: VietnamProvince): string {
  return normalizeVietnamese(
    [p.name, p.fullName, p.code, ...(p.mergedFrom || [])].join(' '),
  );
}

/** Chuyển chuỗi "TP. Hồ Chí Minh, Đồng Nai" từ BE thành mảng cho Select multiple */
export function parseServiceAreas(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Gộp mảng tỉnh thành chuỗi gửi lên BE */
export function formatServiceAreas(values?: string[] | string | null): string | undefined {
  if (!values) return undefined;
  if (typeof values === 'string') {
    const trimmed = values.trim();
    return trimmed || undefined;
  }
  const cleaned = values.map((v) => v.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned.join(', ') : undefined;
}

