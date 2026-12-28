import type { PackageCarePlan } from '../providers/care-plan';
import {
  COMPENSATION_PERCENT,
  COMPENSATION_RATE,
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

  it('mức bồi thường hợp đồng là 100% giá khai (không khai giá: tối đa 2 lần giá gói)', () => {
    expect(COMPENSATION_RATE).toBe(1);
    expect(COMPENSATION_PERCENT).toBe('100%');

    const policy = service.generateCompensationPolicy();
    expect(policy.rate).toBe(1);
    expect(policy.ratePercent).toBe('100%');

    expect(service.calculateCompensation('50000000')).toBe('50000000');
    expect(service.calculateCompensation(null)).toBeNull();

    for (const clauses of [
      service.generateClauses(),
      service.generateClauses({ withCarePlan: true }),
    ]) {
      for (const clause of [clauses[2], clauses[3]]) {
        expect(clause).toContain('100%');
        expect(clause).toContain('tối đa 2 lần giá gói');
        expect(clause).not.toContain('120%');
      }
    }

    const data = service.buildContractData({
      agreement: {
        agreementNo: 'HD-2',
        status: 'PENDING',
        termsSnapshot: {},
        createdAt: new Date('2026-12-07T03:00:00Z'),
      },
      order: {
        orderCode: 'LC-2',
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
          name: 'Cây khai giá',
          speciesName: null,
          declaredValue: '3000000',
          isValueDeclared: true,
        },
      ],
      servicePackageName: 'Gói thường',
      customerParty: party,
      providerParty: party,
      signatures: [],
    });

    expect(data.plants[0].compensationAmount).toBe('3000000');
    expect(data.compensationPolicy.ratePercent).toBe('100%');
    expect(data.contractHtml).toContain('100%');
    expect(data.contractHtml).toContain('3.000.000');
    expect(data.contractHtml).not.toContain('120%');
  });

  it('bản chụp có phí 6% → tổng cộng gồm phí; hợp đồng cũ giữ nguyên số đã ký', () => {
    const moi = build({ customerFee: '12000' });
    expect(moi.pricing.customerFee).toBe('12000');
    expect(moi.pricing.grandTotal).toBe('272000');
    expect(moi.contractHtml).toContain('Phí nền tảng (6%)');

    const cu = build({});
    expect(cu.pricing.customerFee).toBeNull();
    expect(cu.pricing.grandTotal).toBe('260000');
    expect(cu.contractHtml).not.toContain('Phí nền tảng (6%)');
  });

  it('điều 4, 6, 9 và careConditions khớp luật BR', () => {
    const clauses = service.generateClauses();

    // Điều 4: cây suy yếu chỉ hoàn tiền công, không bồi thường giá trị cây
    expect(clauses[3]).toContain('hoàn tiền công');
    expect(clauses[3]).not.toContain('bất kỳ tình trạng nào sau đây');
    expect(clauses[3]).toContain(
      '(a) Cây suy yếu hơn so với biên bản nhận cây do lỗi chăm sóc: Bên B hoàn tiền công chăm sóc của cây đó',
    );

    // Điều 6: từ chối nhận cây, vắng mặt, ảnh 500 m, 1 lần hủy đơn, khiếu nại 3 ngày
    expect(clauses[5]).toContain('500 m');
    expect(clauses[5]).toContain('vắng mặt');
    expect(clauses[5]).toContain('1 lần hủy đơn');
    expect(clauses[5]).toContain('trong 3 ngày');

    // Điều 9: hiệu lực từ khi hai bên ký điện tử
    expect(clauses[8]).toContain('ký điện tử');

    // careConditions còn đúng 2 dòng (chết / thất lạc), không còn "suy yếu"
    const policy = service.generateCompensationPolicy();
    expect(policy.careConditions).toHaveLength(2);
    for (const cond of policy.careConditions) {
      expect(cond.toLowerCase()).not.toContain('suy yếu');
    }
  });
});
