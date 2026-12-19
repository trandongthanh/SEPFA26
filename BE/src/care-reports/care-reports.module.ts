import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CareReport } from './entities/care-report.entity';
import { CareReportMiss } from './entities/care-report-miss.entity';
import { CareReportPlant } from './entities/care-report-plant.entity';
import { CareReportEvidence } from './entities/care-report-evidence.entity';
import { CareReportFeedback } from './entities/care-report-feedback.entity';
import { CareReportFeedbackPhoto } from './entities/care-report-feedback-photo.entity';
import { CareReportFeedbackPlant } from './entities/care-report-feedback-plant.entity';
import {
  AdminCareReportFeedbacksController,
  CareReportFeedbacksController,
} from './care-report-feedbacks.controller';
import { CareReportFeedbacksService } from './care-report-feedbacks.service';
import { CareReportsController } from './care-reports.controller';
import { CareReportsService } from './care-reports.service';
import { ReportPhotoVerifierService } from './report-photo-verifier.service';
import { ServiceOrder } from '../orders/entities/service-order.entity';
import { Plant } from '../orders/entities/plant.entity';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';

// Export CareReportFeedbacksService cho OrdersModule: bộ quét hạn (order-deadlines.service.ts) gọi các bước
// nhắc / ghi im lặng của phản ánh. Module này không import OrdersModule → không vòng phụ thuộc.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CareReport,
      CareReportPlant,
      CareReportEvidence,
      CareReportMiss,
      CareReportFeedback,
      CareReportFeedbackPlant,
      CareReportFeedbackPhoto,
      ServiceOrder,
      Plant,
      ProviderProfile,
      CustomerProfile,
    ]),
  ],
  controllers: [
    CareReportsController,
    CareReportFeedbacksController,
    AdminCareReportFeedbacksController,
  ],
  providers: [
    CareReportsService,
    ReportPhotoVerifierService,
    CareReportFeedbacksService,
  ],
  exports: [TypeOrmModule, CareReportFeedbacksService],
})
export class CareReportsModule {}
