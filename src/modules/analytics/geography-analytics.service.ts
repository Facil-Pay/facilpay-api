import { BadRequestException, Injectable } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { PaymentStatus } from '../payments/payment.entity';
import { UNKNOWN_COUNTRY } from '../merchants/country-code';
import { GetGeographyAnalyticsDto } from './dto/get-geography-analytics.dto';

const DEFAULT_RANGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

/** Payments whose funds were captured; refunds do not remove a payment from volume. */
export const GEOGRAPHY_CAPTURED_STATUSES = [
  PaymentStatus.COMPLETED,
  PaymentStatus.PARTIALLY_REFUNDED,
  PaymentStatus.REFUNDED,
];

export class GeographyCountryRow {
  @ApiProperty({
    example: 'NG',
    description:
      'ISO 3166-1 alpha-2 payer country, or `unknown` when it could not be resolved.',
  })
  country: string;

  @ApiProperty({ example: 'USDC' })
  currency: string;

  @ApiProperty({
    example: 42,
    description: 'Captured payments from this country.',
  })
  count: number;

  @ApiProperty({
    example: '1250.00',
    description: 'Sum of captured payment amounts.',
  })
  volume: string;

  @ApiProperty({
    example: 0.3125,
    description: "This country's share of the currency's total volume (0-1).",
  })
  volumeShare: number;
}

export class GeographyCurrencyTotal {
  @ApiProperty({ example: 'USDC' })
  currency: string;

  @ApiProperty({ example: 120 })
  count: number;

  @ApiProperty({ example: '4000.00' })
  volume: string;
}

export class GeographyAnalyticsResult {
  @ApiProperty({ example: '2026-03-01T00:00:00.000Z' })
  from: string;

  @ApiProperty({ example: '2026-04-01T00:00:00.000Z' })
  to: string;

  @ApiProperty({ example: 'USDC', nullable: true, type: String })
  currency: string | null;

  @ApiProperty({
    type: [GeographyCountryRow],
    description:
      'One row per payer country and currency, sorted by currency, then volume (highest first). Volumes in different currencies are never summed together.',
  })
  countries: GeographyCountryRow[];

  @ApiProperty({ type: [GeographyCurrencyTotal] })
  totals: GeographyCurrencyTotal[];
}

export interface CountryQueryRow {
  country: string | null;
  currency: string;
  count: number | string;
  volume: string | null;
}

@Injectable()
export class GeographyAnalyticsService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Groups captured payment volume and count by the payer country stored on
   * each payment at creation time. Countries are never looked up again here.
   */
  async getGeography(
    merchantId: string,
    dto: GetGeographyAnalyticsDto,
  ): Promise<GeographyAnalyticsResult> {
    const to = dto.to ? new Date(dto.to) : new Date();
    const from = dto.from
      ? new Date(dto.from)
      : new Date(to.getTime() - DEFAULT_RANGE_MS);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw new BadRequestException('`from` and `to` must be valid dates');
    }
    if (from >= to) {
      throw new BadRequestException('`from` must be before `to`');
    }
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      throw new BadRequestException('Range must not exceed 366 days');
    }
    const currency = dto.currency ?? null;

    const params: unknown[] = [
      merchantId,
      GEOGRAPHY_CAPTURED_STATUSES,
      from,
      to,
    ];
    if (currency) params.push(currency);

    // "createdAt" is a UTC timestamp without zone, as elsewhere in analytics.
    const rows: CountryQueryRow[] = await this.dataSource.query(
      `SELECT COALESCE(NULLIF(p."payerCountry", ''), '${UNKNOWN_COUNTRY}') AS country,
              p."currency" AS currency,
              COUNT(*)::int AS count,
              COALESCE(SUM(p."amount"), 0)::text AS volume
         FROM "payments" p
        WHERE p."merchantId" = $1
          AND p."status" = ANY($2)
          AND p."createdAt" >= ($3::timestamptz AT TIME ZONE 'UTC')
          AND p."createdAt" < ($4::timestamptz AT TIME ZONE 'UTC')
          ${currency ? 'AND p."currency" = $5' : ''}
        GROUP BY 1, 2`,
      params,
    );

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      currency,
      ...summarizeGeography(rows),
    };
  }
}

/** Pure aggregation of per-country rows; exported for unit tests. */
export function summarizeGeography(rows: CountryQueryRow[]): {
  countries: GeographyCountryRow[];
  totals: GeographyCurrencyTotal[];
} {
  // Merge rows that normalise to the same country (e.g. NULL and '' both become unknown).
  const merged = new Map<
    string,
    { country: string; currency: string; count: number; volume: number }
  >();
  for (const row of rows) {
    const country = row.country ? row.country : UNKNOWN_COUNTRY;
    const key = `${row.currency}\u0000${country}`;
    const entry = merged.get(key) ?? {
      country,
      currency: row.currency,
      count: 0,
      volume: 0,
    };
    entry.count += Number(row.count) || 0;
    entry.volume += Number(row.volume) || 0;
    merged.set(key, entry);
  }

  const totalsByCurrency = new Map<string, { count: number; volume: number }>();
  for (const entry of merged.values()) {
    const total = totalsByCurrency.get(entry.currency) ?? {
      count: 0,
      volume: 0,
    };
    total.count += entry.count;
    total.volume += entry.volume;
    totalsByCurrency.set(entry.currency, total);
  }

  const countries = [...merged.values()]
    .sort(
      (a, b) =>
        a.currency.localeCompare(b.currency) ||
        b.volume - a.volume ||
        b.count - a.count ||
        a.country.localeCompare(b.country),
    )
    .map((entry) => {
      const currencyVolume = totalsByCurrency.get(entry.currency)?.volume ?? 0;
      return {
        country: entry.country,
        currency: entry.currency,
        count: entry.count,
        volume: entry.volume.toFixed(2),
        volumeShare:
          currencyVolume > 0
            ? Number((entry.volume / currencyVolume).toFixed(4))
            : 0,
      };
    });

  const totals = [...totalsByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, total]) => ({
      currency,
      count: total.count,
      volume: total.volume.toFixed(2),
    }));

  return { countries, totals };
}
