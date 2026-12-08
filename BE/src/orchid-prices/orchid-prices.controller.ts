import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { CurrentUserData } from '../auth/types/current-user.type';
import { OrchidPricesService } from './orchid-prices.service';
import { StartOrchidPriceScanDto } from './dto/start-orchid-price-scan.dto';
import { OrchidPriceDecisionDto } from './dto/orchid-price-decision.dto';
import { UpsertOrchidPriceSourceDto } from './dto/upsert-orchid-price-source.dto';

@ApiTags('orchid-prices')
@ApiBearerAuth()
@Controller('admin/orchid-price')
export class OrchidPricesController {
  constructor(private readonly service: OrchidPricesService) {}

  @Roles('ADMIN')
  @Post('reports/scans')
  startScan(@CurrentUser() user: CurrentUserData, @Body() dto: StartOrchidPriceScanDto) { return this.service.startScan(user.accountId, dto); }

  @Roles('ADMIN')
  @Get('reports')
  listReports() { return this.service.listReports(); }

  @Roles('ADMIN')
  @Get('reports/:id')
  getReport(@Param('id', ParseUUIDPipe) id: string) { return this.service.getReport(id); }

  @Roles('ADMIN')
  @Post('reports/:id/decision')
  decide(@CurrentUser() user: CurrentUserData, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OrchidPriceDecisionDto) { return this.service.decide(user.accountId, id, dto); }

  @Roles('ADMIN')
  @Get('sources')
  listSources() { return this.service.listSources(); }

  @Roles('ADMIN')
  @Post('sources')
  createSource(@CurrentUser() user: CurrentUserData, @Body() dto: UpsertOrchidPriceSourceDto) { return this.service.createSource(user.accountId, dto); }

  @Roles('ADMIN')
  @Patch('sources/:id')
  updateSource(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpsertOrchidPriceSourceDto) { return this.service.updateSource(id, dto); }

  @Roles('ADMIN')
  @Delete('sources/:id')
  deleteSource(@Param('id', ParseUUIDPipe) id: string) { return this.service.deleteSource(id); }
}

@ApiTags('orchid-prices')
@Controller('orchid-prices')
export class PublicOrchidPricesController {
  constructor(private readonly service: OrchidPricesService) {}

  @Get('current')
  @Public()
  getCurrentApproved() { return this.service.getCurrentApproved(); }
}
