import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { HttpCacheInterceptor } from './http-cache.interceptor';
import { CacheService } from '../../modules/cache/cache.service';
import { CACHE_TTL_KEY, CACHE_PREFIX_KEY } from '../decorators/http-cache.decorator';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeContext(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  handlerMeta: { ttl?: number; prefix?: string } = {},
): ExecutionContext {
  const mockRequest = {
    method,
    url,
    headers: { host: 'localhost', ...headers },
  };
  const mockResponse = {
    setHeader: jest.fn(),
  };

  const reflector = {
    getAllAndOverride: jest.fn((key: string) => {
      if (key === CACHE_TTL_KEY) return handlerMeta.ttl;
      if (key === CACHE_PREFIX_KEY) return handlerMeta.prefix;
      return undefined;
    }),
  };

  return {
    getHandler: jest.fn(),
    getClass: jest.fn(),
    switchToHttp: () => ({
      getRequest: () => mockRequest,
      getResponse: () => mockResponse,
    }),
    reflector,
  } as unknown as ExecutionContext;
}

function makeCallHandler(body: unknown) {
  return { handle: () => of(body) };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HttpCacheInterceptor', () => {
  let interceptor: HttpCacheInterceptor;
  let cacheService: jest.Mocked<CacheService>;
  let reflector: Reflector;

  beforeEach(() => {
    cacheService = {
      get: jest.fn(),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
      delByPattern: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<CacheService>;

    reflector = {
      getAllAndOverride: jest.fn(),
    } as unknown as Reflector;

    interceptor = new HttpCacheInterceptor(reflector, cacheService);
  });

  describe('cache bypass conditions', () => {
    it('passes through when no @HttpCache metadata is present', async () => {
      (reflector.getAllAndOverride as jest.Mock).mockReturnValue(undefined);
      const ctx = makeContext('GET', '/v1/test');
      const handler = makeCallHandler({ data: 'value' });

      const obs = await interceptor.intercept(ctx, handler);
      const result = await new Promise((resolve) => obs.subscribe({ next: resolve }));

      expect(result).toEqual({ data: 'value' });
      expect(cacheService.get).not.toHaveBeenCalled();
    });

    it('passes through non-GET requests even when @HttpCache is set', async () => {
      (reflector.getAllAndOverride as jest.Mock).mockImplementation((key: string) => {
        if (key === CACHE_TTL_KEY) return 300;
        if (key === CACHE_PREFIX_KEY) return 'currencies';
        return undefined;
      });
      const ctx = makeContext('POST', '/v1/currencies');
      const handler = makeCallHandler({ currencies: [] });

      const obs = await interceptor.intercept(ctx, handler);
      const result = await new Promise((resolve) => obs.subscribe({ next: resolve }));

      expect(result).toEqual({ currencies: [] });
      expect(cacheService.get).not.toHaveBeenCalled();
    });

    it('is a no-op when CacheService is not injected', async () => {
      const noCache = new HttpCacheInterceptor(reflector, undefined as any);
      (reflector.getAllAndOverride as jest.Mock).mockReturnValue(300);
      const ctx = makeContext('GET', '/v1/currencies');
      const handler = makeCallHandler({ currencies: [] });

      const obs = await noCache.intercept(ctx, handler);
      const result = await new Promise((resolve) => obs.subscribe({ next: resolve }));

      expect(result).toEqual({ currencies: [] });
    });
  });

  describe('cache HIT path', () => {
    it('returns the cached body and sets Cache-Control and X-Cache: HIT', async () => {
      (reflector.getAllAndOverride as jest.Mock).mockImplementation((key: string) => {
        if (key === CACHE_TTL_KEY) return 300;
        if (key === CACHE_PREFIX_KEY) return 'currencies';
        return undefined;
      });
      cacheService.get.mockResolvedValue(JSON.stringify({ currencies: ['USD'] }));

      const ctx = makeContext('GET', '/v1/currencies', {}, { ttl: 300, prefix: 'currencies' });
      const mockResponse = (ctx.switchToHttp().getResponse() as any);
      const handler = makeCallHandler({ currencies: ['EUR'] }); // should not reach handler

      const obs = await interceptor.intercept(ctx, handler);
      const result = await new Promise((resolve) => obs.subscribe({ next: resolve }));

      expect(result).toEqual({ currencies: ['USD'] });
      expect(mockResponse.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=300');
      expect(mockResponse.setHeader).toHaveBeenCalledWith('X-Cache', 'HIT');
      expect(cacheService.set).not.toHaveBeenCalled();
    });
  });

  describe('cache MISS path', () => {
    it('stores the response and sets Cache-Control and X-Cache: MISS', async () => {
      (reflector.getAllAndOverride as jest.Mock).mockImplementation((key: string) => {
        if (key === CACHE_TTL_KEY) return 300;
        if (key === CACHE_PREFIX_KEY) return 'currencies';
        return undefined;
      });
      cacheService.get.mockResolvedValue(null);

      const body = { currencies: ['USD'] };
      const ctx = makeContext('GET', '/v1/currencies', {}, { ttl: 300, prefix: 'currencies' });
      const mockResponse = (ctx.switchToHttp().getResponse() as any);
      const handler = makeCallHandler(body);

      const obs = await interceptor.intercept(ctx, handler);
      await new Promise<void>((resolve) => obs.subscribe({ next: () => resolve() }));

      expect(mockResponse.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=300');
      expect(mockResponse.setHeader).toHaveBeenCalledWith('X-Cache', 'MISS');
      expect(cacheService.set).toHaveBeenCalledWith(
        expect.stringContaining('http:currencies:'),
        JSON.stringify(body),
        300,
      );
    });

    it('falls back to database when cache.get throws', async () => {
      (reflector.getAllAndOverride as jest.Mock).mockImplementation((key: string) => {
        if (key === CACHE_TTL_KEY) return 60;
        if (key === CACHE_PREFIX_KEY) return 'branding';
        return undefined;
      });
      cacheService.get.mockRejectedValue(new Error('Redis down'));

      const ctx = makeContext('GET', '/v1/merchants/me/branding');
      const handler = makeCallHandler({ displayName: 'My Store' });

      const obs = await interceptor.intercept(ctx, handler);
      const result = await new Promise((resolve) => obs.subscribe({ next: resolve }));

      expect(result).toEqual({ displayName: 'My Store' });
    });

    it('falls back gracefully when cache.set throws after a miss', async () => {
      (reflector.getAllAndOverride as jest.Mock).mockImplementation((key: string) => {
        if (key === CACHE_TTL_KEY) return 60;
        return undefined;
      });
      cacheService.get.mockResolvedValue(null);
      cacheService.set.mockRejectedValue(new Error('Redis write error'));

      const ctx = makeContext('GET', '/v1/currencies');
      const handler = makeCallHandler({ currencies: [] });

      const obs = await interceptor.intercept(ctx, handler);
      // Should not throw.
      const result = await new Promise((resolve) => obs.subscribe({ next: resolve }));
      expect(result).toEqual({ currencies: [] });
    });
  });

  describe('cache key normalisation', () => {
    it('sorts query parameters so order does not affect the key', async () => {
      (reflector.getAllAndOverride as jest.Mock).mockImplementation((key: string) => {
        if (key === CACHE_TTL_KEY) return 60;
        if (key === CACHE_PREFIX_KEY) return 'pl';
        return undefined;
      });
      cacheService.get.mockResolvedValue(null);

      const ctx1 = makeContext('GET', '/v1/payment-links/token?b=2&a=1');
      const ctx2 = makeContext('GET', '/v1/payment-links/token?a=1&b=2');

      await interceptor.intercept(ctx1, makeCallHandler({}));
      await interceptor.intercept(ctx2, makeCallHandler({}));

      const [key1] = cacheService.get.mock.calls[0];
      const [key2] = cacheService.get.mock.calls[1];
      expect(key1).toBe(key2);
    });
  });
});
