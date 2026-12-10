import { IsBoolean, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';

export class UpsertOrchidPriceSourceDto {
  @IsString()
  @MaxLength(255)
  name!: string;

  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  sourceType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  priceScope?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  defaultSpecies?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
