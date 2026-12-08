import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { applyBankPatch, hasBankInfo } from '../common/bank-info';
import { assertGpsPair } from '../common/gps';
import {
  PG_UNIQUE_VIOLATION,
  mapIdentityUniqueViolation,
  normalizePhone,
  sha256Hex,
} from '../common/identity';
import { NotificationsService } from '../notifications/notifications.service';
import { OrchidSpecies } from '../orchid-species/entities/orchid-species.entity';
import {
  CareCalendar,
  SuitableSpecies,
  checkCarePlan,
  expandCareCalendar,
} from './care-plan';
import { ProviderProfile } from './entities/provider-profile.entity';
import { ServicePackage } from './entities/service-package.entity';
import { Account } from '../accounts/entities/account.entity';
import { toAccountSummary } from '../accounts/account.mapper';
import { CryptoService } from '../crypto/crypto.service';
import { PasswordService } from '../crypto/password.service';
import { QueryProviderDto } from './dto/query-provider.dto';
import { UpsertProfileDto } from './dto/upsert-profile.dto';
import { VerifyProviderDto } from './dto/verify-provider.dto';
import { UpsertPackageDto } from './dto/upsert-package.dto';
import {
  REJECTION_REASON_MAX,
  REJECTION_REASON_MIN,
  VerifyPackageDto,
} from './dto/verify-package.dto';

// Đủ bộ định danh hợp lệ để admin duyệt + vườn nhận đơn: Họ tên, SĐT, Địa chỉ thường trú, Ngày sinh, Quê quán
// (KHÔNG thu giữ số CCCD hay ảnh CCCD/chân dung).
function hasCompleteIdentity(profile: ProviderProfile): boolean {
  return Boolean(
    profile.account?.fullName &&
    profile.account?.phone &&
    profile.address &&
    profile.dateOfBirth &&
    profile.placeOfOrigin,
  );
}

// 23505 trên UNIQUE(account_id): 2 PUT TẠO hồ sơ cùng account chạy song song.
function isAccountIdConflict(err: unknown): boolean {
  const pg = err as { code?: string; detail?: string };
  return (
    pg.code === PG_UNIQUE_VIOLATION &&
    Boolean(pg.detail?.includes('account_id'))
  );
}

@Injectable()
export class ProvidersService {
  constructor(
    @InjectRepository(ProviderProfile)
    private readonly profileRepo: Repository<ProviderProfile>,
    @InjectRepository(ServicePackage)
    private readonly packageRepo: Repository<ServicePackage>,
    @InjectRepository(Account)
    private readonly accountRepo: Repository<Account>,
    private readonly crypto: CryptoService,
    private readonly passwords: PasswordService,
    private readonly dataSource: DataSource,
    @InjectRepository(OrchidSpecies)
    private readonly speciesRepo: Repository<OrchidSpecies>,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  // Lấy hồ sơ của provider đang đăng nhập (GET /providers/me) — chủ hồ sơ thấy đủ field của mình
  // (SĐT đã giải mã); không bao giờ thấy hash/ciphertext/passwordHash.
  async getMyProfile(accountId: string) {
    const profile = await this.profileRepo.findOne({
      where: { accountId },
      relations: { account: true },
    });

    if (!profile) {
      throw new NotFoundException('PROVIDER_PROFILE_NOT_FOUND');
    }

    return this.toProfileView(profile);
  }

  // Upsert hồ sơ provider: chưa có → tạo (PENDING); có rồi → cập nhật. Trả cùng dạng GET /me.
  // Đổi field nhạy cảm (license/type/GPKD/ngày sinh/quê quán) khi đang APPROVED → tự về PENDING.
  // address/gps/SĐT KHÔNG nhạy cảm (thông tin vận hành/liên lạc — đổi không cần duyệt lại).
  async upsertProfile(accountId: string, dto: UpsertProfileDto) {
    assertGpsPair(dto.gpsLat, dto.gpsLng);

    try {
      await this.writeProfile(accountId, dto);
    } catch (err) {
      if (!isAccountIdConflict(err)) {
        throw mapIdentityUniqueViolation(err);
      }
      // UNIQUE(account_id): PUT song song vừa tạo xong hồ sơ → chạy lại 1 lần như cập nhật.
      try {
        await this.writeProfile(accountId, dto);
      } catch (retryErr) {
        throw mapIdentityUniqueViolation(retryErr);
      }
    }

    return this.getMyProfile(accountId);
  }

  // Hồ sơ + SĐT/Họ tên (bảng accounts) ghi trong 1 transaction: lỗi 1 bên thì không bên nào đổi.
  private async writeProfile(
    accountId: string,
    dto: UpsertProfileDto,
  ): Promise<void> {
    let pendingProfile: { id: string; displayName: string } | null = null;
    await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(ProviderProfile, {
        where: { accountId },
      });

      // Lần PUT đầu của account PROVIDER mới (đăng ký chỉ tạo ACCOUNT) → tạo hồ sơ PENDING.
      // providerType + displayName là 2 cột NOT NULL nên bắt buộc ở lần này.
      if (!existing && (!dto.providerType || !dto.displayName)) {
        throw new BadRequestException('PROVIDER_PROFILE_FIELDS_REQUIRED');
      }

      let phone: { encrypted: string; hash: string } | undefined;
      if (dto.phone !== undefined) {
        const normalized = normalizePhone(dto.phone);
        const phoneHash = sha256Hex(normalized);
        const duplicate = await manager.findOne(Account, {
          where: { phoneHash },
        });
        if (duplicate && duplicate.id !== accountId) {
          throw new ConflictException('PHONE_EXISTS');
        }
        phone = { encrypted: this.crypto.encrypt(normalized), hash: phoneHash };
      }

      const profile =
        existing ??
        manager.create(ProviderProfile, {
          accountId,
          verificationStatus: 'PENDING',
        });

      let movedToPending = !existing;
      if (existing) {
        // C1: MERGE — so field nhạy cảm dựa trên GIÁ TRỊ MỚI SẼ CÓ (đã merge) so với giá trị cũ.
        const nextProviderType = dto.providerType ?? existing.providerType;
        const nextLicenseInfo =
          dto.licenseInfo !== undefined
            ? dto.licenseInfo
            : existing.licenseInfo;
        const sensitiveChanged =
          existing.licenseInfo !== nextLicenseInfo ||
          existing.providerType !== nextProviderType ||
          (dto.businessLicenseUrl !== undefined &&
            existing.businessLicenseUrl !== dto.businessLicenseUrl) ||
          (dto.dateOfBirth !== undefined &&
            existing.dateOfBirth !== dto.dateOfBirth) ||
          (dto.placeOfOrigin !== undefined &&
            existing.placeOfOrigin !== dto.placeOfOrigin);

        if (existing.verificationStatus === 'REJECTED') {
          // Vườn bị từ chối nộp lại hồ sơ → quay lại hàng chờ PENDING và xoá ghi chú từ chối cũ
          // để admin thấy ở tab "Chờ duyệt" và không dính note cũ khi duyệt lại.
          existing.verificationStatus = 'PENDING';
          existing.verificationNote = null;
          movedToPending = true;
        } else if (
          sensitiveChanged &&
          existing.verificationStatus === 'APPROVED'
        ) {
          existing.verificationStatus = 'PENDING';
          movedToPending = true;
        }
      }

      this.applyProfileFields(profile, dto);
      const savedProfile = await manager.save(profile);
      if (movedToPending) {
        pendingProfile = {
          id: savedProfile.id,
          displayName: savedProfile.displayName,
        };
      }

      // SĐT KHÔNG thuộc bộ KYC → không đụng verificationStatus (cố ý — đừng thêm luật về PENDING).
      const accountPatch: Partial<Account> = {};
      if (dto.fullName !== undefined && dto.fullName.trim()) {
        accountPatch.fullName = dto.fullName.trim();
      }
      if (phone) {
        accountPatch.phone = phone.encrypted;
        accountPatch.phoneHash = phone.hash;
      }
      if (Object.keys(accountPatch).length > 0) {
        await manager.update(Account, { id: accountId }, accountPatch);
      }
    });

    if (pendingProfile) {
      const target = pendingProfile as { id: string; displayName: string };
      await this.notifications?.notifyAdminsSafe({
        type: 'PROFILE_SUBMITTED_FOR_REVIEW',
        title: 'Có hồ sơ nhà vườn chờ duyệt',
        body: `Nhà vườn "${target.displayName}" vừa nộp/cập nhật hồ sơ chờ duyệt.`,
        refEntity: 'PROVIDER_PROFILE',
        refId: target.id,
        metadata: { providerId: target.id, accountId },
      });
    }
  }

  // Dạng trả ra cho chủ hồ sơ + admin: SĐT giải mã ở cấp ngoài,
  // account qua toAccountSummary (không spread entity → không lộ passwordHash/phoneHash).
  private toProfileView(profile: ProviderProfile, forAdmin = false) {
    const {
      account,
      cancelledOrderCount,
      lateReturnCount,
      missedReportCount,
      ...rest
    } = profile;
    const summary = account ? toAccountSummary(account, this.crypto) : null;
    return {
      ...rest,
      ...(forAdmin
        ? { cancelledOrderCount, lateReturnCount, missedReportCount }
        : {}),
      account: summary,
      phone: summary?.phone ?? null,
    };
  }

  // MERGE: chỉ gán field client gửi (!== undefined) — dùng chung cho tạo mới và cập nhật.
  private applyProfileFields(
    profile: ProviderProfile,
    dto: UpsertProfileDto,
  ): void {
    if (dto.providerType !== undefined) profile.providerType = dto.providerType;
    if (dto.displayName !== undefined) profile.displayName = dto.displayName;
    if (dto.dateOfBirth !== undefined)
      profile.dateOfBirth = dto.dateOfBirth || null;
    if (dto.placeOfOrigin !== undefined)
      profile.placeOfOrigin = dto.placeOfOrigin || null;
    if (dto.bio !== undefined) profile.bio = dto.bio;
    if (dto.licenseInfo !== undefined) profile.licenseInfo = dto.licenseInfo;
    if (dto.portfolioUrl !== undefined) profile.portfolioUrl = dto.portfolioUrl;
    if (dto.businessLicenseUrl !== undefined)
      profile.businessLicenseUrl = dto.businessLicenseUrl;
    if (dto.address !== undefined) profile.address = dto.address;
    if (dto.gpsLat !== undefined) profile.gpsLat = String(dto.gpsLat);
    if (dto.gpsLng !== undefined) profile.gpsLng = String(dto.gpsLng);
    if (dto.experience !== undefined) profile.experience = dto.experience;
    if (dto.specialties !== undefined) profile.specialties = dto.specialties;
    if (dto.serviceAreas !== undefined) profile.serviceAreas = dto.serviceAreas;
    if (dto.certificates !== undefined) profile.certificates = dto.certificates;
    // Tài khoản nhận tiền công: cho sửa (gửi đủ bộ 3), cấm xoá — chốt 21/11.
    applyBankPatch(profile, dto);
  }

  // Public (GET /providers/:id, khách vãng lai gọi được): CHỈ field giới thiệu vườn.
  // Không trả account (email, SĐT), ngân hàng, giấy tờ CCCD/selfie/GPKD, licenseInfo,
  // verificationNote — cùng nguyên tắc với browse (C5).
  async getById(providerId: string) {
    const profile = await this.profileRepo.findOne({
      where: { id: providerId },
    });
    if (!profile) {
      throw new NotFoundException('PROVIDER_NOT_FOUND');
    }
    return {
      id: profile.id,
      displayName: profile.displayName,
      providerType: profile.providerType,
      bio: profile.bio,
      portfolioUrl: profile.portfolioUrl,
      address: profile.address,
      gpsLat: profile.gpsLat,
      gpsLng: profile.gpsLng,
      ratingAvg: profile.ratingAvg,
      experience: profile.experience,
      specialties: profile.specialties,
      serviceAreas: profile.serviceAreas,
      certificates: profile.certificates,
      verificationStatus: profile.verificationStatus,
      createdAt: profile.createdAt,
    };
  }

  async browse(query: QueryProviderDto) {
    const { type, minRating, keyword, page, limit } = query;

    const qb = this.profileRepo
      .createQueryBuilder('p')
      // Subquery đếm gói đang bán → tránh N+1 (số đếm tính ngay trong câu chính).
      .addSelect(
        (sub) =>
          sub
            .select('COUNT(*)')
            .from(ServicePackage, 'sp')
            .where('sp.provider_id = p.id')
            .andWhere('sp.is_active = true')
            .andWhere("sp.approval_status = 'APPROVED'")
            .andWhere('sp.deleted_at IS NULL'), // subquery raw không tự áp soft-delete
        'package_count',
      )
      .where('p.verification_status = :status', { status: 'APPROVED' });

    if (type) {
      qb.andWhere('p.provider_type = :type', { type });
    }
    // C8: chỉ lọc khi minRating > 0 — minRating=0 (mặc định thanh trượt) không được
    // loại vườn chưa có đánh giá (rating_avg NULL → biểu thức >= trả NULL → mất khỏi list).
    if (minRating) {
      qb.andWhere('p.rating_avg >= :minRating', { minRating });
    }
    if (keyword) {
      // C12: escape %/_/\ để người dùng không tự dựng pattern nặng; ILIKE tìm gần đúng.
      const safe = keyword.replace(/[\\%_]/g, (c) => `\\${c}`);
      qb.andWhere("p.display_name ILIKE :kw ESCAPE '\\'", {
        kw: `%${safe}%`,
      });
    }

    // C7: NULLS LAST — vườn chưa có đánh giá xuống cuối, không đẩy lên đầu.
    qb.orderBy('p.rating_avg', 'DESC', 'NULLS LAST')
      .addOrderBy('p.created_at', 'DESC') // tiêu chí phụ khi rating bằng nhau
      .skip((page - 1) * limit)
      .take(limit);

    // entities = ProviderProfile[]; raw = dòng thô (chứa package_count).
    const result = await qb.getRawAndEntities<{ package_count: string }>();
    const total = await qb.getCount();

    // C5: KHÔNG spread nguyên entity — endpoint public không được lộ
    // licenseInfo (số GPKD), verificationNote (ghi chú nội bộ admin), accountId, version...
    // Chỉ trả các cột an toàn cho khách vãng lai.
    const data = result.entities.map((profile, i) => ({
      id: profile.id,
      displayName: profile.displayName,
      providerType: profile.providerType,
      bio: profile.bio,
      portfolioUrl: profile.portfolioUrl,
      address: profile.address,
      gpsLat: profile.gpsLat,
      gpsLng: profile.gpsLng,
      ratingAvg: profile.ratingAvg,
      // COUNT trả bigint (string) → ép number.
      packageCount: Number(result.raw[i].package_count),
    }));

    return { data, total, page, limit };
  }

  async listAllForAdmin() {
    const profiles = await this.profileRepo.find({
      relations: { account: true },
      order: { createdAt: 'DESC' },
    });
    return profiles.map((p) => ({
      ...this.toProfileView(p, true),
      // Nút "Duyệt" chỉ bật khi đủ bộ định danh + tài khoản ngân hàng — khớp điều kiện chặn ở verifyProvider.
      canVerify:
        p.verificationStatus === 'PENDING' &&
        hasCompleteIdentity(p) &&
        hasBankInfo(p),
    }));
  }

  async getAdminProviderDetail(providerId: string) {
    const profile = await this.profileRepo.findOne({
      where: { id: providerId },
      relations: { account: true },
    });
    if (!profile) throw new NotFoundException('PROVIDER_NOT_FOUND');
    const packages = await this.packageRepo.find({
      where: { providerId: profile.id },
      order: { createdAt: 'DESC' },
    });
    return {
      provider: this.toProfileView(profile, true),
      packages,
    };
  }

  // Admin duyệt hồ sơ: đổi verificationStatus + lưu lý do. Trả dạng view (không entity thô).
  async verifyProvider(providerIdOrEmail: string, dto: VerifyProviderDto) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        providerIdOrEmail,
      );

    let profile: ProviderProfile | null = null;

    if (isUuid) {
      profile = await this.profileRepo.findOne({
        where: [{ id: providerIdOrEmail }, { accountId: providerIdOrEmail }],
        relations: { account: true },
      });
    }

    if (!profile) {
      const kw = providerIdOrEmail.trim().toLowerCase();
      profile = await this.profileRepo
        .createQueryBuilder('p')
        .leftJoinAndSelect('p.account', 'a')
        .where('LOWER(a.email) = :kw', { kw })
        .orWhere('LOWER(a.email) LIKE :kwLike', {
          kwLike: `%${kw.replace(/-/g, '%')}%`,
        })
        .orWhere('LOWER(p.display_name) LIKE :kwLike', {
          kwLike: `%${kw.replace(/-/g, '%')}%`,
        })
        .getOne();
    }

    if (!profile) {
      throw new NotFoundException('PROVIDER_NOT_FOUND');
    }

    // APPROVED cần đủ SĐT + số CCCD + 3 ảnh — không ngoại lệ cho vườn cũ (vườn tự khai bổ sung
    // qua PUT /providers/me/profile rồi admin duyệt lại). Giữ mã lỗi cũ để FE admin không phải sửa.
    if (dto.decision === 'APPROVED' && !hasCompleteIdentity(profile)) {
      throw new BadRequestException('PROVIDER_PROFILE_NOT_SUBMITTED');
    }
    // Vườn được duyệt là nhận đơn được → phải có sẵn tài khoản nhận tiền (chốt 21/11).
    if (dto.decision === 'APPROVED' && !hasBankInfo(profile)) {
      throw new BadRequestException('PROVIDER_BANK_INFO_REQUIRED');
    }

    profile.verificationStatus = dto.decision;
    // C13: chỉ ghi đè note khi admin thực sự gửi — duyệt không kèm note giữ nguyên lý do cũ.
    if (dto.note !== undefined) {
      profile.verificationNote = dto.note;
    }

    if (profile.account) {
      profile.account.status =
        dto.decision === 'APPROVED' ? 'ACTIVE' : 'PENDING';
      await this.accountRepo.save(profile.account);
    }

    const saved = await this.profileRepo.save(profile);
    await this.notifications?.sendSafe({
      accountId: profile.accountId,
      type: 'PROVIDER_VERIFIED',
      title:
        dto.decision === 'APPROVED'
          ? 'Hồ sơ nhà vườn đã được duyệt'
          : 'Hồ sơ nhà vườn bị từ chối',
      body:
        dto.decision === 'APPROVED'
          ? 'Chúc mừng! Hồ sơ nhà vườn của bạn đã được phê duyệt và sẵn sàng nhận đơn.'
          : `Hồ sơ nhà vườn bị từ chối${dto.note ? `: ${dto.note}` : '.'}`,
      refEntity: 'PROVIDER_PROFILE',
      refId: profile.id,
      metadata: {
        providerId: profile.id,
        decision: dto.decision,
        note: dto.note ?? null,
      },
    });
    return this.toProfileView(saved);
  }

  async resetProviderPassword(
    providerIdOrEmail: string,
  ): Promise<{ tempPassword: string }> {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        providerIdOrEmail,
      );
    let profile: ProviderProfile | null = null;

    if (isUuid) {
      profile = await this.profileRepo.findOne({
        where: [{ id: providerIdOrEmail }, { accountId: providerIdOrEmail }],
        relations: { account: true },
      });
    }

    if (!profile) {
      profile = await this.profileRepo
        .createQueryBuilder('p')
        .leftJoinAndSelect('p.account', 'a')
        .where('LOWER(a.email) = :email', {
          email: providerIdOrEmail.trim().toLowerCase(),
        })
        .getOne();
    }

    if (!profile?.account) {
      throw new NotFoundException('PROVIDER_NOT_FOUND');
    }

    const tempPassword =
      Math.random().toString(36).slice(-8) +
      Math.random().toString(36).slice(-4).toUpperCase();
    profile.account.passwordHash = await this.passwords.hash(tempPassword);
    await this.accountRepo.save(profile.account);
    return { tempPassword };
  }

  async deleteProviderForAdmin(
    providerIdOrEmail: string,
  ): Promise<{ success: boolean; message: string }> {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        providerIdOrEmail,
      );
    let profile: ProviderProfile | null = null;

    if (isUuid) {
      profile = await this.profileRepo.findOne({
        where: [{ id: providerIdOrEmail }, { accountId: providerIdOrEmail }],
      });
    }

    if (!profile) {
      profile = await this.profileRepo
        .createQueryBuilder('p')
        .leftJoinAndSelect('p.account', 'a')
        .where('LOWER(a.email) = LOWER(:email)', { email: providerIdOrEmail })
        .getOne();
    }

    if (!profile) {
      throw new NotFoundException('PROVIDER_NOT_FOUND');
    }

    await this.packageRepo.delete({ providerId: profile.id });
    await this.profileRepo.remove(profile);
    await this.accountRepo.delete({ id: profile.accountId });
    return { success: true, message: 'Provider deleted successfully' };
  }

  // Chỉ cần hồ sơ TỒN TẠI (đọc/sửa/xoá gói của chính mình — kể cả khi đang PENDING).
  private async getProfileOrThrow(accountId: string): Promise<ProviderProfile> {
    const profile = await this.profileRepo.findOne({ where: { accountId } });
    if (!profile) {
      throw new NotFoundException('PROFILE_NOT_FOUND');
    }
    return profile;
  }

  // Cần hồ sơ ĐÃ DUYỆT — chỉ dùng cho TẠO gói mới (đưa hàng lên chợ).
  private async getApprovedProfileOrThrow(
    accountId: string,
  ): Promise<ProviderProfile> {
    const profile = await this.getProfileOrThrow(accountId);
    if (profile.verificationStatus !== 'APPROVED') {
      throw new ForbiddenException('PROFILE_NOT_APPROVED');
    }
    return profile;
  }

  // Chỉ chủ sở hữu mới thao tác được gói của mình — providerId phải khớp accountId đang login.
  private async getOwnedPackageOrThrow(
    packageId: string,
    providerId: string,
  ): Promise<ServicePackage> {
    const pkg = await this.packageRepo.findOne({ where: { id: packageId } });
    if (!pkg || pkg.providerId !== providerId) {
      throw new NotFoundException('PACKAGE_NOT_FOUND');
    }
    return pkg;
  }

  // B01: gói luôn gắn vào hồ sơ của CHÍNH account trong token (account_id UNIQUE → tối đa 1 hồ sơ).
  // Trước đây không thấy hồ sơ thì tìm LIKE mờ rồi lấy hồ sơ APPROVED mới nhất của vườn KHÁC
  // → gói bị tạo dưới tên vườn khác. Không có hồ sơ → 404, chưa duyệt → 403, không tạo gói.
  async createPackage(
    accountId: string,
    dto: UpsertPackageDto,
  ): Promise<ServicePackage> {
    const profile = await this.getApprovedProfileOrThrow(accountId);

    this.validateDeclaredValueRange(dto);
    const carePlan = await this.buildCarePlan(dto);

    const created = this.packageRepo.create({
      providerId: profile.id,
      name: dto.name,
      description: dto.description ?? null,
      durationDays: dto.durationDays,
      reportFrequencyDays: dto.reportFrequencyDays,
      maxPlants: dto.maxPlants,
      basePrice: String(dto.basePrice),
      minDeclaredValue: String(dto.minDeclaredValue),
      maxDeclaredValue: String(dto.maxDeclaredValue),
      ...carePlan,
      // Package luôn chờ admin duyệt; chỉ admin được phép bật isActive.
      isActive: false,
      approvalStatus: 'PENDING',
      rejectionReason: null,
    });
    return this.packageRepo.save(created);
  }

  async listMyPackages(accountId: string): Promise<ServicePackage[]> {
    // C10: xem gói của mình không cần APPROVED (vườn đang PENDING vẫn quản lý được gói).
    const profile = await this.getProfileOrThrow(accountId);
    return this.packageRepo.find({
      where: { providerId: profile.id },
      order: { createdAt: 'DESC' },
    });
  }

  // Vườn xem gói của mình kèm lịch dự kiến (xem trước cả khi gói còn chờ duyệt).
  async getMyPackage(
    accountId: string,
    packageId: string,
  ): Promise<ServicePackage & { careCalendar: CareCalendar }> {
    const profile = await this.getProfileOrThrow(accountId);
    const pkg = await this.getOwnedPackageOrThrow(packageId, profile.id);
    return Object.assign(pkg, { careCalendar: expandCareCalendar(pkg) });
  }

  // Public: lịch dự kiến từng ngày của 1 gói đang bán (APPROVED + đang mở). Gói cũ chưa khai → configured=false.
  async getPublicCareCalendar(packageId: string): Promise<CareCalendar> {
    const pkg = await this.packageRepo.findOne({
      where: { id: packageId, isActive: true, approvalStatus: 'APPROVED' },
    });
    if (!pkg) {
      throw new NotFoundException('PACKAGE_NOT_FOUND');
    }
    return expandCareCalendar(pkg);
  }

  async updatePackage(
    accountIdOrId: string,
    packageId: string,
    dto: UpsertPackageDto,
  ): Promise<ServicePackage> {
    // C10: sửa gói của mình không cần APPROVED.
    const profile = await this.getProfileOrThrow(accountIdOrId);
    const pkg = await this.getOwnedPackageOrThrow(packageId, profile.id);
    this.validateDeclaredValueRange(dto);
    // Sửa gói cũ (chưa có lộ trình) cũng phải khai đủ → DTO bắt buộc, ghi đè cả khối.
    const carePlan = await this.buildCarePlan(dto);

    // C15: MERGE — chỉ cập nhật field client gửi; nhất quán với PUT hồ sơ (C1).
    if (dto.name !== undefined) pkg.name = dto.name;
    if (dto.description !== undefined) pkg.description = dto.description;
    if (dto.durationDays !== undefined) pkg.durationDays = dto.durationDays;
    if (dto.reportFrequencyDays !== undefined)
      pkg.reportFrequencyDays = dto.reportFrequencyDays;
    if (dto.maxPlants !== undefined) pkg.maxPlants = dto.maxPlants;
    if (dto.basePrice !== undefined) pkg.basePrice = String(dto.basePrice);
    if (dto.minDeclaredValue !== undefined)
      pkg.minDeclaredValue = String(dto.minDeclaredValue);
    if (dto.maxDeclaredValue !== undefined)
      pkg.maxDeclaredValue = String(dto.maxDeclaredValue);
    Object.assign(pkg, carePlan);
    // Provider không được tự duyệt/kích hoạt package.
    pkg.isActive = false;
    pkg.approvalStatus = 'PENDING';
    pkg.rejectionReason = null;

    return this.packageRepo.save(pkg);
  }

  async deletePackage(accountId: string, packageId: string): Promise<void> {
    // C10: xoá gói của mình không cần APPROVED.
    const profile = await this.getProfileOrThrow(accountId);
    const pkg = await this.getOwnedPackageOrThrow(packageId, profile.id);
    await this.packageRepo.softRemove(pkg);
  }

  async listAllPackagesForAdmin(): Promise<ServicePackage[]> {
    return this.packageRepo.find({
      relations: { provider: true },
      order: { createdAt: 'DESC' },
    });
  }

  // Admin duyệt/từ chối gói (BR-37): duyệt → gói mở bán; từ chối → bắt buộc lý do.
  // Quyết định phải tường minh (decision hoặc isActive cũ), không suy ra từ body rỗng.
  // { decision: APPROVED, isActive: false } = TẠM NGƯNG bán, chỉ hợp lệ với gói đã APPROVED.
  async setPackageActive(
    packageId: string,
    dto: VerifyPackageDto,
  ): Promise<ServicePackage> {
    const { decision, isActive } = dto;
    if (!decision && typeof isActive !== 'boolean') {
      throw new BadRequestException('PACKAGE_DECISION_REQUIRED');
    }
    if (decision === 'REJECTED' && isActive === true) {
      throw new BadRequestException('PACKAGE_DECISION_CONFLICT');
    }
    const suspend = decision === 'APPROVED' && isActive === false;
    const nextDecision = decision ?? (isActive ? 'APPROVED' : 'REJECTED');
    const note = dto.note?.trim() || null;
    if (
      nextDecision === 'REJECTED' &&
      (!note ||
        note.length < REJECTION_REASON_MIN ||
        note.length > REJECTION_REASON_MAX)
    ) {
      throw new BadRequestException('REJECTION_REASON_REQUIRED');
    }

    const pkg = await this.packageRepo.findOne({ where: { id: packageId } });
    if (!pkg) throw new NotFoundException('PACKAGE_NOT_FOUND');
    const wasApproved = pkg.approvalStatus === 'APPROVED';
    // Tạm ngưng phụ thuộc trạng thái hiện tại: gói chưa duyệt thì "duyệt mà không bán" là vô nghĩa.
    if (suspend && !wasApproved) {
      throw new BadRequestException('PACKAGE_DECISION_CONFLICT');
    }
    // Mở bán lại = duyệt gói đang APPROVED mà đang tắt (khác thông báo duyệt lần đầu).
    const resume =
      !suspend && nextDecision === 'APPROVED' && wasApproved && !pkg.isActive;
    const approved = nextDecision === 'APPROVED';
    pkg.approvalStatus = nextDecision;
    pkg.rejectionReason = approved ? null : note;
    pkg.isActive = approved && !suspend;
    const saved = await this.packageRepo.save(pkg);
    const provider = await this.profileRepo.findOne({
      where: { id: saved.providerId },
      select: { id: true, accountId: true },
    });
    if (provider?.accountId) {
      let title: string;
      let body: string;
      if (suspend) {
        title = 'Gói dịch vụ bị tạm ngưng';
        body = `Gói "${saved.name}" đã được Admin tạm ngưng bán.${note ? ` Lý do: ${note}` : ''}`;
      } else if (resume) {
        title = 'Gói dịch vụ đã mở bán lại';
        body = `Gói "${saved.name}" đã được mở bán lại.`;
      } else if (approved) {
        title = 'Gói dịch vụ đã được duyệt';
        body = `Gói dịch vụ "${saved.name}" đã được phê duyệt và đang mở bán.`;
      } else {
        title = 'Gói dịch vụ bị từ chối';
        body = `Gói dịch vụ "${saved.name}" không được duyệt: ${note}`;
      }
      await this.notifications?.sendSafe({
        accountId: provider.accountId,
        type: 'PACKAGE_VERIFIED',
        title,
        body,
        refEntity: 'SERVICE_PACKAGE',
        refId: saved.id,
        metadata: {
          packageId: saved.id,
          decision: nextDecision,
          isActive: saved.isActive,
          suspended: suspend,
          note,
        },
      });
    }
    return saved;
  }

  // Public: khách chỉ xem gói đang bán của provider đã được duyệt.
  async listPublicPackages(
    providerIdOrSlug: string,
  ): Promise<ServicePackage[]> {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        providerIdOrSlug || '',
      );
    let profile: ProviderProfile | null = null;

    if (isUuid) {
      profile = await this.profileRepo.findOne({
        where: [{ id: providerIdOrSlug }, { accountId: providerIdOrSlug }],
      });
    }

    if (!profile && providerIdOrSlug) {
      const kw = providerIdOrSlug.trim().toLowerCase();
      profile = await this.profileRepo
        .createQueryBuilder('p')
        .leftJoinAndSelect('p.account', 'a')
        .where('LOWER(a.email) = :kw', { kw })
        .orWhere('LOWER(a.email) LIKE :kwLike', {
          kwLike: `%${kw.replace(/-/g, '%')}%`,
        })
        .orWhere('LOWER(p.display_name) LIKE :kwLike', {
          kwLike: `%${kw.replace(/-/g, '%')}%`,
        })
        .getOne();
    }

    if (!profile) {
      return [];
    }

    return this.packageRepo.find({
      where: {
        providerId: profile.id,
        isActive: true,
        approvalStatus: 'APPROVED',
      },
      order: { createdAt: 'DESC' },
    });
  }

  // Gói chi tiết: kiểm luật chéo (ngày trong gói, min<max) + đổi mã loại lan sang tên danh mục.
  // Trả đúng 7 cột để gán thẳng vào entity (tạo mới / sửa ghi đè cả khối).
  private async buildCarePlan(
    dto: UpsertPackageDto,
  ): Promise<
    Pick<
      ServicePackage,
      | 'careSchedule'
      | 'inclusions'
      | 'exclusions'
      | 'acceptanceConditions'
      | 'careEnvironment'
      | 'committedMetrics'
      | 'suitableSpecies'
    >
  > {
    const careSchedule = dto.careSchedule.map((task) => ({
      category: task.category,
      everyDays: task.everyDays ?? null,
      startDay: task.startDay,
      detail: task.detail,
    }));
    const careEnvironment = {
      tempMinC: dto.careEnvironment.tempMinC,
      tempMaxC: dto.careEnvironment.tempMaxC,
      humidityMinPct: dto.careEnvironment.humidityMinPct,
      humidityMaxPct: dto.careEnvironment.humidityMaxPct,
      lightMinLux: dto.careEnvironment.lightMinLux,
      lightMaxLux: dto.careEnvironment.lightMaxLux,
    };
    const error = checkCarePlan({
      durationDays: dto.durationDays,
      reportFrequencyDays: dto.reportFrequencyDays,
      careSchedule,
      careEnvironment,
    });
    if (error) {
      throw new BadRequestException(error);
    }
    return {
      careSchedule,
      inclusions: dto.inclusions,
      exclusions: dto.exclusions?.length ? dto.exclusions : null,
      acceptanceConditions: dto.acceptanceConditions,
      careEnvironment,
      committedMetrics: dto.committedMetrics ?? [],
      suitableSpecies: await this.resolveSuitableSpecies(dto),
    };
  }

  // Mã lan phải có trong danh mục và đang dùng; tên lấy từ danh mục (vườn không tự đặt tên cho mã).
  // Tên tự nhập lưu code = null. Không khai gì → null (FE không hiện cảnh báo loại lan).
  private async resolveSuitableSpecies(
    dto: UpsertPackageDto,
  ): Promise<SuitableSpecies[] | null> {
    const codes = dto.suitableSpeciesCodes ?? [];
    const customNames = dto.customSpeciesNames ?? [];
    if (codes.length === 0 && customNames.length === 0) {
      return null;
    }
    let fromCatalog: SuitableSpecies[] = [];
    if (codes.length > 0) {
      const rows = await this.speciesRepo.find({
        where: { code: In(codes), isActive: true },
        select: { code: true, vietnameseName: true },
      });
      const nameByCode = new Map(rows.map((r) => [r.code, r.vietnameseName]));
      if (codes.some((code) => !nameByCode.has(code))) {
        throw new BadRequestException('ORCHID_SPECIES_NOT_FOUND');
      }
      fromCatalog = codes.map((code) => ({
        code,
        name: nameByCode.get(code)!,
      }));
    }
    return [
      ...fromCatalog,
      ...customNames.map((name) => ({ code: null, name })),
    ];
  }

  // basePrice đã chặn >=0 ở DTO; ở đây kiểm quan hệ min<max khi cả 2 cùng có mặt.
  // C9: chặn min>=max — khoảng khai giá phải có ít nhất 1 giá trị hợp lệ ở giữa
  // (orders coi min là cận LOẠI TRỪ; min===max làm khách khai giá kiểu gì cũng 400).
  private validateDeclaredValueRange(dto: UpsertPackageDto): void {
    if (
      dto.minDeclaredValue !== undefined &&
      dto.maxDeclaredValue !== undefined &&
      dto.minDeclaredValue > dto.maxDeclaredValue
    ) {
      throw new BadRequestException('DECLARED_VALUE_RANGE_INVALID');
    }
  }
}
