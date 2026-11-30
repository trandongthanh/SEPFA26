import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { EkycService } from './ekyc.service';

describe('EkycService error classification (photo vs AI server)', () => {
  let service: EkycService;
  let ekycRepo: {
    findOne: jest.Mock;
    update: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
  };
  let origFetch: typeof global.fetch;

  const sampleFile = {
    buffer: Buffer.from('fake-jpeg-bytes'),
  } as Express.Multer.File;

  beforeEach(() => {
    origFetch = global.fetch;
    ekycRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue(undefined),
      save: jest.fn().mockResolvedValue(undefined),
      create: jest.fn((x) => x),
    };
    const emptyRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const config = {
      get: jest.fn((key: string, def?: string) =>
        key === 'AI_SERVICE_URL' ? 'https://fake-ai.test' : def,
      ),
    } as unknown as ConfigService;

    service = new EkycService(
      ekycRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      config,
    );
  });

  afterEach(() => {
    global.fetch = origFetch;
  });

  it('throws BadRequestException with exact Vietnamese detail (no "AI Service" prefix) on OCR HTTP 400', async () => {
    const vnMsg =
      'Đây là ảnh mặt sau thẻ CCCD. Vui lòng chụp hoặc tải lên ảnh MẶT TRƯỚC thẻ CCCD.';
    global.fetch = jest.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ detail: vnMsg }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof fetch;

    try {
      await service.ocrIdCard('acc-1', [sampleFile]);
      fail('Expected BadRequestException');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as Error).message).toBe(vnMsg);
      expect((err as Error).message).not.toMatch(/AI Service/i);
    }
  });

  it('throws BadRequestException without "AI Service" prefix when OCR returns success=false', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: false, data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof fetch;

    try {
      await service.ocrIdCard('acc-1', [sampleFile]);
      fail('Expected BadRequestException');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as Error).message).not.toMatch(/AI Service/i);
    }
  });

  it('throws ServiceUnavailableException (503) when OCR AI server returns HTTP 500', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      new Response('{"detail":"No CUDA GPUs are available"}', {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof fetch;

    await expect(service.ocrIdCard('acc-1', [sampleFile])).rejects.toThrow(
      new ServiceUnavailableException('EKYC_AI_SERVICE_UNAVAILABLE'),
    );
  });

  it('throws ServiceUnavailableException (503) with EKYC_AI_SERVICE_TIMEOUT on OCR timeout', async () => {
    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    global.fetch = jest.fn().mockRejectedValue(timeoutErr) as unknown as typeof fetch;

    await expect(service.ocrIdCard('acc-1', [sampleFile])).rejects.toThrow(
      new ServiceUnavailableException('EKYC_AI_SERVICE_TIMEOUT'),
    );
  });

  it('throws BadRequestException without "AI Service" prefix and marks REJECTED when face-match rejects selfie', async () => {
    ekycRepo.findOne.mockResolvedValue({
      id: 'ekyc-1',
      status: 'PROCESSING',
      antifraudDetails: {},
    });
    const faceErr =
      'Không phát hiện được khuôn mặt rõ nét trong ảnh selfie. Vui lòng chụp lại rõ mặt và đủ ánh sáng.';
    global.fetch = jest
      .fn()
      // 1st call: anti-fraud selfie liveness
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            overall_passed: true,
            data: { selfie_liveness: { liveness_score: 90, is_live: true } },
            processing_time_ms: 50,
          }),
          { status: 200 },
        ),
      )
      // 2nd call: face-match user image failure
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            data: { error: faceErr },
            processing_time_ms: 100,
          }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch;

    try {
      await service.faceMatch('acc-1', [sampleFile, sampleFile]);
      fail('Expected BadRequestException');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as Error).message).toBe(faceErr);
      expect((err as Error).message).not.toMatch(/AI Service/i);
    }
    expect(ekycRepo.update).toHaveBeenCalledWith(
      'ekyc-1',
      expect.objectContaining({ status: 'REJECTED', rejectionReason: faceErr }),
    );
  });

  it('throws ServiceUnavailableException (503) and does NOT mark REJECTED when face-match AI server returns 500', async () => {
    ekycRepo.findOne.mockResolvedValue({
      id: 'ekyc-1',
      status: 'PROCESSING',
      antifraudDetails: {},
    });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            overall_passed: true,
            data: { selfie_liveness: { liveness_score: 90, is_live: true } },
            processing_time_ms: 50,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response('Internal Server Error', { status: 500 }),
      ) as unknown as typeof fetch;

    await expect(
      service.faceMatch('acc-1', [sampleFile, sampleFile]),
    ).rejects.toThrow(
      new ServiceUnavailableException('EKYC_AI_SERVICE_UNAVAILABLE'),
    );

    const rejectCalls = ekycRepo.update.mock.calls.filter(
      (call) => call[1]?.status === 'REJECTED',
    );
    expect(rejectCalls).toHaveLength(0);
  });
});
