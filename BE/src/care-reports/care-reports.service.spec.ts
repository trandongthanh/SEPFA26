import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { CareReportsService } from './care-reports.service';
import type { CareReport } from './entities/care-report.entity';
import type { CreateCareReportDto } from './dto/create-care-report.dto';
import type { ServiceOrder } from '../orders/entities/service-order.entity';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity';
import type { CustomerProfile } from '../customers/entities/customer-profile.entity';
import type { ReportPhotoVerifierService } from './report-photo-verifier.service';
import {
  checkCareActivity,
  checkPlantPhotos,
  checkReportPlants,
} from './care-report.rules';

const DAY = 24 * 60 * 60 * 1000;
const CARE_START = new Date('2026-12-01T01:00:00Z');

describe('care-report.rules', () => {
  it('tưới/bón: cờ và dữ liệu đi kèm phải khớp', () => {
    expect(
      checkCareActivity({
        watered: true,
        waterAmountMl: 500,
        fertilized: false,
      }),
    ).toBeNull();
    expect(checkCareActivity({ watered: true, fertilized: false })).toBe(
      'CARE_ACTIVITY_INVALID',
    );
    expect(
      checkCareActivity({
        watered: false,
        waterAmountMl: 100,
        fertilized: false,
      }),
    ).toBe('CARE_ACTIVITY_INVALID');
    expect(checkCareActivity({ watered: false, fertilized: true })).toBe(
      'CARE_ACTIVITY_INVALID',
    );
    expect(
      checkCareActivity({
        watered: false,
        fertilized: true,
        fertilizerType: 'NPK',
      }),
    ).toBeNull();
  });

  it('cây gửi lên phải khớp đúng cây đang chăm', () => {
    expect(checkReportPlants(['a', 'b'], ['b', 'a'])).toBeNull();
    expect(checkReportPlants(['a'], ['a', 'b'])).toBe('REPORT_PLANTS_MISMATCH');
    expect(checkReportPlants(['a', 'b', 'c'], ['a', 'b'])).toBe(
      'REPORT_PLANTS_MISMATCH',
    );
    expect(checkReportPlants(['a', 'a'], ['a', 'b'])).toBe(
      'REPORT_PLANTS_MISMATCH',
    );
    // cây bị REJECT không nằm trong danh sách đang chăm → gửi lên là thừa
    expect(checkReportPlants(['a', 'rejected'], ['a'])).toBe(
      'REPORT_PLANTS_MISMATCH',
    );
  });

  const healthy = {
    leafCondition: 'GOOD' as const,
    stemCondition: 'GOOD' as const,
    rootCondition: 'NORMAL' as const,
    hasPestDisease: false,
  };

  it('ảnh: bắt buộc toàn cảnh', () => {
    expect(
      checkPlantPhotos({ ...healthy, photos: [{ evidenceType: 'OVERVIEW' }] }),
    ).toBeNull();
    expect(
      checkPlantPhotos({ ...healthy, photos: [{ evidenceType: 'LEAF' }] }),
    ).toBe('PLANT_PHOTO_REQUIRED');
  });

  it('ảnh: bộ phận Xấu phải có ảnh bộ phận đó', () => {
    const photos = [{ evidenceType: 'OVERVIEW' as const }];
    expect(
      checkPlantPhotos({ ...healthy, leafCondition: 'POOR', photos }),
    ).toBe('PLANT_PHOTO_REQUIRED');
    expect(
      checkPlantPhotos({ ...healthy, stemCondition: 'POOR', photos }),
    ).toBe('PLANT_PHOTO_REQUIRED');
    expect(
      checkPlantPhotos({ ...healthy, rootCondition: 'POOR', photos }),
    ).toBe('PLANT_PHOTO_REQUIRED');
    expect(
      checkPlantPhotos({
        ...healthy,
        rootCondition: 'POOR',
        photos: [...photos, { evidenceType: 'ROOT' }],
      }),
    ).toBeNull();
  });

  it('ảnh: có sâu bệnh phải có ít nhất 1 ảnh cận', () => {
    expect(
      checkPlantPhotos({
        ...healthy,
        hasPestDisease: true,
        photos: [{ evidenceType: 'OVERVIEW' }],
      }),
    ).toBe('PLANT_PHOTO_REQUIRED');
    expect(
      checkPlantPhotos({
        ...healthy,
        hasPestDisease: true,
        photos: [{ evidenceType: 'OVERVIEW' }, { evidenceType: 'STEM' }],
      }),
    ).toBeNull();
  });
});

describe('CareReportsService.createCareReport', () => {
  const providerRepo = { findOne: jest.fn() };
  const managerOrderRepo = { findOne: jest.fn() };
  // Pha 1 (ngoài transaction) đọc đơn bằng orderRepo không khoá — trả cùng đơn với repo trong transaction.
  const orderRepo = {
    find: jest.fn(),
    findOne: jest.fn((...args: unknown[]): unknown =>
      managerOrderRepo.findOne(...args),
    ),
  };
  const customerRepo = { findOne: jest.fn() };
  const careReportRepo = { findOne: jest.fn(), find: jest.fn() };
  const managerReportRepo = {
    count: jest.fn(),
    exists: jest.fn(),
    create: jest.fn((v: object) => v),
    save: jest.fn((v: object) => ({ id: 'report-1', ...v })),
  };
  const managerPlantRepo = { find: jest.fn() };
  const managerReportPlantRepo = { create: jest.fn((v: object) => v) };
  const manager = {
    getRepository: jest.fn((entity: { name: string }) => {
      switch (entity.name) {
        case 'ServiceOrder':
          return managerOrderRepo;
        case 'CareReport':
          return managerReportRepo;
        case 'Plant':
          return managerPlantRepo;
        case 'CareReportPlant':
          return managerReportPlantRepo;
        default:
          throw new Error(`repo ngoài dự kiến: ${entity.name}`);
      }
    }),
  };
  const dataSource = {
    transaction: jest.fn((cb: (m: typeof manager) => unknown) => cb(manager)),
  };

  let service: CareReportsService;

  const dto = (
    overrides: Partial<CreateCareReportDto> = {},
  ): CreateCareReportDto => ({
    serviceOrderId: 'order-1',
    airTemperature: 27.5,
    airHumidity: 72,
    lightIntensity: 18000,
    watered: true,
    waterAmountMl: 500,
    fertilized: false,
    plants: ['plant-1', 'plant-2'].map((plantId) => ({
      plantId,
      substrateMoisture: 'MEDIUM' as const,
      leafCondition: 'GOOD' as const,
      rootCondition: 'NORMAL' as const,
      stemCondition: 'GOOD' as const,
      hasPestDisease: false,
      overallHealth: 'GOOD' as const,
      photos: [
        {
          evidenceType: 'OVERVIEW' as const,
          photoUrl: 'https://example.com/a.jpg',
        },
      ],
    })),
    ...overrides,
  });

  const inCareOrder = {
    id: 'order-1',
    providerId: 'provider-1',
    status: 'IN_CARE',
    careStartedAt: CARE_START,
    careDueAt: new Date(CARE_START.getTime() + 30 * DAY),
    reportFrequencySnapshot: 7,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(CARE_START.getTime() + 2 * DAY) });
    providerRepo.findOne.mockResolvedValue({
      id: 'provider-1',
      verificationStatus: 'APPROVED',
    });
    managerOrderRepo.findOne.mockResolvedValue(inCareOrder);
    managerReportRepo.count.mockResolvedValue(0);
    managerPlantRepo.find.mockResolvedValue([
      { id: 'plant-1' },
      { id: 'plant-2' },
    ]);
    // Repo giả chỉ có các hàm service gọi tới (mẫu care-reports cũ dùng `as any` tương tự).
    service = new CareReportsService(
      careReportRepo as unknown as Repository<CareReport>,
      orderRepo as unknown as Repository<ServiceOrder>,
      providerRepo as unknown as Repository<ProviderProfile>,
      customerRepo as unknown as Repository<CustomerProfile>,
      dataSource as unknown as DataSource,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('kỳ 1 hợp lệ → lưu periodIndex 1, kỳ dài 7 ngày, không trễ; khóa dòng đơn', async () => {
    const result = await service.createCareReport('acc-1', 'PROVIDER', dto());
    expect(result).toMatchObject({
      id: 'report-1',
      periodIndex: 1,
      isLate: false,
    });
    expect(result.periodStart).toEqual(CARE_START);
    expect(result.periodEnd).toEqual(new Date(CARE_START.getTime() + 7 * DAY));
    expect(managerOrderRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
  });

  it('nộp sau hạn kỳ → isLate = true', async () => {
    jest.setSystemTime(new Date(CARE_START.getTime() + 9 * DAY));
    const result = await service.createCareReport('acc-1', 'PROVIDER', dto());
    expect(result.isLate).toBe(true);
  });

  it('kỳ kế tiếp chưa bắt đầu → 409 REPORT_PERIOD_NOT_STARTED', async () => {
    managerReportRepo.count.mockResolvedValue(1);
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto()),
    ).rejects.toThrow(new ConflictException('REPORT_PERIOD_NOT_STARTED'));
  });

  it('đã nộp đủ 5 kỳ → 409 ALL_PERIODS_SUBMITTED', async () => {
    jest.setSystemTime(new Date(CARE_START.getTime() + 40 * DAY));
    managerReportRepo.count.mockResolvedValue(5);
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto()),
    ).rejects.toThrow(new ConflictException('ALL_PERIODS_SUBMITTED'));
  });

  it('khách lấy sớm ngày 9,25: kỳ 1 vẫn nộp được, kỳ 2 (đang dở lúc bấm) → 409 ALL_PERIODS_SUBMITTED', async () => {
    jest.setSystemTime(new Date(CARE_START.getTime() + 10 * DAY));
    managerOrderRepo.findOne.mockResolvedValue({
      ...inCareOrder,
      serviceEndAt: new Date(CARE_START.getTime() + 9.25 * DAY),
    });
    const first = await service.createCareReport('acc-1', 'PROVIDER', dto());
    expect(first.periodIndex).toBe(1);

    managerReportRepo.count.mockResolvedValue(1);
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto()),
    ).rejects.toThrow(new ConflictException('ALL_PERIODS_SUBMITTED'));
  });

  it('kỳ cuối ngắn (kỳ 5) vẫn nộp được, kết thúc đúng hạn chăm', async () => {
    jest.setSystemTime(new Date(CARE_START.getTime() + 40 * DAY));
    managerReportRepo.count.mockResolvedValue(4);
    const result = await service.createCareReport('acc-1', 'PROVIDER', dto());
    expect(result.periodIndex).toBe(5);
    expect(result.periodEnd).toEqual(inCareOrder.careDueAt);
  });

  it('sai vai trò hoặc vườn chưa duyệt → 403', async () => {
    await expect(
      service.createCareReport('acc-1', 'CUSTOMER', dto()),
    ).rejects.toThrow(ForbiddenException);
    providerRepo.findOne.mockResolvedValue({
      id: 'provider-1',
      verificationStatus: 'PENDING',
    });
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto()),
    ).rejects.toThrow(ForbiddenException);
  });

  it('đơn không thuộc vườn → 404; đơn không IN_CARE → 400', async () => {
    managerOrderRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto()),
    ).rejects.toThrow(new NotFoundException('SERVICE_ORDER_NOT_FOUND'));
    managerOrderRepo.findOne.mockResolvedValueOnce({
      ...inCareOrder,
      status: 'RETURN_IN_PROGRESS',
    });
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto()),
    ).rejects.toThrow(new BadRequestException('ORDER_NOT_IN_CARE'));
  });

  it('hoạt động / ảnh / cây sai → 400 trước khi lưu', async () => {
    await expect(
      service.createCareReport(
        'acc-1',
        'PROVIDER',
        dto({ waterAmountMl: undefined }),
      ),
    ).rejects.toThrow(new BadRequestException('CARE_ACTIVITY_INVALID'));

    const plants = dto().plants;
    plants[0].leafCondition = 'POOR';
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto({ plants })),
    ).rejects.toThrow(new BadRequestException('PLANT_PHOTO_REQUIRED'));

    managerPlantRepo.find.mockResolvedValue([{ id: 'plant-1' }]);
    await expect(
      service.createCareReport('acc-1', 'PROVIDER', dto()),
    ).rejects.toThrow(new BadRequestException('REPORT_PLANTS_MISMATCH'));
    expect(managerReportRepo.save).not.toHaveBeenCalled();
  });

  // Mốc 3 — đơn có bản chụp gói: cửa sổ nộp ±1 ngày giờ VN. CARE_START = 08:00 01/12 VN → ngày 1 = 01/12.
  describe('đơn có bản chụp gói (cửa sổ ±1 ngày)', () => {
    const snapshotOrder = {
      ...inCareOrder,
      durationDaysSnapshot: 30,
      serviceEndAt: null,
      packageSnapshot: { committedMetrics: ['leafCount'] },
    };
    const withLeaf = () =>
      dto({
        plants: dto().plants.map((plant) => ({ ...plant, leafCount: 0 })),
      });

    beforeEach(() => {
      managerOrderRepo.findOne.mockResolvedValue(snapshotOrder);
      managerReportRepo.exists.mockResolvedValue(false);
    });

    it('ngày 3 (ngoài cửa sổ kỳ 1 là 06–08/12) → 409 REPORT_WINDOW_NOT_OPEN', async () => {
      await expect(
        service.createCareReport('acc-1', 'PROVIDER', withLeaf()),
      ).rejects.toThrow(new ConflictException('REPORT_WINDOW_NOT_OPEN'));
    });

    it('ngày 6 → kỳ 1, kỳ = 00:00 06/12 → 00:00 09/12 VN, không trễ; số lá 0 hợp lệ', async () => {
      jest.setSystemTime(new Date('2026-12-06T09:00:00+07:00'));
      const result = await service.createCareReport(
        'acc-1',
        'PROVIDER',
        withLeaf(),
      );
      expect(result).toMatchObject({ periodIndex: 1, isLate: false });
      expect(result.periodStart).toEqual(new Date('2026-12-06T00:00:00+07:00'));
      expect(result.periodEnd).toEqual(new Date('2026-12-09T00:00:00+07:00'));
    });

    it('kỳ của cửa sổ đã nộp → 409 PERIOD_ALREADY_SUBMITTED', async () => {
      jest.setSystemTime(new Date('2026-12-07T09:00:00+07:00'));
      managerReportRepo.exists.mockResolvedValue(true);
      await expect(
        service.createCareReport('acc-1', 'PROVIDER', withLeaf()),
      ).rejects.toThrow(new ConflictException('PERIOD_ALREADY_SUBMITTED'));
    });

    it('thiếu chỉ số cam kết (leafCount) → 400 REPORT_METRIC_REQUIRED', async () => {
      jest.setSystemTime(new Date('2026-12-07T09:00:00+07:00'));
      await expect(
        service.createCareReport('acc-1', 'PROVIDER', dto()),
      ).rejects.toThrow(new BadRequestException('REPORT_METRIC_REQUIRED'));
    });
  });

  // Giám sát cây (13/12): đơn có bản chụp kèm monitoringCommitments → kiểm cam kết + ảnh 2 pha.
  describe('đơn trong luật giám sát (monitoringCommitments)', () => {
    const CLOUD = 'lancare';
    const img = (id: string, version = 'v1765000000') =>
      `https://res.cloudinary.com/${CLOUD}/image/upload/${version}/lancare-hub/provider-documents/${id}.jpg`;
    const monitoredOrder = {
      ...inCareOrder,
      durationDaysSnapshot: 30,
      serviceEndAt: null,
      packageSnapshot: {
        committedMetrics: [],
        monitoringCommitments: ['ROOT_PHOTO', 'WATER_QUALITY'],
      },
    };
    const plantRepo = { find: jest.fn() };
    const verifier = {
      isEnabled: jest.fn(() => true),
      cloudName: jest.fn(() => CLOUD),
      uploadedAt: jest.fn(),
    };
    const config = { get: jest.fn(() => undefined) };
    const query = jest.fn();
    let monitored: CareReportsService;

    // Báo cáo đủ cam kết: mỗi cây ảnh toàn cảnh + ảnh rễ riêng, có pH và EC.
    const fullDto = (
      overrides: Partial<CreateCareReportDto> = {},
    ): CreateCareReportDto =>
      dto({
        waterPh: 6.2,
        waterEc: 0,
        plants: dto().plants.map((plant) => ({
          ...plant,
          photos: [
            {
              evidenceType: 'OVERVIEW' as const,
              photoUrl: img(`${plant.plantId}-o`),
            },
            {
              evidenceType: 'ROOT' as const,
              photoUrl: img(`${plant.plantId}-r`),
            },
          ],
        })),
        ...overrides,
      });
    const allUploaded = (at: string) => (ids: string[]) =>
      Promise.resolve(new Map(ids.map((id) => [id, new Date(at)])));

    beforeEach(() => {
      jest.setSystemTime(new Date('2026-12-07T09:00:00+07:00'));
      managerOrderRepo.findOne.mockResolvedValue(monitoredOrder);
      managerReportRepo.exists.mockResolvedValue(false);
      Object.assign(careReportRepo, {
        exists: jest.fn().mockResolvedValue(false),
      });
      plantRepo.find.mockResolvedValue([
        { id: 'plant-1', name: 'Lan A' },
        { id: 'plant-2', name: 'Lan B' },
      ]);
      Object.assign(dataSource, { getRepository: jest.fn(() => plantRepo) });
      Object.assign(manager, { query });
      query.mockResolvedValue([]);
      verifier.isEnabled.mockReturnValue(true);
      verifier.uploadedAt.mockImplementation(
        allUploaded('2026-12-07T01:00:00Z'),
      );
      monitored = new CareReportsService(
        careReportRepo as unknown as Repository<CareReport>,
        orderRepo as unknown as Repository<ServiceOrder>,
        providerRepo as unknown as Repository<ProviderProfile>,
        customerRepo as unknown as Repository<CustomerProfile>,
        dataSource as unknown as DataSource,
        undefined,
        verifier as unknown as ReportPhotoVerifierService,
        config as unknown as ConfigService,
      );
    });

    const rejection = async (body: CreateCareReportDto) => {
      try {
        await monitored.createCareReport('acc-1', 'PROVIDER', body);
      } catch (error) {
        return error as BadRequestException;
      }
      throw new Error('Mong đợi lỗi');
    };

    it('đủ cam kết → 201, lưu mã kỳ 4 số, hỏi Cloudinary 1 lần với 4 public_id', async () => {
      const result = await monitored.createCareReport(
        'acc-1',
        'PROVIDER',
        fullDto(),
      );
      expect(result.periodCode).toMatch(/^\d{4}$/);
      expect(verifier.uploadedAt).toHaveBeenCalledTimes(1);
      expect(
        (verifier.uploadedAt.mock.calls as unknown as string[][][])[0][0],
      ).toHaveLength(4);
    });

    it('cây 2 thiếu ảnh rễ + thiếu pH → 400 REPORT_COMMITMENT_MISSING kèm đúng cây, không hỏi Cloudinary', async () => {
      const body = fullDto({ waterPh: undefined });
      body.plants[1].photos = [body.plants[1].photos[0]];
      const error = await rejection(body);
      expect(error.getResponse()).toEqual({
        message: 'REPORT_COMMITMENT_MISSING',
        details: [
          {
            item: 'ROOT_PHOTO',
            plantId: 'plant-2',
            plantName: 'Lan B',
            source: 'PACKAGE',
          },
          {
            item: 'WATER_QUALITY',
            plantId: null,
            plantName: null,
            source: 'PACKAGE',
          },
        ],
      });
      expect(verifier.uploadedAt).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('cùng ảnh khác version ở 2 cây → 400 REPORT_PHOTO_DUPLICATE', async () => {
      const body = fullDto();
      body.plants[1].photos[0].photoUrl = img('plant-1-o', 'v1');
      const error = await rejection(body);
      expect(error.getResponse()).toEqual({
        message: 'REPORT_PHOTO_DUPLICATE',
        photoUrls: [img('plant-1-o'), img('plant-1-o', 'v1')],
      });
    });

    it('link ngoài Cloudinary của sàn → 400 REPORT_PHOTO_HOST_NOT_ALLOWED', async () => {
      const body = fullDto();
      body.plants[0].photos[0].photoUrl = 'https://example.com/a.jpg';
      const error = await rejection(body);
      expect(error.getResponse()).toEqual({
        message: 'REPORT_PHOTO_HOST_NOT_ALLOWED',
        photoUrls: ['https://example.com/a.jpg'],
      });
      expect(verifier.uploadedAt).not.toHaveBeenCalled();
    });

    it('Cloudinary lỗi → 503, không mở transaction', async () => {
      verifier.uploadedAt.mockRejectedValue(
        new ServiceUnavailableException('PHOTO_VERIFICATION_UNAVAILABLE'),
      );
      await expect(
        monitored.createCareReport('acc-1', 'PROVIDER', fullDto()),
      ).rejects.toThrow(
        new ServiceUnavailableException('PHOTO_VERIFICATION_UNAVAILABLE'),
      );
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('ảnh vắng trên Cloudinary → 400 REPORT_PHOTO_NOT_FOUND', async () => {
      verifier.uploadedAt.mockResolvedValue(new Map());
      const error = await rejection(fullDto());
      expect(error.getResponse()).toMatchObject({
        message: 'REPORT_PHOTO_NOT_FOUND',
      });
      expect(
        (error.getResponse() as { photoUrls: string[] }).photoUrls,
      ).toHaveLength(4);
    });

    it('sai chủ đơn → 404, không hỏi Cloudinary', async () => {
      managerOrderRepo.findOne.mockResolvedValue(null);
      await expect(
        monitored.createCareReport('acc-1', 'PROVIDER', fullDto()),
      ).rejects.toThrow(new NotFoundException('SERVICE_ORDER_NOT_FOUND'));
      expect(verifier.uploadedAt).not.toHaveBeenCalled();
    });

    it('cửa sổ chưa mở / kỳ đã nộp → 409, không hỏi Cloudinary', async () => {
      jest.setSystemTime(new Date('2026-12-03T09:00:00+07:00'));
      await expect(
        monitored.createCareReport('acc-1', 'PROVIDER', fullDto()),
      ).rejects.toThrow(new ConflictException('REPORT_WINDOW_NOT_OPEN'));
      jest.setSystemTime(new Date('2026-12-07T09:00:00+07:00'));
      (
        careReportRepo as unknown as { exists: jest.Mock }
      ).exists.mockResolvedValue(true);
      await expect(
        monitored.createCareReport('acc-1', 'PROVIDER', fullDto()),
      ).rejects.toThrow(new ConflictException('PERIOD_ALREADY_SUBMITTED'));
      expect(verifier.uploadedAt).not.toHaveBeenCalled();
    });

    it('ảnh tải trước 00:00 VN ngày mở cửa sổ (06/12) → 400 REPORT_PHOTO_UPLOADED_BEFORE_WINDOW; đúng mốc thì hợp lệ', async () => {
      // Mốc mở cửa sổ kỳ 1 = 00:00 06/12 VN = 17:00 05/12 UTC.
      verifier.uploadedAt.mockImplementation(
        allUploaded('2026-12-05T16:59:59Z'),
      );
      const error = await rejection(fullDto());
      expect(error.getResponse()).toMatchObject({
        message: 'REPORT_PHOTO_UPLOADED_BEFORE_WINDOW',
      });
      expect(
        (error.getResponse() as { details: { windowOpenAt: string }[] })
          .details[0].windowOpenAt,
      ).toBe('2026-12-05T17:00:00.000Z');

      verifier.uploadedAt.mockImplementation(
        allUploaded('2026-12-05T17:00:00Z'),
      );
      await expect(
        monitored.createCareReport('acc-1', 'PROVIDER', fullDto()),
      ).resolves.toMatchObject({ periodIndex: 1 });
    });

    it('kỳ liền nhau (3 ngày/kỳ): pha 1 ở kỳ 1 lúc 23:59:59, hỏi Cloudinary qua 00:00 sang kỳ 2 → 409, không ghi sang kỳ 2', async () => {
      // Kỳ 1: ngày 2–4 (02–04/12), kỳ 2: ngày 5–7 — hai cửa sổ chạm nhau lúc 00:00 ngày 05/12 giờ VN.
      managerOrderRepo.findOne.mockResolvedValue({
        ...monitoredOrder,
        reportFrequencySnapshot: 3,
      });
      jest.setSystemTime(new Date('2026-12-04T23:59:59+07:00'));
      verifier.uploadedAt.mockImplementation(async (ids: string[]) => {
        jest.setSystemTime(new Date('2026-12-05T00:00:01+07:00'));
        return allUploaded('2026-12-04T10:00:00+07:00')(ids);
      });

      const error = await rejection(fullDto());

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.message).toBe('REPORT_WINDOW_NOT_OPEN');
      expect(managerReportRepo.save).not.toHaveBeenCalled();
    });

    it('ảnh đã nộp ở kỳ trước (khác version) → 400 REPORT_PHOTO_REUSED', async () => {
      query.mockResolvedValue([{ photoUrl: img('plant-1-r', 'v42') }]);
      const error = await rejection(fullDto());
      expect(error.getResponse()).toEqual({
        message: 'REPORT_PHOTO_REUSED',
        photoUrls: [img('plant-1-r')],
      });
    });

    it('verifier tắt (dev / e2e) → không hỏi Cloudinary, link ngoài vẫn nộp được, vẫn kiểm trùng', async () => {
      verifier.isEnabled.mockReturnValue(false);
      const body = fullDto();
      body.plants[0].photos[0].photoUrl = 'https://example.com/a.jpg';
      await expect(
        monitored.createCareReport('acc-1', 'PROVIDER', body),
      ).resolves.toMatchObject({ periodIndex: 1 });
      expect(verifier.uploadedAt).not.toHaveBeenCalled();
      body.plants[1].photos[0].photoUrl = 'https://example.com/a.jpg';
      const error = await rejection(body);
      expect(error.getResponse()).toMatchObject({
        message: 'REPORT_PHOTO_DUPLICATE',
      });
    });

    it('bản chụp cũ thiếu khoá → không gọi verifier, 2 cây chung 1 link vẫn 201, periodCode null', async () => {
      managerOrderRepo.findOne.mockResolvedValue({
        ...monitoredOrder,
        packageSnapshot: { committedMetrics: [] },
      });
      const result = await monitored.createCareReport(
        'acc-1',
        'PROVIDER',
        dto(),
      );
      expect(result.periodCode).toBeNull();
      expect(verifier.uploadedAt).not.toHaveBeenCalled();
    });
  });
});
