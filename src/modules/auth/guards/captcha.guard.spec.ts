import { Test, TestingModule } from '@nestjs/testing';
import { ExecutionContext, BadRequestException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CaptchaGuard, SKIP_CAPTCHA_KEY } from './captcha.guard';
import { CaptchaService } from '../captcha.service';

describe('CaptchaGuard', () => {
  let guard: CaptchaGuard;
  let captchaService: CaptchaService;
  let reflector: Reflector;

  const mockCaptchaService = {
    isEnabled: jest.fn(),
    validateOrThrow: jest.fn(),
  };

  const mockReflector = {
    getAllAndOverride: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CaptchaGuard,
        {
          provide: CaptchaService,
          useValue: mockCaptchaService,
        },
        {
          provide: Reflector,
          useValue: mockReflector,
        },
      ],
    }).compile();

    guard = module.get<CaptchaGuard>(CaptchaGuard);
    captchaService = module.get<CaptchaService>(CaptchaService);
    reflector = module.get<Reflector>(Reflector);
  });

  const createMockExecutionContext = (
    body: any = {},
    headers: any = {},
    ip?: string,
  ): ExecutionContext => {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          body,
          headers,
          ip,
          socket: { remoteAddress: '127.0.0.1' },
        }),
      }),
      getHandler: jest.fn(),
      getClass: jest.fn(),
    } as any;
  };

  describe('canActivate', () => {
    it('should allow request when skipCaptcha decorator is applied', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(true);
      const context = createMockExecutionContext();

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(mockReflector.getAllAndOverride).toHaveBeenCalledWith(
        SKIP_CAPTCHA_KEY,
        expect.any(Array),
      );
      expect(mockCaptchaService.validateOrThrow).not.toHaveBeenCalled();
    });

    it('should allow request when CAPTCHA is disabled', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);
      mockCaptchaService.isEnabled.mockReturnValue(false);
      const context = createMockExecutionContext();

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(mockCaptchaService.isEnabled).toHaveBeenCalled();
      expect(mockCaptchaService.validateOrThrow).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when captchaToken is missing', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);
      mockCaptchaService.isEnabled.mockReturnValue(true);
      const context = createMockExecutionContext({ email: 'test@example.com' });

      await expect(guard.canActivate(context)).rejects.toThrow(
        BadRequestException,
      );
      await expect(guard.canActivate(context)).rejects.toThrow(
        'CAPTCHA token is required',
      );
    });

    it('should throw BadRequestException when captchaToken is not a string', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);
      mockCaptchaService.isEnabled.mockReturnValue(true);
      const context = createMockExecutionContext({
        captchaToken: 123,
      });

      await expect(guard.canActivate(context)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should validate captchaToken successfully', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);
      mockCaptchaService.isEnabled.mockReturnValue(true);
      mockCaptchaService.validateOrThrow.mockResolvedValue(undefined);

      const context = createMockExecutionContext(
        { captchaToken: 'valid-token' },
        {},
        '192.168.1.1',
      );

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(mockCaptchaService.validateOrThrow).toHaveBeenCalledWith(
        'valid-token',
        '192.168.1.1',
      );
    });

    it('should extract IP from X-Forwarded-For header', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);
      mockCaptchaService.isEnabled.mockReturnValue(true);
      mockCaptchaService.validateOrThrow.mockResolvedValue(undefined);

      const context = createMockExecutionContext(
        { captchaToken: 'valid-token' },
        { 'x-forwarded-for': '203.0.113.1, 198.51.100.1' },
      );

      await guard.canActivate(context);

      expect(mockCaptchaService.validateOrThrow).toHaveBeenCalledWith(
        'valid-token',
        '203.0.113.1',
      );
    });

    it('should handle X-Forwarded-For as array', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);
      mockCaptchaService.isEnabled.mockReturnValue(true);
      mockCaptchaService.validateOrThrow.mockResolvedValue(undefined);

      const context = createMockExecutionContext(
        { captchaToken: 'valid-token' },
        { 'x-forwarded-for': ['203.0.113.1'] },
      );

      await guard.canActivate(context);

      expect(mockCaptchaService.validateOrThrow).toHaveBeenCalledWith(
        'valid-token',
        '203.0.113.1',
      );
    });

    it('should propagate validation errors from CaptchaService', async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);
      mockCaptchaService.isEnabled.mockReturnValue(true);
      mockCaptchaService.validateOrThrow.mockRejectedValue(
        new BadRequestException('CAPTCHA verification failed'),
      );

      const context = createMockExecutionContext({
        captchaToken: 'invalid-token',
      });

      await expect(guard.canActivate(context)).rejects.toThrow(
        'CAPTCHA verification failed',
      );
    });
  });
});
