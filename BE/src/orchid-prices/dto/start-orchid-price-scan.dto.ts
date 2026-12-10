import { IsBoolean, IsDateString, IsInt, IsOptional, Max, Min } from 'class-validator';

export class StartOrchidPriceScanDto {
  @IsOptional()
  @IsDateString()
  asOf?: string;

  @IsOptional()
  @IsBoolean()
  discoverSources?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  discoveryLimitPerSpecies?: number;
}
