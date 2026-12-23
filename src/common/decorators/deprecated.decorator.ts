import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';

export const DEPRECATED_KEY = 'deprecatedEndpoint';

export interface DeprecatedOptions {
  /** When the endpoint stops working, as an ISO 8601 date or date-time. */
  sunset: string;
  /** Absolute HTTPS URL of the migration guide. */
  link: string;
  /** When the endpoint became deprecated. Defaults to an unspecified date in the past. */
  since?: string;
}

export interface DeprecationInfo {
  sunset: Date;
  link: string;
  headers: { Deprecation: string; Sunset: string; Link: string };
}

export function buildDeprecationInfo(
  options: DeprecatedOptions,
): DeprecationInfo {
  const sunset = parseDate(options.sunset, 'sunset');
  const since = options.since ? parseDate(options.since, 'since') : new Date(0);
  if (sunset < since) {
    throw new Error('@Deprecated: sunset must not be earlier than since');
  }
  const link = new URL(options.link);
  if (link.protocol !== 'https:') {
    throw new Error('@Deprecated: link must be an absolute HTTPS URL');
  }
  return {
    sunset,
    link: link.href,
    headers: {
      // RFC 9745: a structured-field Date, i.e. "@" and Unix seconds.
      Deprecation: `@${Math.floor(since.getTime() / 1000)}`,
      // RFC 8594: an HTTP-date.
      Sunset: sunset.toUTCString(),
      Link: `<${link.href}>; rel="deprecation"; type="text/html", <${link.href}>; rel="sunset"; type="text/html"`,
    },
  };
}

function parseDate(value: string, name: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`@Deprecated: ${name} must be an ISO 8601 date`);
  }
  return date;
}

/**
 * Marks a route handler as deprecated: responses carry `Deprecation`, `Sunset`
 * and `Link` headers, Swagger flags the operation, and usage is recorded per
 * API key so affected merchants are emailed before the sunset date.
 *
 * @example
 * ```ts
 * @Get('legacy')
 * @Deprecated({
 *   since: '2026-12-01',
 *   sunset: '2027-06-30T23:59:59Z',
 *   link: 'https://docs.facilpay.com/migrations/legacy',
 * })
 * ```
 */
export const Deprecated = (options: DeprecatedOptions): MethodDecorator =>
  applyDecorators(
    SetMetadata(DEPRECATED_KEY, buildDeprecationInfo(options)),
    markOperationDeprecated,
  );

// Merges only this flag: ApiOperation would otherwise blank an existing summary
// when @Deprecated is placed above it.
const markOperationDeprecated: MethodDecorator = (target, key, descriptor) => {
  const existing = Reflect.getMetadata(
    'swagger/apiOperation',
    descriptor.value as object,
  ) as { summary?: string } | undefined;
  return ApiOperation({
    ...(existing?.summary ? { summary: existing.summary } : {}),
    deprecated: true,
  })(target, key, descriptor as TypedPropertyDescriptor<any>) as void;
};
