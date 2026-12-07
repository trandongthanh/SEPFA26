import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsModule } from '../accounts/accounts.module';
import { Account } from '../accounts/entities/account.entity';
import { AuthModule } from '../auth/auth.module';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { ExpertConversation } from './entities/expert-conversation.entity';
import { ExpertMessage } from './entities/expert-message.entity';
import { ExpertChatsController } from './expert-chats.controller';
import { ExpertChatsGateway } from './expert-chats.gateway';
import { ExpertChatsService } from './expert-chats.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ExpertConversation,
      ExpertMessage,
      ProviderProfile,
      Account,
    ]),
    AuthModule,
    AccountsModule,
  ],
  controllers: [ExpertChatsController],
  providers: [ExpertChatsService, ExpertChatsGateway],
  exports: [ExpertChatsService],
})
export class ExpertChatsModule {}
