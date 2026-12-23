import { BadRequestException } from '@nestjs/common';
import {
  GEOGRAPHY_CAPTURED_STATUSES,
  GeographyAnalyticsService,
  summarizeGeography,
} from './geography-analytics.service';

describe('GeographyAnalyticsService', () => {
  const merchantId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  let dataSource: { query: jest.Mock };
  let service: GeographyAnalyticsService;

  beforeEach(() => {
    dataSource = { query: jest.fn().mockResolvedValue([]) };
    service = new GeographyAnalyticsService(dataSource as any);
  });

  it('groups volume and count by stored payer country, with unknown for missing countries', async () => {
    dataSource.query.mockResolvedValue([
      { country: 'NG', currency: 'USDC', count: 3, volume: '300.00' },
      { country: 'unknown', currency: 'USDC', count: 1, volume: '100.00' },
      { country: 'BR', currency: 'USDC', count: 2, volume: '600.00' },
    ]);

    const result = await service.getGeography(merchantId, {
      from: '2026-11-01T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
    });

    expect(result).toEqual({
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
      currency: null,
      countries: [
        {
          country: 'BR',
          currency: 'USDC',
          count: 2,
          volume: '600.00',
          volumeShare: 0.6,
        },
        {
          country: 'NG',
          currency: 'USDC',
          count: 3,
          volume: '300.00',
          volumeShare: 0.3,
        },
        {
          country: 'unknown',
          currency: 'USDC',
          count: 1,
          volume: '100.00',
          volumeShare: 0.1,
        },
      ],
      totals: [{ currency: 'USDC', count: 6, volume: '1000.00' }],
    });

    const [sql, params] = dataSource.query.mock.calls[0];
    // Reads the column stored at creation time; unknown is the fallback label.
    expect(sql).toContain(`COALESCE(NULLIF(p."payerCountry", ''), 'unknown')`);
    expect(sql).not.toContain('p."currency" = $5');
    expect(params).toEqual([
      merchantId,
      GEOGRAPHY_CAPTURED_STATUSES,
      new Date('2026-11-01T00:00:00Z'),
      new Date('2026-12-01T00:00:00Z'),
    ]);
  });

  it('applies the currency filter as a bound parameter', async () => {
    const result = await service.getGeography(merchantId, {
      from: '2026-11-01T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
      currency: 'XLM',
    });

    const [sql, params] = dataSource.query.mock.calls[0];
    expect(sql).toContain('AND p."currency" = $5');
    expect(params[4]).toBe('XLM');
    expect(result.currency).toBe('XLM');
    expect(result.countries).toEqual([]);
    expect(result.totals).toEqual([]);
  });

  it('defaults to the 30 days before now', async () => {
    const before = Date.now();
    const result = await service.getGeography(merchantId, {});
    const from = new Date(result.from).getTime();
    const to = new Date(result.to).getTime();
    expect(to).toBeGreaterThanOrEqual(before);
    expect(to - from).toBe(30 * 24 * 60 * 60 * 1000);
  });

  it('rejects an inverted or oversized range', async () => {
    await expect(
      service.getGeography(merchantId, {
        from: '2026-12-01T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.getGeography(merchantId, {
        from: '2024-01-01T00:00:00Z',
        to: '2026-01-01T00:00:00Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});

describe('summarizeGeography', () => {
  it('never sums volumes across currencies and computes shares per currency', () => {
    const { countries, totals } = summarizeGeography([
      { country: 'NG', currency: 'XLM', count: 1, volume: '50' },
      { country: 'NG', currency: 'USDC', count: 2, volume: '20' },
      { country: 'KE', currency: 'USDC', count: 1, volume: '80' },
    ]);
    expect(countries).toEqual([
      {
        country: 'KE',
        currency: 'USDC',
        count: 1,
        volume: '80.00',
        volumeShare: 0.8,
      },
      {
        country: 'NG',
        currency: 'USDC',
        count: 2,
        volume: '20.00',
        volumeShare: 0.2,
      },
      {
        country: 'NG',
        currency: 'XLM',
        count: 1,
        volume: '50.00',
        volumeShare: 1,
      },
    ]);
    expect(totals).toEqual([
      { currency: 'USDC', count: 3, volume: '100.00' },
      { currency: 'XLM', count: 1, volume: '50.00' },
    ]);
  });

  it('folds null or empty countries into unknown', () => {
    const { countries } = summarizeGeography([
      { country: null, currency: 'USDC', count: 1, volume: '10' },
      { country: '', currency: 'USDC', count: 2, volume: '5' },
    ]);
    expect(countries).toEqual([
      {
        country: 'unknown',
        currency: 'USDC',
        count: 3,
        volume: '15.00',
        volumeShare: 1,
      },
    ]);
  });
});
