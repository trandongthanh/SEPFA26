import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CareReport } from '../care-reports/entities/care-report.entity';
import { CareReportFeedback } from '../care-reports/entities/care-report-feedback.entity';
import { CareReportMiss } from '../care-reports/entities/care-report-miss.entity';
import { ExpertConversation } from '../expert-chats/entities/expert-conversation.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { AddonProposal } from '../orders/entities/addon-proposal.entity';
import { AgreementSignature } from '../orders/entities/agreement-signature.entity';
import { Dispute } from '../orders/entities/dispute.entity';
import { Handover } from '../orders/entities/handover.entity';
import { ServiceAgreement } from '../orders/entities/service-agreement.entity';
import { ServiceOrder } from '../orders/entities/service-order.entity';
import { Disbursement } from '../payments/entities/disbursement.entity';
import { EscrowLedger } from '../payments/entities/escrow-ledger.entity';
import { PaymentComponent } from '../payments/entities/payment-component.entity';
import { SecurityDeposit } from '../payments/entities/security-deposit.entity';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { ServicePackage } from '../providers/entities/service-package.entity';
import { ProviderDashboardController } from './provider-dashboard.controller';
import { ProviderDashboardService } from './provider-dashboard.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProviderProfile,
      ServicePackage,
      ServiceOrder,
      ServiceAgreement,
      AgreementSignature,
      Handover,
      SecurityDeposit,
      Dispute,
      AddonProposal,
      Disbursement,
      EscrowLedger,
      PaymentComponent,
      CareReport,
      CareReportMiss,
      CareReportFeedback,
      ExpertConversation,
      Notification,
    ]),
  ],
  controllers: [ProviderDashboardController],
  providers: [ProviderDashboardService],
})
export class ProviderDashboardModule {}
