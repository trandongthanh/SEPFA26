import { BadRequestException } from '@nestjs/common';
import {
  buildMessagePreview,
  counterpartAccountId,
  resolveParticipantRole,
  validateMessagePayload,
} from './expert-chat.rules';

describe('expert-chat.rules', () => {
  const conv = {
    customerAccountId: 'cus-1',
    providerAccountId: 'prov-1',
  };

  describe('resolveParticipantRole & counterpartAccountId', () => {
    it('trả CUSTOMER cho chủ đơn và đối phương là providerAccountId', () => {
      const role = resolveParticipantRole('cus-1', conv);
      expect(role).toBe('CUSTOMER');
      expect(counterpartAccountId(role!, conv)).toBe('prov-1');
    });

    it('trả PROVIDER cho chuyên gia và đối phương là customerAccountId', () => {
      const role = resolveParticipantRole('prov-1', conv);
      expect(role).toBe('PROVIDER');
      expect(counterpartAccountId(role!, conv)).toBe('cus-1');
    });

    it('trả null cho người ngoài hội thoại', () => {
      expect(resolveParticipantRole('other-1', conv)).toBeNull();
    });
  });

  describe('validateMessagePayload', () => {
    it('TEXT hợp lệ: trim khoảng trắng và xóa attachmentUrl', () => {
      expect(
        validateMessagePayload({
          messageType: 'TEXT',
          content: '  Cây lan bị vàng lá gốc  ',
          attachmentUrl: 'https://ignored.example/x.png',
        }),
      ).toEqual({
        messageType: 'TEXT',
        content: 'Cây lan bị vàng lá gốc',
        attachmentUrl: null,
      });
    });

    it('TEXT rỗng hoặc toàn khoảng trắng → 400 MESSAGE_CONTENT_REQUIRED', () => {
      expect(() =>
        validateMessagePayload({ messageType: 'TEXT', content: '   ' }),
      ).toThrow(new BadRequestException('MESSAGE_CONTENT_REQUIRED'));
    });

    it('nội dung > 2000 ký tự → 400 MESSAGE_CONTENT_TOO_LONG', () => {
      expect(() =>
        validateMessagePayload({
          messageType: 'TEXT',
          content: 'a'.repeat(2001),
        }),
      ).toThrow(new BadRequestException('MESSAGE_CONTENT_TOO_LONG'));
    });

    it('IMAGE thiếu URL → 400 ATTACHMENT_URL_REQUIRED', () => {
      expect(() =>
        validateMessagePayload({ messageType: 'IMAGE', content: 'caption' }),
      ).toThrow(new BadRequestException('ATTACHMENT_URL_REQUIRED'));
    });

    it('IMAGE hợp lệ có hoặc không có chú thích', () => {
      expect(
        validateMessagePayload({
          messageType: 'IMAGE',
          attachmentUrl: 'https://cdn.example/orchid.jpg',
        }),
      ).toEqual({
        messageType: 'IMAGE',
        content: null,
        attachmentUrl: 'https://cdn.example/orchid.jpg',
      });
    });
  });

  describe('buildMessagePreview', () => {
    it('cắt gọn chuỗi dài quá 120 ký tự', () => {
      const longText = 'x'.repeat(150);
      const preview = buildMessagePreview('TEXT', longText);
      expect(preview).toHaveLength(120);
      expect(preview.endsWith('...')).toBe(true);
    });

    it('IMAGE không kèm chữ → "[Hình ảnh]"', () => {
      expect(buildMessagePreview('IMAGE', null)).toBe('[Hình ảnh]');
    });
  });
});
