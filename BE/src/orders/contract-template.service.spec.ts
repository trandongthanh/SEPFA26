import type { PackageCarePlan } from '../providers/care-plan';
import {
  ContractTemplateService,
  type ContractParty,
} from './contract-template.service';

// Chỉ test phần gói chi tiết (07/12): Điều 1 theo cờ + Phụ lục – Lộ trình chăm sóc trong HTML.
const PLAN: PackageCarePlan = {
  careSchedule: [
    {
      category: 'WATERING',
      everyDays: 2,
      startDay: 1,
      detail: 'Tưới gốc <sáng>',
    },
    {
      category: 'REPOTTING',
      everyDays: null,
      startDay: 3,
      detail: 'Thay vỏ thông',
    },
  ],
  inclusions: ['Tưới theo lộ trình'],
  exclusions: ['Thuốc đặc trị nấm'],
  acceptanceConditions: ['Cây không thối nhũn'],
  careEnvironment: {
    tempMinC: 22,
    tempMaxC: 32,
    humidityMinPct: 65,
    humidityMaxPct: 80,
    lightMinLux: 10000,
    lightMaxLux: 20000,
  },
  committedMetrics: ['leafCount', 'budCount'],
  suitableSpecies: [
    { code: 'phalaenopsis-hybrid', name: 'Hồ điệp' },
    { code: null, name: 'Lan rừng lạ' },
  ],
};

const party: ContractParty = {
  fullName: 'Nguyễn Văn A',
  dateOfBirth: '01/01/1990',
  placeOfOrigin: 'Đà Lạt',
  address: '1 Lê Lợi',
  phone: '0900000000',
};

const build = (termsSnapshot: Record<string, unknown>) =>
  new ContractTemplateService().buildContractData({
    agreement: {
      agreementNo: 'HD-1',
      status: 'PENDING',
      termsSnapshot,
      createdAt: new Date('2026-12-07T03:00:00Z'),
    },
    order: {
      orderCode: 'LC-1',
      basePriceSnapshot: '200000',
      pickupFeeSnapshot: '60000',
      plantCount: 1,
      provisionalTotal: '200000',
      durationDaysSnapshot: 30,
      reportFrequencySnapshot: 7,
      scheduledPickupAt: new Date('2026-12-08T03:00:00Z'),
      pickupAddress: '1 Lê Lợi',
    },
    plants: [
      {
        name: 'Cây 1',
        speciesName: null,
        declaredValue: null,
        isValueDeclared: false,
      },
    ],
    servicePackageName: 'Gói thường',
    customerParty: party,
    providerParty: party,
    signatures: [],
  });

describe('ContractTemplateService — gói chi tiết', () => {
  const service = new ContractTemplateService();

  it('mặc định giữ Điều 1 cũ (9 điều); withCarePlan → Điều 1 trỏ sang Phụ lục, ±1 ngày', () => {
    const oldClauses = service.generateClauses();
    const newClauses = service.generateClauses({ withCarePlan: true });
    expect(oldClauses).toHaveLength(9);
    expect(newClauses).toHaveLength(9);
    expect(oldClauses[0]).toContain('bao gồm tưới nước, bón phân');
    expect(newClauses[0]).toContain('Phụ lục – Lộ trình chăm sóc');
    expect(newClauses[0]).toContain('±1 ngày');
    expect(newClauses.slice(1)).toEqual(oldClauses.slice(1));
  });

  it('termsSnapshot có carePlan → HTML có Phụ lục (việc, gồm/không gồm, môi trường, chỉ số, loại lan), chữ đã escape', () => {
    const data = build({ carePlan: PLAN });
    expect(data.carePlan).toEqual(PLAN);
    const html = data.contractHtml;
    expect(html).toContain('PHỤ LỤC – LỘ TRÌNH CHĂM SÓC');
    expect(html).toContain('Mỗi 2 ngày, từ ngày 1');
    expect(html).toContain('1 lần – ngày 3');
    expect(html).toContain('Tưới gốc &lt;sáng&gt;');
    expect(html).not.toContain('<sáng>');
    expect(html).toContain('Thuốc đặc trị nấm');
    expect(html).toContain('22 – 32 °C');
    expect(html).toContain('Số nụ');
    expect(html).toContain('Lan rừng lạ');
  });

  it('hợp đồng cũ (termsSnapshot không có carePlan) → không có Phụ lục', () => {
    const data = build({});
    expect(data.carePlan).toBeNull();
    expect(data.contractHtml).not.toContain('PHỤ LỤC');
  });
});
