import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import { Account } from '../accounts/entities/account.entity';
import { normalizePhone, sha256Hex } from '../common/identity';
import { CryptoService } from '../crypto/crypto.service';
import type { PasswordService } from '../crypto/password.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { OrchidSpecies } from '../orchid-species/entities/orchid-species.entity';
import { ProviderProfile } from './entities/provider-profile.entity';
import type { ServicePackage } from './entities/service-package.entity';
import { ProvidersService } from './providers.service';
import type { UpsertPackageDto } from './dto/upsert-package.dto';
import type { UpsertProfileDto } from './dto/upsert-profile.dto';
import type { VerifyPackageDto } from './dto/verify-package.dto';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const PROFILE_ID = '33333333-3333-4333-8333-333333333333';
const PHONE = '0909123456';
const DOB = '15/08/1988';
const ORIGIN = 'TP. Bảo Lộc, Lâm Đồng';
const ADDRESS = '12 Nguyễn Văn Bảo, Gò Vấp, TP.HCM';

// Lỗi Postgres unique_violation giả (giống lỗi driver pg ném ra).
const pgUnique = (column: string) =>
  Object.assign(new Error('duplicate key'), {
    code: '23505',
    detail: `Key (${column})=(x) already exists.`,
  });

describe('ProvidersService — thông tin định danh hợp lệ (không lưu CCCD/ảnh)', () => {
  const crypto = new CryptoService({
    get: () => '0'.repeat(64),
  } as unknown as ConfigService);

  let service: ProvidersService;
  let stored: ProviderProfile | null;
  let account: Account;
  let otherProfiles: ProviderProfile[];
  let otherAccounts: Account[];
  let manager: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let profileRepo: { findOne: jest.Mock; find: jest.Mock; save: jest.Mock };
  let accountRepo: { save: jest.Mock };
  let packageRepo: { create: jest.Mock; save: jest.Mock };
  let speciesRepo: { find: jest.Mock };
  let dataSource: { transaction: jest.Mock };

  const makeProfile = (patch: Partial<ProviderProfile> = {}) =>
    Object.assign(new ProviderProfile(), {
      id: PROFILE_ID,
      accountId: ACCOUNT_ID,
      providerType: 'NURSERY',
      displayName: 'Vườn Lan A',
      licenseInfo: null,
      verificationStatus: 'PENDING',
      verificationNote: null,
      address: ADDRESS,
      dateOfBirth: null,
      placeOfOrigin: null,
      businessLicenseUrl: null,
      ...patch,
    });

  const encryptedPhone = (phone: string) => ({
    phone: crypto.encrypt(phone),
    phoneHash: sha256Hex(normalizePhone(phone)),
  });

  const upsert = (dto: UpsertProfileDto) =>
    service.upsertProfile(ACCOUNT_ID, dto);

  beforeEach(() => {
    stored = null;
    otherProfiles = [];
    otherAccounts = [];
    account = Object.assign(new Account(), {
      id: ACCOUNT_ID,
      email: 'vuon@example.com',
      fullName: 'Nguyễn Văn Lan',
      role: 'PROVIDER',
      status: 'PENDING',
      passwordHash: 'bcrypt-hash',
      phone: null,
      phoneHash: null,
    });

    manager = {
      findOne: jest.fn(
        (entity: unknown, { where }: { where: Record<string, string> }) => {
          if (entity === ProviderProfile) {
            const all = stored ? [stored, ...otherProfiles] : otherProfiles;
            const hit = all.find((p) =>
              Object.entries(where).every(
                ([k, v]) => (p as unknown as Record<string, unknown>)[k] === v,
              ),
            );
            return Promise.resolve(hit ?? null);
          }
          if (entity === Account) {
            const hit = [account, ...otherAccounts].find(
              (a) => a.phoneHash === where.phoneHash,
            );
            return Promise.resolve(hit ?? null);
          }
          return Promise.resolve(null);
        },
      ),
      create: jest.fn((_entity: unknown, data: Partial<ProviderProfile>) =>
        Object.assign(new ProviderProfile(), data),
      ),
      save: jest.fn((profile: ProviderProfile) => {
        stored = profile;
        return Promise.resolve(profile);
      }),
      update: jest.fn(
        (_entity: unknown, _where: unknown, patch: Partial<Account>) => {
          Object.assign(account, patch);
          return Promise.resolve({ affected: 1 });
        },
      ),
    };
    dataSource = {
      transaction: jest.fn((cb: (m: EntityManager) => Promise<unknown>) =>
        cb(manager as unknown as EntityManager),
      ),
    };
    profileRepo = {
      findOne: jest.fn(() =>
        Promise.resolve(stored ? Object.assign(stored, { account }) : null),
      ),
      find: jest.fn(),
      save: jest.fn((p: ProviderProfile) => Promise.resolve(p)),
    };
    accountRepo = { save: jest.fn((a: Account) => Promise.resolve(a)) };
    packageRepo = {
      create: jest.fn((data: Partial<ServicePackage>) => data),
      save: jest.fn((pkg: Partial<ServicePackage>) =>
        Promise.resolve({ id: 'pkg-1', ...pkg }),
      ),
    };

    // Danh mục lan giả: 2 mã đang dùng.
    speciesRepo = {
      find: jest.fn(() =>
        Promise.resolve([
          { code: 'phalaenopsis-hybrid', vietnameseName: 'Hồ điệp' },
          { code: 'dendrobium-anosmum', vietnameseName: 'Phi điệp tím' },
        ]),
      ),
    };

    service = new ProvidersService(
      profileRepo as unknown as Repository<ProviderProfile>,
      packageRepo as unknown as Repository<ServicePackage>,
      accountRepo as unknown as Repository<Account>,
      crypto,
      {} as PasswordService,
      dataSource as unknown as DataSource,
      speciesRepo as unknown as Repository<OrchidSpecies>,
    );
  });

  describe('PUT /providers/me/profile', () => {
    it('tạo hồ sơ kèm SĐT + Ngày sinh + Quê quán + Địa chỉ: DB mã hoá SĐT, response giải mã', async () => {
      const res = await upsert({
        providerType: 'NURSERY',
        displayName: 'Vườn Lan A',
        phone: '+84 909 123 456',
        dateOfBirth: DOB,
        placeOfOrigin: ORIGIN,
        address: ADDRESS,
      });

      expect(stored!.verificationStatus).toBe('PENDING');
      expect(stored!.dateOfBirth).toBe(DOB);
      expect(stored!.placeOfOrigin).toBe(ORIGIN);
      expect(account.phoneHash).toBe(sha256Hex(PHONE));
      expect(crypto.decrypt(account.phone!)).toBe(PHONE);

      expect(res.phone).toBe(PHONE);
      expect(res.account?.phone).toBe(PHONE);
      expect(res.dateOfBirth).toBe(DOB);
      expect(res.placeOfOrigin).toBe(ORIGIN);
      expect(JSON.stringify(res)).not.toContain('bcrypt-hash');
    });

    it('400 PROVIDER_PROFILE_FIELDS_REQUIRED khi tạo lần đầu thiếu providerType/displayName — không ghi gì', async () => {
      await expect(upsert({ phone: PHONE })).rejects.toThrow(
        new BadRequestException('PROVIDER_PROFILE_FIELDS_REQUIRED'),
      );
      expect(manager.save).not.toHaveBeenCalled();
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('409 PHONE_EXISTS khi SĐT đã thuộc account khác (kể cả viết kiểu +84)', async () => {
      stored = makeProfile();
      otherAccounts = [
        Object.assign(new Account(), {
          id: OTHER_ACCOUNT_ID,
          ...encryptedPhone(PHONE),
        }),
      ];
      await expect(upsert({ phone: '+84909123456' })).rejects.toThrow(
        new ConflictException('PHONE_EXISTS'),
      );
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('23505 phone_hash ném từ UPDATE accounts (khe đua) → 409 PHONE_EXISTS', async () => {
      stored = makeProfile();
      manager.update.mockRejectedValueOnce(pgUnique('phone_hash'));
      await expect(upsert({ phone: PHONE })).rejects.toThrow(
        new ConflictException('PHONE_EXISTS'),
      );
    });

    it('23505 account_id (2 PUT tạo song song) → chạy lại 1 lần như cập nhật', async () => {
      manager.save.mockRejectedValueOnce(pgUnique('account_id'));
      const res = await upsert({
        providerType: 'NURSERY',
        displayName: 'Vườn Lan A',
      });
      expect(dataSource.transaction).toHaveBeenCalledTimes(2);
      expect(res.displayName).toBe('Vườn Lan A');
    });

    describe('tài khoản ngân hàng — cho sửa, cấm xoá', () => {
      const BANK = {
        bankName: 'Vietcombank',
        bankAccount: '9876543210',
        bankHolder: 'NGUYEN VAN A',
      };

      it('gửi đủ bộ 3 + BIN → lưu cả bộ', async () => {
        stored = makeProfile();
        const res = await upsert({ ...BANK, bankBin: '970436' });
        expect(res).toMatchObject({ ...BANK, bankBin: '970436' });
      });

      it('gửi thiếu chủ tài khoản → 400 BANK_INFO_INCOMPLETE, không ghi', async () => {
        stored = makeProfile();
        await expect(
          upsert({ bankName: BANK.bankName, bankAccount: BANK.bankAccount }),
        ).rejects.toThrow(new BadRequestException('BANK_INFO_INCOMPLETE'));
        expect(manager.save).not.toHaveBeenCalled();
      });

      it('gửi rỗng để xoá → 400 BANK_INFO_CANNOT_BE_CLEARED, không ghi', async () => {
        stored = makeProfile({ ...BANK, bankBin: null });
        await expect(upsert({ ...BANK, bankAccount: '' })).rejects.toThrow(
          new BadRequestException('BANK_INFO_CANNOT_BE_CLEARED'),
        );
        expect(manager.save).not.toHaveBeenCalled();
      });
    });

    describe('luật sau duyệt (APPROVED)', () => {
      it('đổi Ngày sinh hoặc Quê quán hoặc GPKD → về PENDING (duyệt lại)', async () => {
        stored = makeProfile({
          verificationStatus: 'APPROVED',
          dateOfBirth: DOB,
          placeOfOrigin: ORIGIN,
        });
        const dobChanged = await upsert({ dateOfBirth: '01/01/1990' });
        expect(dobChanged.verificationStatus).toBe('PENDING');

        stored = makeProfile({
          verificationStatus: 'APPROVED',
          dateOfBirth: DOB,
          placeOfOrigin: ORIGIN,
        });
        const originChanged = await upsert({ placeOfOrigin: 'Hà Nội' });
        expect(originChanged.verificationStatus).toBe('PENDING');
      });

      it('gửi lại đúng Ngày sinh & Quê quán đang có → giữ APPROVED', async () => {
        stored = makeProfile({
          verificationStatus: 'APPROVED',
          dateOfBirth: DOB,
          placeOfOrigin: ORIGIN,
        });
        const res = await upsert({ dateOfBirth: DOB, placeOfOrigin: ORIGIN });
        expect(res.verificationStatus).toBe('APPROVED');
      });

      // Khoá luật đã chốt: SĐT & Địa chỉ KHÔNG thuộc bộ làm rớt về PENDING.
      it('đổi SĐT hoặc Địa chỉ → VẪN APPROVED', async () => {
        stored = makeProfile({ verificationStatus: 'APPROVED' });
        Object.assign(account, encryptedPhone('0911222333'));
        const res = await upsert({ phone: PHONE, address: '99 Hai Bà Trưng' });
        expect(res.verificationStatus).toBe('APPROVED');
        expect(res.phone).toBe(PHONE);
        expect(res.address).toBe('99 Hai Bà Trưng');
      });
    });

    describe('luật nộp lại sau khi bị từ chối (REJECTED)', () => {
      it('đang REJECTED mà sửa trường không nhạy cảm (Địa chỉ) → về PENDING và xoá verificationNote', async () => {
        stored = makeProfile({
          verificationStatus: 'REJECTED',
          verificationNote: 'Thiếu thông tin quê quán',
        });
        const res = await upsert({ address: '99 Hai Bà Trưng' });
        expect(res.verificationStatus).toBe('PENDING');
        expect(res.verificationNote).toBeNull();
        expect(res.address).toBe('99 Hai Bà Trưng');
      });

      it('đang REJECTED mà sửa trường nhạy cảm (Ngày sinh) → về PENDING và xoá verificationNote', async () => {
        stored = makeProfile({
          verificationStatus: 'REJECTED',
          verificationNote: 'Sai ngày sinh',
        });
        const res = await upsert({ dateOfBirth: '01/01/1990' });
        expect(res.verificationStatus).toBe('PENDING');
        expect(res.verificationNote).toBeNull();
        expect(res.dateOfBirth).toBe('01/01/1990');
      });
    });
  });

  describe('GET /providers/me', () => {
    it('404 PROVIDER_PROFILE_NOT_FOUND khi chưa có hồ sơ', async () => {
      await expect(service.getMyProfile(ACCOUNT_ID)).rejects.toThrow(
        new NotFoundException('PROVIDER_PROFILE_NOT_FOUND'),
      );
    });
  });

  describe('admin', () => {
    const complete = () =>
      makeProfile({
        address: ADDRESS,
        dateOfBirth: DOB,
        placeOfOrigin: ORIGIN,
        bankName: 'Vietcombank',
        bankAccount: '9876543210',
        bankHolder: 'NGUYEN VAN A',
        account: Object.assign(account, encryptedPhone(PHONE)),
      });

    it.each([
      ['thiếu Ngày sinh', { dateOfBirth: null }],
      ['thiếu Quê quán', { placeOfOrigin: null }],
      ['thiếu Địa chỉ', { address: null }],
    ])(
      'verify APPROVED %s → 400 PROVIDER_PROFILE_NOT_SUBMITTED',
      async (_case, patch) => {
        profileRepo.findOne.mockResolvedValueOnce(
          Object.assign(complete(), patch),
        );
        await expect(
          service.verifyProvider(PROFILE_ID, { decision: 'APPROVED' }),
        ).rejects.toThrow(
          new BadRequestException('PROVIDER_PROFILE_NOT_SUBMITTED'),
        );
      },
    );

    it('verify APPROVED thiếu SĐT → 400 PROVIDER_PROFILE_NOT_SUBMITTED', async () => {
      const profile = complete();
      profile.account.phone = null;
      profileRepo.findOne.mockResolvedValueOnce(profile);
      await expect(
        service.verifyProvider(PROFILE_ID, { decision: 'APPROVED' }),
      ).rejects.toThrow(
        new BadRequestException('PROVIDER_PROFILE_NOT_SUBMITTED'),
      );
    });

    it('verify APPROVED đủ bộ → APPROVED + account ACTIVE, trả view (không passwordHash)', async () => {
      profileRepo.findOne.mockResolvedValueOnce(complete());
      const res = await service.verifyProvider(PROFILE_ID, {
        decision: 'APPROVED',
      });
      expect(res.verificationStatus).toBe('APPROVED');
      expect(accountRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'ACTIVE' }),
      );
      expect(res.phone).toBe(PHONE);
      expect(res.dateOfBirth).toBe(DOB);
      expect(res.placeOfOrigin).toBe(ORIGIN);
      expect(JSON.stringify(res)).not.toContain('bcrypt-hash');
    });

    it('verify APPROVED đủ định danh nhưng thiếu ngân hàng → 400 PROVIDER_BANK_INFO_REQUIRED', async () => {
      profileRepo.findOne.mockResolvedValueOnce(
        Object.assign(complete(), { bankHolder: null }),
      );
      await expect(
        service.verifyProvider(PROFILE_ID, { decision: 'APPROVED' }),
      ).rejects.toThrow(new BadRequestException('PROVIDER_BANK_INFO_REQUIRED'));
      expect(accountRepo.save).not.toHaveBeenCalled();
    });

    it('REJECTED không cần đủ thông tin', async () => {
      profileRepo.findOne.mockResolvedValueOnce(
        makeProfile({ account, dateOfBirth: null }),
      );
      const res = await service.verifyProvider(PROFILE_ID, {
        decision: 'REJECTED',
        note: 'Thiếu thông tin ngày sinh',
      });
      expect(res.verificationStatus).toBe('REJECTED');
    });

    it('danh sách: canVerify chỉ true khi PENDING + đủ bộ + có ngân hàng', async () => {
      const ok = complete();
      const missing = makeProfile({ id: 'p2', account });
      const noBank = Object.assign(complete(), { id: 'p3', bankAccount: null });
      profileRepo.find.mockResolvedValueOnce([ok, missing, noBank]);
      const list = await service.listAllForAdmin();
      expect(list.map((p) => p.canVerify)).toEqual([true, false, false]);
    });
  });

  // B01: trước đây vườn chưa có hồ sơ → code lấy hồ sơ APPROVED mới nhất của VƯỜN KHÁC để gắn gói.
  describe('POST /providers/me/packages — gói chỉ gắn hồ sơ của chính người gọi', () => {
    const VUON_A_PROFILE_ID = '44444444-4444-4444-8444-444444444444';
    const packageDto: UpsertPackageDto = {
      name: 'Gói chăm Hồ Điệp 30 ngày',
      description: 'Tưới, bón, báo cáo 7 ngày/lần',
      durationDays: 30,
      reportFrequencyDays: 7,
      maxPlants: 5,
      basePrice: 200000,
      careSchedule: [
        {
          category: 'WATERING',
          everyDays: 2,
          startDay: 1,
          detail: 'Tưới đẫm giá thể buổi sáng',
        },
        {
          category: 'REPOTTING',
          everyDays: null,
          startDay: 1,
          detail: 'Thay vỏ thông mới',
        },
      ],
      inclusions: ['Tưới, bón phân theo lộ trình'],
      acceptanceConditions: ['Cây không thối nhũn'],
      careEnvironment: {
        tempMinC: 22,
        tempMaxC: 32,
        humidityMinPct: 65,
        humidityMaxPct: 80,
        lightMinLux: 10000,
        lightMaxLux: 20000,
      },
      customSpeciesNames: ['Lan kiếm đột biến'],
    };

    const dbWith = (callerProfile: ProviderProfile | null) => {
      const vuonA = makeProfile({
        id: VUON_A_PROFILE_ID,
        accountId: OTHER_ACCOUNT_ID,
        verificationStatus: 'APPROVED',
      });
      profileRepo.findOne.mockImplementation(
        ({ where }: { where: Record<string, unknown> }) => {
          if (where?.accountId === ACCOUNT_ID) {
            return Promise.resolve(callerProfile);
          }
          if (where?.accountId === OTHER_ACCOUNT_ID) {
            return Promise.resolve(vuonA);
          }
          return Promise.resolve(vuonA);
        },
      );
    };

    it('vườn đã duyệt → gói gắn đúng hồ sơ của mình, PENDING, chưa mở bán', async () => {
      dbWith(makeProfile({ verificationStatus: 'APPROVED' }));
      const pkg = await service.createPackage(ACCOUNT_ID, packageDto);
      expect(pkg.providerId).toBe(PROFILE_ID);
      expect(pkg).toMatchObject({ approvalStatus: 'PENDING', isActive: false });
      expect(profileRepo.findOne).toHaveBeenCalledTimes(1);
      expect(profileRepo.findOne).toHaveBeenCalledWith({
        where: { accountId: ACCOUNT_ID },
      });
    });

    it('vườn CHƯA có hồ sơ (dù DB có vườn khác đã duyệt) → 404 PROFILE_NOT_FOUND, không tạo gói', async () => {
      dbWith(null);
      await expect(
        service.createPackage(ACCOUNT_ID, packageDto),
      ).rejects.toThrow(new NotFoundException('PROFILE_NOT_FOUND'));
      expect(packageRepo.save).not.toHaveBeenCalled();
      expect(profileRepo.findOne).toHaveBeenCalledTimes(1);
    });

    it.each(['PENDING', 'REJECTED'] as const)(
      'hồ sơ %s → 403 PROFILE_NOT_APPROVED, không tạo gói',
      async (status) => {
        dbWith(makeProfile({ verificationStatus: status }));
        await expect(
          service.createPackage(ACCOUNT_ID, packageDto),
        ).rejects.toThrow(new ForbiddenException('PROFILE_NOT_APPROVED'));
        expect(packageRepo.save).not.toHaveBeenCalled();
      },
    );

    // Gói đã bỏ khoảng giá khai (BR-113). FE cũ còn gửi min/max (kể cả min > max)
    // → DTO tạm nhận, service bỏ qua: vẫn tạo gói, không lưu 2 trường.
    it('FE cũ gửi kèm minDeclaredValue/maxDeclaredValue → bỏ qua, vẫn tạo gói', async () => {
      dbWith(makeProfile({ verificationStatus: 'APPROVED' }));
      const pkg = await service.createPackage(ACCOUNT_ID, {
        ...packageDto,
        minDeclaredValue: 9000000,
        maxDeclaredValue: 100000,
      });
      expect(packageRepo.save).toHaveBeenCalledTimes(1);
      expect(pkg).not.toHaveProperty('minDeclaredValue');
      expect(pkg).not.toHaveProperty('maxDeclaredValue');
    });

    it('gói chi tiết: lưu lộ trình (1 lần = null), gồm, điều kiện, môi trường; không gồm/chỉ số bỏ trống', async () => {
      dbWith(makeProfile({ verificationStatus: 'APPROVED' }));
      const pkg = await service.createPackage(ACCOUNT_ID, packageDto);
      expect(pkg.careSchedule).toEqual(packageDto.careSchedule);
      expect(pkg.careSchedule![1].everyDays).toBeNull();
      expect(pkg.inclusions).toEqual(['Tưới, bón phân theo lộ trình']);
      expect(pkg.acceptanceConditions).toEqual(['Cây không thối nhũn']);
      expect(pkg.careEnvironment).toEqual(packageDto.careEnvironment);
      expect(pkg.exclusions).toBeNull();
      expect(pkg.committedMetrics).toEqual([]);
      expect(pkg.suitableSpecies).toEqual([
        { code: null, name: 'Lan kiếm đột biến' },
      ]);
      expect(speciesRepo.find).not.toHaveBeenCalled();
    });

    it.each([
      ['không gửi', {}],
      ['gửi mảng rỗng', { suitableSpeciesCodes: [], customSpeciesNames: [] }],
    ])(
      'chưa khai loại lan nào (%s) → 400, không lưu gói',
      async (_ten, khai) => {
        dbWith(makeProfile({ verificationStatus: 'APPROVED' }));
        await expect(
          service.createPackage(ACCOUNT_ID, {
            ...packageDto,
            suitableSpeciesCodes: undefined,
            customSpeciesNames: undefined,
            ...khai,
          }),
        ).rejects.toThrow(new BadRequestException('SUITABLE_SPECIES_REQUIRED'));
        expect(packageRepo.save).not.toHaveBeenCalled();
      },
    );

    it('loại lan: mã danh mục lấy tên từ danh mục, tên tự nhập lưu code null', async () => {
      dbWith(makeProfile({ verificationStatus: 'APPROVED' }));
      const pkg = await service.createPackage(ACCOUNT_ID, {
        ...packageDto,
        suitableSpeciesCodes: ['dendrobium-anosmum', 'phalaenopsis-hybrid'],
        customSpeciesNames: ['Lan kiếm đột biến'],
      });
      expect(pkg.suitableSpecies).toEqual([
        { code: 'dendrobium-anosmum', name: 'Phi điệp tím' },
        { code: 'phalaenopsis-hybrid', name: 'Hồ điệp' },
        { code: null, name: 'Lan kiếm đột biến' },
      ]);
    });

    it('mã loại lan không có trong danh mục (hoặc đã tắt) → 400 ORCHID_SPECIES_NOT_FOUND', async () => {
      dbWith(makeProfile({ verificationStatus: 'APPROVED' }));
      await expect(
        service.createPackage(ACCOUNT_ID, {
          ...packageDto,
          suitableSpeciesCodes: ['phalaenopsis-hybrid', 'khong-co'],
        }),
      ).rejects.toThrow(new BadRequestException('ORCHID_SPECIES_NOT_FOUND'));
      expect(packageRepo.save).not.toHaveBeenCalled();
    });

    it.each([
      [
        'ngày bắt đầu 31 với gói 30 ngày',
        { careSchedule: [{ ...packageDto.careSchedule[0], startDay: 31 }] },
        'CARE_TASK_DAY_OUT_OF_RANGE',
      ],
      [
        'lặp mỗi 31 ngày với gói 30 ngày',
        { careSchedule: [{ ...packageDto.careSchedule[0], everyDays: 31 }] },
        'CARE_TASK_INTERVAL_OUT_OF_RANGE',
      ],
      [
        'nhiệt min = max',
        {
          careEnvironment: {
            ...packageDto.careEnvironment,
            tempMinC: 32,
          },
        },
        'CARE_ENVIRONMENT_RANGE_INVALID',
      ],
    ])('%s → 400 đúng mã lỗi, không lưu', async (_name, patch, code) => {
      dbWith(makeProfile({ verificationStatus: 'APPROVED' }));
      await expect(
        service.createPackage(ACCOUNT_ID, { ...packageDto, ...patch }),
      ).rejects.toThrow(new BadRequestException(code));
      expect(packageRepo.save).not.toHaveBeenCalled();
    });
  });

  // BR-37: admin duyệt → gói mở bán; từ chối → bắt buộc lý do. Quyết định phải tường minh.
  describe('POST /admin/providers/packages/:packageId/verify — setPackageActive', () => {
    const PACKAGE_ID = '55555555-5555-4555-8555-555555555555';
    let pkgRepo: { findOne: jest.Mock; save: jest.Mock };
    let notifications: { sendSafe: jest.Mock };
    let svc: ProvidersService;

    const pendingPackage = () =>
      ({
        id: PACKAGE_ID,
        providerId: PROFILE_ID,
        name: 'Gói chăm Hồ Điệp 30 ngày',
        approvalStatus: 'PENDING',
        rejectionReason: null,
        isActive: false,
      }) as ServicePackage;

    const verify = (dto: VerifyPackageDto) =>
      svc.setPackageActive(PACKAGE_ID, dto);

    beforeEach(() => {
      pkgRepo = {
        findOne: jest.fn(() => Promise.resolve(pendingPackage())),
        save: jest.fn((pkg: ServicePackage) => Promise.resolve(pkg)),
      };
      notifications = { sendSafe: jest.fn(() => Promise.resolve()) };
      profileRepo.findOne.mockResolvedValue(makeProfile());
      svc = new ProvidersService(
        profileRepo as unknown as Repository<ProviderProfile>,
        pkgRepo as unknown as Repository<ServicePackage>,
        accountRepo as unknown as Repository<Account>,
        crypto,
        {} as PasswordService,
        dataSource as unknown as DataSource,
        speciesRepo as unknown as Repository<OrchidSpecies>,
        notifications as unknown as NotificationsService,
      );
    });

    it('duyệt bằng decision → APPROVED, mở bán, xoá lý do cũ; báo vườn "đã được duyệt"', async () => {
      pkgRepo.findOne.mockResolvedValueOnce(
        Object.assign(pendingPackage(), { rejectionReason: 'lý do cũ' }),
      );
      const res = await verify({ decision: 'APPROVED' });
      expect(res).toMatchObject({
        approvalStatus: 'APPROVED',
        isActive: true,
        rejectionReason: null,
      });
      expect(notifications.sendSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: ACCOUNT_ID,
          type: 'PACKAGE_VERIFIED',
          title: 'Gói dịch vụ đã được duyệt',
          metadata: expect.objectContaining({
            decision: 'APPROVED',
            isActive: true,
          }) as unknown,
        }),
      );
    });

    it('duyệt bằng isActive: true (cách cũ) → APPROVED, mở bán', async () => {
      const res = await verify({ isActive: true });
      expect(res).toMatchObject({ approvalStatus: 'APPROVED', isActive: true });
    });

    it('decision APPROVED + isActive true (khớp) → APPROVED', async () => {
      const res = await verify({ decision: 'APPROVED', isActive: true });
      expect(res.approvalStatus).toBe('APPROVED');
    });

    it.each([
      ['decision', { decision: 'REJECTED' as const }],
      ['isActive: false (cách cũ)', { isActive: false }],
      [
        'decision + isActive: false',
        { decision: 'REJECTED' as const, isActive: false },
      ],
    ])(
      'từ chối bằng %s có lý do → REJECTED, không bán, lưu lý do đã trim; báo vườn kèm lý do',
      async (_case, body) => {
        const res = await verify({ ...body, note: '  Mô tả gói chưa rõ  ' });
        expect(res).toMatchObject({
          approvalStatus: 'REJECTED',
          isActive: false,
          rejectionReason: 'Mô tả gói chưa rõ',
        });
        expect(notifications.sendSafe).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Gói dịch vụ bị từ chối',
            body: expect.stringContaining('Mô tả gói chưa rõ') as unknown,
          }),
        );
      },
    );

    it.each([
      ['không có note', undefined],
      ['note rỗng', ''],
      ['note toàn khoảng trắng', '     '],
      ['note dưới 5 ký tự', 'abcd'],
      ['note quá 500 ký tự', 'x'.repeat(501)],
    ])(
      'từ chối %s → 400 REJECTION_REASON_REQUIRED, không lưu',
      async (_case, note) => {
        await expect(verify({ decision: 'REJECTED', note })).rejects.toThrow(
          new BadRequestException('REJECTION_REASON_REQUIRED'),
        );
        expect(pkgRepo.save).not.toHaveBeenCalled();
        expect(notifications.sendSafe).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['body rỗng', {}],
      ['chỉ có note', { note: 'Mô tả gói chưa rõ' }],
    ])(
      '%s → 400 PACKAGE_DECISION_REQUIRED (không suy ra từ chối)',
      async (_case, body) => {
        await expect(verify(body)).rejects.toThrow(
          new BadRequestException('PACKAGE_DECISION_REQUIRED'),
        );
        expect(pkgRepo.save).not.toHaveBeenCalled();
      },
    );

    it('REJECTED + isActive true → 400 PACKAGE_DECISION_CONFLICT (kiểm trước khi đọc gói)', async () => {
      await expect(
        verify({
          decision: 'REJECTED',
          isActive: true,
          note: 'Mô tả gói chưa rõ',
        }),
      ).rejects.toThrow(new BadRequestException('PACKAGE_DECISION_CONFLICT'));
      expect(pkgRepo.findOne).not.toHaveBeenCalled();
      expect(pkgRepo.save).not.toHaveBeenCalled();
    });

    describe('tạm ngưng / mở bán lại (APPROVED + isActive)', () => {
      const approvedPackage = (isActive: boolean) =>
        Object.assign(pendingPackage(), {
          approvalStatus: 'APPROVED',
          isActive,
        });

      it.each([
        ['có note', 'Vườn đang sửa nhà kính', ' Lý do: Vườn đang sửa nhà kính'],
        ['không có note', undefined, ''],
      ])(
        'gói đang APPROVED, %s → tạm ngưng: isActive false, giữ APPROVED; báo vườn "tạm ngưng"',
        async (_case, note, reasonSuffix) => {
          pkgRepo.findOne.mockResolvedValueOnce(approvedPackage(true));
          const res = await verify({
            decision: 'APPROVED',
            isActive: false,
            note,
          });
          expect(res).toMatchObject({
            approvalStatus: 'APPROVED',
            isActive: false,
            rejectionReason: null,
          });
          expect(notifications.sendSafe).toHaveBeenCalledWith(
            expect.objectContaining({
              type: 'PACKAGE_VERIFIED',
              title: 'Gói dịch vụ bị tạm ngưng',
              body: `Gói "Gói chăm Hồ Điệp 30 ngày" đã được Admin tạm ngưng bán.${reasonSuffix}`,
              metadata: expect.objectContaining({
                decision: 'APPROVED',
                isActive: false,
                suspended: true,
              }) as unknown,
            }),
          );
        },
      );

      it.each(['PENDING', 'REJECTED'] as const)(
        'gói đang %s + APPROVED/isActive false → 400 PACKAGE_DECISION_CONFLICT, không lưu',
        async (status) => {
          pkgRepo.findOne.mockResolvedValueOnce(
            Object.assign(pendingPackage(), { approvalStatus: status }),
          );
          await expect(
            verify({ decision: 'APPROVED', isActive: false }),
          ).rejects.toThrow(
            new BadRequestException('PACKAGE_DECISION_CONFLICT'),
          );
          expect(pkgRepo.save).not.toHaveBeenCalled();
          expect(notifications.sendSafe).not.toHaveBeenCalled();
        },
      );

      it('mở bán lại gói đang tạm ngưng → isActive true; báo vườn "mở bán lại"', async () => {
        pkgRepo.findOne.mockResolvedValueOnce(approvedPackage(false));
        const res = await verify({ decision: 'APPROVED', isActive: true });
        expect(res).toMatchObject({
          approvalStatus: 'APPROVED',
          isActive: true,
          rejectionReason: null,
        });
        expect(notifications.sendSafe).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Gói dịch vụ đã mở bán lại',
            body: 'Gói "Gói chăm Hồ Điệp 30 ngày" đã được mở bán lại.',
            metadata: expect.objectContaining({
              suspended: false,
            }) as unknown,
          }),
        );
      });

      it('duyệt lần đầu (từ PENDING) giữ câu "đã được phê duyệt và đang mở bán"', async () => {
        await verify({ decision: 'APPROVED', isActive: true });
        expect(notifications.sendSafe).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Gói dịch vụ đã được duyệt',
            body: expect.stringContaining(
              'đã được phê duyệt và đang mở bán',
            ) as unknown,
          }),
        );
      });

      it('gói không tồn tại với body tạm ngưng → 404 PACKAGE_NOT_FOUND', async () => {
        pkgRepo.findOne.mockResolvedValueOnce(null);
        await expect(
          verify({ decision: 'APPROVED', isActive: false }),
        ).rejects.toThrow(new NotFoundException('PACKAGE_NOT_FOUND'));
        expect(pkgRepo.save).not.toHaveBeenCalled();
      });
    });

    it('gói không tồn tại → 404 PACKAGE_NOT_FOUND', async () => {
      pkgRepo.findOne.mockResolvedValueOnce(null);
      await expect(verify({ decision: 'APPROVED' })).rejects.toThrow(
        new NotFoundException('PACKAGE_NOT_FOUND'),
      );
      expect(pkgRepo.save).not.toHaveBeenCalled();
    });
  });
});
