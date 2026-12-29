import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  CARE_LIST_ITEM_MAX,
  CARE_LIST_MAX_ITEMS,
  CARE_SCHEDULE_MAX_TASKS,
  PACKAGE_DURATION_MAX_DAYS,
  COMMITTED_METRICS,
  CUSTOM_SPECIES_MAX,
  CUSTOM_SPECIES_NAME_MAX,
  SUITABLE_SPECIES_CODES_MAX,
  MONITORING_COMMITMENTS,
  type CommittedMetric,
  type MonitoringCommitment,
} from '../care-plan';
import { CareEnvironmentDto } from './care-environment.dto';
import { CareTaskDto } from './care-task.dto';

// Giá/phí đơn vị đồng, số nguyên không âm — dùng chung cho basePrice/declaredValue.
// C11: trần 1_000_000_000_000 (1 nghìn tỷ đồng) — chặn tràn bigint gây lỗi 500.
const MONEY_MAX = Number.MAX_SAFE_INTEGER;
const BASE_PRICE_MIN = 10_000;

// Bỏ khoảng trắng 2 đầu từng dòng chữ trong mảng (gồm / không gồm / điều kiện / tên lan tự nhập).
const toTrimmedList = ({ value }: TransformFnParams): unknown =>
  Array.isArray(value)
    ? (value as unknown[]).map((item) =>
        typeof item === 'string' ? item.trim() : item,
      )
    : value;

export class UpsertPackageDto {
  @ApiProperty({
    example: 'Gói chăm sóc lan 30 ngày',
    minLength: 2,
    maxLength: 255,
  })
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name!: string;

  @ApiPropertyOptional({ example: 'Bao gồm tưới nước, bón phân định kỳ.' })
  @IsString()
  @MinLength(1, { message: 'Mô tả gói dịch vụ không được để trống.' })
  @MaxLength(2000)
  description!: string;

  @ApiProperty({ example: 30, minimum: 1, maximum: PACKAGE_DURATION_MAX_DAYS })
  @IsInt()
  @Min(1)
  @Max(PACKAGE_DURATION_MAX_DAYS)
  durationDays!: number;

  // ≤ số ngày gói: kiểm chéo ở checkCarePlan (REPORT_FREQUENCY_OUT_OF_RANGE).
  @ApiProperty({ example: 7, minimum: 1, maximum: PACKAGE_DURATION_MAX_DAYS })
  @IsInt()
  @Min(1)
  @Max(PACKAGE_DURATION_MAX_DAYS)
  reportFrequencyDays!: number;

  @ApiProperty({ example: 10, minimum: 1 })
  @IsInt()
  @Min(1)
  maxPlants!: number;

  @ApiProperty({ example: 500000, minimum: 0, description: 'Đơn vị: đồng' })
  @IsInt({ message: 'Giá gói phải là số nguyên (VNĐ).' })
  @Min(BASE_PRICE_MIN, { message: 'Giá gói phải từ 10.000 VNĐ trở lên.' })
  @Max(MONEY_MAX, { message: 'Giá gói quá lớn.' })
  basePrice!: number;

  // TẠM nhận để FE cũ (vẫn gửi 2 trường này) không bị 400 vì forbidNonWhitelisted —
  // BE BỎ QUA, không lưu: gói không còn khoảng giá khai (BR-113 không đặt trần).
  // Xoá hẳn 2 trường khi FE đã bỏ gửi.
  @ApiPropertyOptional({
    deprecated: true,
    description: 'Đã bỏ — BE bỏ qua, sẽ xoá',
  })
  @IsOptional()
  @IsInt({ message: 'Giá trị khai báo tối thiểu phải là số nguyên (VNĐ).' })
  @Min(0, { message: 'Giá trị khai báo tối thiểu không được âm.' })
  @Max(MONEY_MAX, { message: 'Giá trị khai báo tối thiểu quá lớn.' })
  minDeclaredValue?: number;

  @ApiPropertyOptional({
    deprecated: true,
    description: 'Đã bỏ — BE bỏ qua, sẽ xoá',
  })
  @IsOptional()
  @IsInt({ message: 'Giá trị khai báo tối đa phải là số nguyên (VNĐ).' })
  @Min(0, { message: 'Giá trị khai báo tối đa không được âm.' })
  @Max(MONEY_MAX, { message: 'Giá trị khai báo tối đa quá lớn.' })
  maxDeclaredValue?: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  // ── Gói chi tiết (mentor 07/12). Gói tạo mới / sửa đều PHẢI khai lộ trình, gồm, điều kiện nhận, môi trường.

  @ApiProperty({
    type: [CareTaskDto],
    minItems: 1,
    maxItems: CARE_SCHEDULE_MAX_TASKS,
    description: 'Lộ trình chăm dạng lịch lặp (1–15 việc)',
    example: [
      {
        category: 'WATERING',
        everyDays: 2,
        startDay: 1,
        detail: 'Sáng sớm, tưới đẫm giá thể, không để đọng nước ở nách lá',
      },
      {
        category: 'FERTILIZING',
        everyDays: 7,
        startDay: 3,
        detail: 'NPK 20-20-20, 1 g pha 1 lít nước, phun lá',
      },
      {
        category: 'SPRAYING',
        everyDays: 14,
        startDay: 7,
        detail: 'Phun thuốc nấm phòng thối nhũn',
      },
      {
        category: 'REPOTTING',
        everyDays: null,
        startDay: 1,
        detail: 'Thay vỏ thông mới nếu giá thể cũ mục',
      },
    ],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CARE_SCHEDULE_MAX_TASKS)
  @ValidateNested({ each: true })
  @Type(() => CareTaskDto)
  careSchedule!: CareTaskDto[];

  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: CARE_LIST_MAX_ITEMS,
    example: [
      'Tưới, bón phân, phun thuốc theo lộ trình',
      'Báo cáo ảnh và chỉ số theo kỳ',
    ],
    description: 'Gói gồm (1–10 dòng, mỗi dòng ≤150 ký tự)',
  })
  @Transform(toTrimmedList)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CARE_LIST_MAX_ITEMS)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(CARE_LIST_ITEM_MAX, { each: true })
  inclusions!: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: CARE_LIST_MAX_ITEMS,
    example: ['Chữa bệnh nặng phát sinh (thuộc dịch vụ thêm)'],
    description: 'Không gồm (tuỳ chọn, ≤10 dòng, mỗi dòng ≤150 ký tự)',
  })
  @IsOptional()
  @Transform(toTrimmedList)
  @IsArray()
  @ArrayMaxSize(CARE_LIST_MAX_ITEMS)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(CARE_LIST_ITEM_MAX, { each: true })
  exclusions?: string[];

  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: CARE_LIST_MAX_ITEMS,
    example: [
      'Cây không thối nhũn, không có rệp sáp lan khắp cây',
      'Chậu có lỗ thoát nước',
    ],
    description: 'Điều kiện nhận cây (1–10 dòng, mỗi dòng ≤150 ký tự)',
  })
  @Transform(toTrimmedList)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CARE_LIST_MAX_ITEMS)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(CARE_LIST_ITEM_MAX, { each: true })
  acceptanceConditions!: string[];

  @ApiProperty({
    type: CareEnvironmentDto,
    description: 'Khoảng môi trường cam kết; báo cáo đo ngoài khoảng sẽ gắn cờ',
  })
  // ValidateNested bỏ qua giá trị undefined → phải chặn thiếu trường riêng (không thì service đọc undefined → 500).
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => CareEnvironmentDto)
  careEnvironment!: CareEnvironmentDto;

  @ApiPropertyOptional({
    enum: COMMITTED_METRICS,
    isArray: true,
    example: ['newRootLengthCm', 'newShootCount'],
    description:
      'Số đo sinh trưởng cam kết đo mỗi báo cáo kỳ (0–7 mục, không trùng)',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(COMMITTED_METRICS, { each: true })
  committedMetrics?: CommittedMetric[];

  @ApiPropertyOptional({
    enum: MONITORING_COMMITMENTS,
    isArray: true,
    example: ['ROOT_PHOTO', 'SUBSTRATE_PHOTO', 'WATER_QUALITY'],
    description:
      'Cam kết giám sát mỗi báo cáo kỳ (0–5 mục, không trùng): ảnh cận lá/thân/rễ/giá thể từng cây, đo pH + EC nước tưới. ' +
      'Sửa gói mà không gửi trường này → ghi [] (bỏ hết cam kết).',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MONITORING_COMMITMENTS.length)
  @IsIn(MONITORING_COMMITMENTS, { each: true })
  monitoringCommitments?: MonitoringCommitment[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: SUITABLE_SPECIES_CODES_MAX,
    example: ['phalaenopsis-hybrid', 'dendrobium-anosmum'],
    description:
      'Mã loại lan phù hợp lấy từ GET /orchid-species (trường code). Phải khai ít nhất 1 loại ở đây hoặc ở customSpeciesNames. Chỉ tham khảo, không chặn khách đặt',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(SUITABLE_SPECIES_CODES_MAX)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  suitableSpeciesCodes?: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: CUSTOM_SPECIES_MAX,
    example: ['Lan kiếm đột biến'],
    description:
      'Loại lan danh mục chưa có, vườn tự nhập (≤10 tên, mỗi tên ≤100 ký tự)',
  })
  @IsOptional()
  @Transform(toTrimmedList)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(CUSTOM_SPECIES_MAX)
  @IsString({ each: true })
  @MinLength(2, { each: true })
  @MaxLength(CUSTOM_SPECIES_NAME_MAX, { each: true })
  customSpeciesNames?: string[];
}
