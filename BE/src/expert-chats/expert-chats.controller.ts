import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { CurrentUserData } from '../auth/types/current-user.type';
import { CreateExpertConversationDto } from './dto/create-expert-conversation.dto';
import {
  ExpertChatUnreadCountResponseDto,
  ExpertConversationListResponseDto,
  ExpertConversationResponseDto,
  ExpertListResponseDto,
  ExpertMessageListResponseDto,
  ExpertMessageResponseDto,
  MarkExpertConversationReadResponseDto,
} from './dto/expert-chat-response.dto';
import { QueryExpertConversationsDto } from './dto/query-expert-conversations.dto';
import { QueryExpertMessagesDto } from './dto/query-expert-messages.dto';
import { QueryExpertsDto } from './dto/query-experts.dto';
import { SendExpertMessageDto } from './dto/send-expert-message.dto';
import { UpdateConversationStatusDto } from './dto/update-conversation-status.dto';
import { ExpertChatsService } from './expert-chats.service';

@ApiTags('expert-chats')
@Controller('expert-chats')
export class ExpertChatsController {
  constructor(private readonly expertChats: ExpertChatsService) {}

  @Public()
  @Get('experts')
  @ApiOperation({
    summary:
      'Danh bạ chuyên gia / nhà vườn đã duyệt cho kênh Hỗ trợ chuyên gia (lọc + phân trang)',
  })
  @ApiResponse({ status: 200, type: ExpertListResponseDto })
  listExperts(@Query() query: QueryExpertsDto): Promise<ExpertListResponseDto> {
    return this.expertChats.listExperts(query);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get('unread-count')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Tổng số tin nhắn hỗ trợ chuyên gia chưa đọc của tài khoản hiện tại',
  })
  @ApiResponse({ status: 200, type: ExpertChatUnreadCountResponseDto })
  getUnreadCount(
    @CurrentUser() user: CurrentUserData,
  ): Promise<ExpertChatUnreadCountResponseDto> {
    return this.expertChats.getUnreadCount(user.accountId);
  }

  @Roles('CUSTOMER')
  @Post('conversations')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Customer bắt đầu (hoặc lấy lại) phòng chat 1-1 với chuyên gia / nhà vườn',
  })
  @ApiResponse({ status: 200, type: ExpertConversationResponseDto })
  @ApiResponse({ status: 400, description: 'CANNOT_CHAT_WITH_SELF' })
  @ApiResponse({ status: 404, description: 'PROVIDER_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'PROVIDER_NOT_AVAILABLE' })
  startOrGetConversation(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: CreateExpertConversationDto,
  ): Promise<ExpertConversationResponseDto> {
    return this.expertChats.startOrGetConversation(user.accountId, dto);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get('conversations')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Danh sách hội thoại Hỗ trợ chuyên gia của Customer / Provider hiện tại',
  })
  @ApiResponse({ status: 200, type: ExpertConversationListResponseDto })
  listConversations(
    @CurrentUser() user: CurrentUserData,
    @Query() query: QueryExpertConversationsDto,
  ): Promise<ExpertConversationListResponseDto> {
    return this.expertChats.listConversations(user.accountId, query);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get('conversations/:conversationId')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Xem chi tiết 1 hội thoại Hỗ trợ chuyên gia (chỉ hai bên tham gia)',
  })
  @ApiResponse({ status: 200, type: ExpertConversationResponseDto })
  @ApiResponse({ status: 404, description: 'CONVERSATION_NOT_FOUND' })
  getConversation(
    @CurrentUser() user: CurrentUserData,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
  ): Promise<ExpertConversationResponseDto> {
    return this.expertChats.getConversation(user.accountId, conversationId);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Get('conversations/:conversationId/messages')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Lịch sử tin nhắn của hội thoại (cursor beforeId, trả thứ tự cũ → mới)',
  })
  @ApiResponse({ status: 200, type: ExpertMessageListResponseDto })
  @ApiResponse({
    status: 404,
    description: 'CONVERSATION_NOT_FOUND | MESSAGE_NOT_FOUND',
  })
  listMessages(
    @CurrentUser() user: CurrentUserData,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
    @Query() query: QueryExpertMessagesDto,
  ): Promise<ExpertMessageListResponseDto> {
    return this.expertChats.listMessages(user.accountId, conversationId, query);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Post('conversations/:conversationId/messages')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Gửi tin nhắn real-time (TEXT / IMAGE) và phát sự kiện expert_chat.message_new qua WebSocket',
  })
  @ApiResponse({ status: 201, type: ExpertMessageResponseDto })
  @ApiResponse({
    status: 400,
    description:
      'MESSAGE_CONTENT_REQUIRED | MESSAGE_CONTENT_TOO_LONG | ATTACHMENT_URL_REQUIRED',
  })
  @ApiResponse({ status: 404, description: 'CONVERSATION_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'RECIPIENT_UNAVAILABLE' })
  sendMessage(
    @CurrentUser() user: CurrentUserData,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
    @Body() dto: SendExpertMessageDto,
  ): Promise<ExpertMessageResponseDto> {
    return this.expertChats.sendMessage(user.accountId, conversationId, dto);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Patch('conversations/:conversationId/read')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Đánh dấu đã đọc các tin nhắn từ đối phương và phát expert_chat.read qua WebSocket',
  })
  @ApiResponse({ status: 200, type: MarkExpertConversationReadResponseDto })
  @ApiResponse({ status: 404, description: 'CONVERSATION_NOT_FOUND' })
  markAsRead(
    @CurrentUser() user: CurrentUserData,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
  ): Promise<MarkExpertConversationReadResponseDto> {
    return this.expertChats.markAsRead(user.accountId, conversationId);
  }

  @Roles('CUSTOMER', 'PROVIDER')
  @Patch('conversations/:conversationId/status')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Đóng hoặc mở lại phiên hỗ trợ chuyên gia (OPEN / CLOSED)',
  })
  @ApiResponse({ status: 200, type: ExpertConversationResponseDto })
  @ApiResponse({ status: 404, description: 'CONVERSATION_NOT_FOUND' })
  updateStatus(
    @CurrentUser() user: CurrentUserData,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
    @Body() dto: UpdateConversationStatusDto,
  ): Promise<ExpertConversationResponseDto> {
    return this.expertChats.updateStatus(user.accountId, conversationId, dto);
  }
}
