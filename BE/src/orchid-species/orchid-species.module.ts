import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrchidSpecies } from './entities/orchid-species.entity';
import { OrchidSpeciesController } from './orchid-species.controller';
import { OrchidSpeciesService } from './orchid-species.service';

@Module({
  imports: [TypeOrmModule.forFeature([OrchidSpecies])],
  controllers: [OrchidSpeciesController],
  providers: [OrchidSpeciesService],
})
export class OrchidSpeciesModule {}
