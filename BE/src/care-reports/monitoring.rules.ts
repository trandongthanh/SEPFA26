import { createHmac } from 'node:crypto';
import {
  COMMITMENT_EVIDENCE_TYPE,
  MONITORING_COMMITMENTS,
  type MonitoringCommitment,
} from '../providers/care-plan';

// Luật giám sát cây (đợt 1, chốt 13/12) — hàm thuần, service gọi khi nộp / đọc báo cáo kỳ.
// Chỉ áp cho đơn có bản chụp gói kèm khoá monitoringCommitments (hasMonitoringRules); đơn cũ giữ luật cũ.

export interface CommitmentGap {
  item: MonitoringCommitment;
  // null = mục cả báo cáo (WATER_QUALITY).
  plantId: string | null;
  plantName: string | null;
  // PACKAGE = gói cam kết; RISK_FLAG = cây gắn cờ rủi ro lúc nhận → ảnh cận bộ phận đã ghi (17/12/2026).
  source: 'PACKAGE' | 'RISK_FLAG';
}

// Bộ phận ghi trên cờ rủi ro → mục ảnh cận tương ứng (cùng loại ảnh với cam kết của gói).
export const RISK_PART_COMMITMENT: Record<string, MonitoringCommitment> = {
  LEAF: 'LEAF_PHOTO',
  STEM: 'STEM_PHOTO',
  ROOT: 'ROOT_PHOTO',
};

export interface CommitmentReportInput {
  waterPh?: number | null;
  waterEc?: number | null;
  plants: { plantId: string; photos: { evidenceType: string }[] }[];
}

/**
 * Mục cam kết còn thiếu trong báo cáo. Thứ tự cố định: mục theo hằng MONITORING_COMMITMENTS,
 * trong mỗi mục ảnh thì theo thứ tự cây đang chăm. Chỉ đòi cây đang chăm (cây bị từ chối lúc nhận không đòi);
 * cây đang chăm mà vắng trong báo cáo = không có ảnh. pH / EC = 0 hợp lệ (nước RO), chỉ thiếu khi null/undefined.
 * Vd cam kết [ROOT_PHOTO], cây A có ảnh rễ, cây B chỉ có toàn cảnh → [{ ROOT_PHOTO, B, PACKAGE }].
 * Cây gắn cờ [LEAF] mà gói không cam kết ảnh lá, báo cáo thiếu ảnh lá → thêm { LEAF_PHOTO, cây, RISK_FLAG }.
 */
export function findCommitmentGaps(
  commitments: readonly MonitoringCommitment[],
  inCarePlants: {
    id: string;
    name: string;
    // Bộ phận ghi trên cờ rủi ro lúc nhận (LEAF / STEM / ROOT); không gắn cờ = [] / không có.
    riskParts?: readonly string[] | null;
  }[],
  report: CommitmentReportInput,
): CommitmentGap[] {
  const picked = new Set<string>(commitments);
  const typesByPlant = new Map<string, Set<string>>();
  for (const plant of report.plants) {
    const types = typesByPlant.get(plant.plantId) ?? new Set<string>();
    for (const photo of plant.photos) {
      types.add(photo.evidenceType);
    }
    typesByPlant.set(plant.plantId, types);
  }

  const gaps: CommitmentGap[] = [];
  for (const item of MONITORING_COMMITMENTS) {
    if (!picked.has(item)) {
      continue;
    }
    const evidenceType = COMMITMENT_EVIDENCE_TYPE[item];
    if (evidenceType) {
      for (const plant of inCarePlants) {
        if (!typesByPlant.get(plant.id)?.has(evidenceType)) {
          gaps.push({
            item,
            plantId: plant.id,
            plantName: plant.name,
            source: 'PACKAGE',
          });
        }
      }
      continue;
    }
    // WATER_QUALITY
    if (
      report.waterPh === null ||
      report.waterPh === undefined ||
      report.waterEc === null ||
      report.waterEc === undefined
    ) {
      gaps.push({ item, plantId: null, plantName: null, source: 'PACKAGE' });
    }
  }
  // Cây gắn cờ: ảnh cận bộ phận đã ghi bắt buộc mỗi kỳ dù gói không cam kết. Gói đã cam kết cùng mục thì
  // dòng PACKAGE ở trên đã đủ → không báo trùng. Thứ tự: theo cây, trong cây theo LEAF → STEM → ROOT.
  for (const plant of inCarePlants) {
    const parts = new Set(plant.riskParts ?? []);
    for (const part of Object.keys(RISK_PART_COMMITMENT)) {
      const item = RISK_PART_COMMITMENT[part];
      if (!parts.has(part) || picked.has(item)) {
        continue;
      }
      if (!typesByPlant.get(plant.id)?.has(part)) {
        gaps.push({
          item,
          plantId: plant.id,
          plantName: plant.name,
          source: 'RISK_FLAG',
        });
      }
    }
  }
  return gaps;
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * public_id của ảnh trên Cloudinary của sàn, hoặc null nếu link không đúng dạng ảnh đã upload qua sàn.
 * Dạng nhận: https://res.cloudinary.com/<cloud>/image/upload/[v<số>/]<publicId>.<jpg|jpeg|png|webp>
 * (đuôi không phân biệt hoa thường). Có query, fragment, transformation (dấu phẩy) → null.
 * Vd .../lancare/image/upload/v1765600000/lancare-hub/provider-documents/abc123.jpg → lancare-hub/provider-documents/abc123.
 * Dùng làm KHOÁ so trùng: đổi version / đổi đuôi vẫn ra cùng khoá.
 */
export function parseCloudinaryPublicId(
  url: string,
  cloudName: string,
): string | null {
  // Chỉ đuôi được viết hoa; host, cloud, version (`v` thường — `V123/` là thư mục, CDN trả 404) phân biệt hoa thường.
  const pattern = new RegExp(
    `^https://res\\.cloudinary\\.com/${escapeRegExp(cloudName)}/image/upload/(?:v\\d+/)?([A-Za-z0-9_\\-/]+)\\.(?:[jJ][pP][eE]?[gG]|[pP][nN][gG]|[wW][eE][bB][pP])$`,
  );
  const match = pattern.exec(url);
  return match ? match[1] : null;
}

/** Khoá xuất hiện ≥ 2 lần, theo thứ tự lần đầu xuất hiện, mỗi khoá 1 lần. */
export function findDuplicatePhotoKeys(keys: string[]): string[] {
  const counts = new Map<string, number>();
  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([key]) => key);
}

/** Ảnh tải lên TRƯỚC lúc mở cửa sổ kỳ (so nghiêm: đúng bằng mốc là hợp lệ), theo thứ tự Map. */
export function photosUploadedBefore(
  uploadedAt: Map<string, Date>,
  windowOpenAt: Date,
): string[] {
  return [...uploadedAt.entries()]
    .filter(([, at]) => at.getTime() < windowOpenAt.getTime())
    .map(([key]) => key);
}

/**
 * Mã kỳ 4 số vườn viết lên giấy cạnh thẻ chậu khi chụp ảnh kỳ đó — chỉ lộ khi kỳ đã mở,
 * nên ảnh có mã đúng là ảnh chụp trong kỳ. Không cần bảng: HMAC(khoá bí mật, "<orderId>:<kỳ>").
 */
export function periodCode(
  secret: string,
  orderId: string,
  periodIndex: number,
): string {
  const value =
    createHmac('sha256', secret)
      .update(`${orderId}:${periodIndex}`)
      .digest()
      .readUInt32BE(0) % 10_000;
  return String(value).padStart(4, '0');
}

// Khoá dev cố định khi không đặt MONITORING_CODE_SECRET (production bắt buộc đặt — env.validation.ts).
const DEV_MONITORING_CODE_SECRET = 'lancare-dev-monitoring-code-secret';

/** Khoá ký mã kỳ: chuỗi rỗng / toàn khoảng trắng coi như không đặt (không ký HMAC bằng khoá rỗng). */
export function monitoringSecret(raw?: string | null): string {
  return raw?.trim() || DEV_MONITORING_CODE_SECRET;
}
