import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrchidPriceReport } from './entities/orchid-price-report.entity';
import { OrchidPriceSource } from './entities/orchid-price-source.entity';
import { OrchidPricesController, PublicOrchidPricesController } from './orchid-prices.controller';
import { OrchidPricesService } from './orchid-prices.service';

@Module({
  imports: [TypeOrmModule.forFeature([OrchidPriceReport, OrchidPriceSource])],
  controllers: [OrchidPricesController, PublicOrchidPricesController],
  providers: [OrchidPricesService],
  exports: [OrchidPricesService],
})
export class OrchidPricesModule {}
