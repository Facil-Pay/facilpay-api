import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { BadRequestException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { CaptchaService } from './captcha.service';
import { AppLogger } from '../logger/logger.service';

describe('CaptchaService', () => {
  let service: CaptchaService;
  let httpService: HttpService;
  let configService: ConfigService;

  const mockLogger = {
    child: jest.fn().mockReturnThis(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };

  const mockHttpService = {
    post: jest.fn(),
  };

  const mockConfigService = {
    get: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CaptchaService,
        {
          provide: HttpService,
          useValue: mockHttpService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: AppLogger,
          useValue: mockLogger,
        },
      ],
    }).compile();

    service = module.get<CaptchaService>(CaptchaService);
    httpService = module.get<HttpService>(HttpService);
    configService = module.get<ConfigService>(ConfigService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('verifyToken', () => {
    it('should return success when CAPTCHA is disabled', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'false';
        return defaultValue;
      });

      const result = await service.verifyToken('test-token');

      expect(result.success).toBe(true);
      expect(result.score).toBe(1.0);
    });

    it('should return success when no secret key is configured', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return '';
        return defaultValue;
      });

      const result = await service.verifyToken('test-token');

      expect(result.success).toBe(true);
      expect(mockLogger.warn).toHaveBeenCalled();
    });

    it('should throw BadRequestException for invalid token', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        return defaultValue;
      });

      await expect(service.verifyToken('')).rejects.toThrow(BadRequestException);
      await expect(service.verifyToken(null as any)).rejects.toThrow(BadRequestException);
    });

    it('should verify token successfully with Google API', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        if (key === 'RECAPTCHA_MIN_SCORE') return 0.5;
        return defaultValue;
      });

      const mockResponse = {
        data: {
          success: true,
          score: 0.9,
          action: 'login',
          challenge_ts: '2026-12-22T10:00:00Z',
          hostname: 'example.com',
        },
      };

      mockHttpService.post.mockReturnValue(of(mockResponse));

      const result = await service.verifyToken('valid-token', '192.168.1.1');

      expect(result.success).toBe(true);
      expect(result.score).toBe(0.9);
      expect(mockHttpService.post).toHaveBeenCalledWith(
        'https://www.google.com/recaptcha/api/siteverify',
        expect.any(String),
        expect.objectContaining({
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
    });

    it('should fail when score is below threshold', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        if (key === 'RECAPTCHA_MIN_SCORE') return 0.5;
        return defaultValue;
      });

      const mockResponse = {
        data: {
          success: true,
          score: 0.3,
          action: 'login',
        },
      };

      mockHttpService.post.mockReturnValue(of(mockResponse));

      const result = await service.verifyToken('low-score-token');

      expect(result.success).toBe(false);
      expect(result.score).toBe(0.3);
    });

    it('should fail when Google API returns error', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        return defaultValue;
      });

      const mockResponse = {
        data: {
          success: false,
          'error-codes': ['invalid-input-response'],
        },
      };

      mockHttpService.post.mockReturnValue(of(mockResponse));

      const result = await service.verifyToken('invalid-token');

      expect(result.success).toBe(false);
      expect(result['error-codes']).toContain('invalid-input-response');
    });

    it('should fail open on network error when RECAPTCHA_FAIL_OPEN is true', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        if (key === 'RECAPTCHA_FAIL_OPEN') return 'true';
        return defaultValue;
      });

      mockHttpService.post.mockReturnValue(
        throwError(() => new Error('Network error')),
      );

      const result = await service.verifyToken('test-token');

      expect(result.success).toBe(true);
      expect(mockLogger.error).toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('fail-open'),
      );
    });

    it('should throw exception on network error when RECAPTCHA_FAIL_OPEN is false', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        if (key === 'RECAPTCHA_FAIL_OPEN') return 'false';
        return defaultValue;
      });

      mockHttpService.post.mockReturnValue(
        throwError(() => new Error('Network error')),
      );

      await expect(service.verifyToken('test-token')).rejects.toThrow(
        'CAPTCHA verification service unavailable',
      );
    });
  });

  describe('validateOrThrow', () => {
    it('should not throw when verification succeeds', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'false';
        return defaultValue;
      });

      await expect(service.validateOrThrow('test-token')).resolves.not.toThrow();
    });

    it('should throw BadRequestException when verification fails', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        return defaultValue;
      });

      const mockResponse = {
        data: {
          success: false,
          'error-codes': ['invalid-input-response'],
        },
      };

      mockHttpService.post.mockReturnValue(of(mockResponse));

      await expect(service.validateOrThrow('invalid-token')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('isEnabled', () => {
    it('should return false when CAPTCHA is disabled', () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'false';
        return defaultValue;
      });

      expect(service.isEnabled()).toBe(false);
    });

    it('should return false when no secret key is configured', () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return '';
        return defaultValue;
      });

      expect(service.isEnabled()).toBe(false);
    });

    it('should return true when enabled and configured', () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'RECAPTCHA_ENABLED') return 'true';
        if (key === 'RECAPTCHA_SECRET_KEY') return 'secret-key';
        return defaultValue;
      });

      expect(service.isEnabled()).toBe(true);
    });
  });
});
