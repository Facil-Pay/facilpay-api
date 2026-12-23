import { HttpStatus } from '@nestjs/common';
import { json, urlencoded } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { IncomingMessage } from 'http';
import { ErrorResponse } from '../interfaces/error-response.interface';

/**
 * JSON / urlencoded body parsing with configurable size limits.
 *
 * Replaces Nest's default body parsers (the app is created with
 * `bodyParser: false`) so that:
 * - the general limit comes from `REQUEST_BODY_LIMIT`;
 * - authentication routes get the stricter `AUTH_REQUEST_BODY_LIMIT`;
 * - oversized bodies are rejected with 413 in the standard error format;
 * - the unparsed bytes are still exposed as `req.rawBody`, which webhook and
 *   signed-request verification depend on.
 */
export interface BodyLimitConfig {
  /** Limit for every route not matched by `authPathPrefixes`. */
  defaultLimit: string;
  /** Stricter limit for authentication routes. */
  authLimit: string;
  /** Path prefixes that use `authLimit`. */
  authPathPrefixes: string[];
}

export const DEFAULT_REQUEST_BODY_LIMIT = '100kb';
export const DEFAULT_AUTH_REQUEST_BODY_LIMIT = '16kb';
export const AUTH_BODY_LIMIT_PATH_PREFIXES = ['/v1/auth', '/v1/oauth'];

const SIZE_PATTERN = /^\d+(?:\.\d+)?\s*(?:b|kb|mb|gb)?$/i;

/** Returns `value` if it is a valid size such as `512kb` or `1mb`, else `fallback`. */
export function parseBodyLimit(value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  return SIZE_PATTERN.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

export function resolveBodyLimitConfig(env: NodeJS.ProcessEnv = process.env): BodyLimitConfig {
  return {
    defaultLimit: parseBodyLimit(env.REQUEST_BODY_LIMIT, DEFAULT_REQUEST_BODY_LIMIT),
    authLimit: parseBodyLimit(env.AUTH_REQUEST_BODY_LIMIT, DEFAULT_AUTH_REQUEST_BODY_LIMIT),
    authPathPrefixes: AUTH_BODY_LIMIT_PATH_PREFIXES,
  };
}

export function matchesPathPrefix(path: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/** Same behaviour as Nest's `rawBody: true` option. */
function captureRawBody(req: IncomingMessage, _res: unknown, buffer: Buffer): void {
  if (Buffer.isBuffer(buffer)) {
    (req as IncomingMessage & { rawBody?: Buffer }).rawBody = buffer;
  }
}

export function isPayloadTooLargeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { type, status, statusCode } = err as { type?: string; status?: number; statusCode?: number };
  return type === 'entity.too.large' || status === 413 || statusCode === 413;
}

export function buildPayloadTooLargeResponse(path: string, limit: string): ErrorResponse {
  return {
    statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
    timestamp: new Date().toISOString(),
    path,
    message: `Request body exceeds the ${limit} limit`,
    error: 'Payload Too Large',
    code: 'payload_too_large',
  };
}

export function createBodyParserMiddleware(config: BodyLimitConfig): RequestHandler {
  const build = (limit: string) => ({
    limit,
    json: json({ limit, verify: captureRawBody }),
    urlencoded: urlencoded({ limit, extended: true, verify: captureRawBody }),
  });
  const defaults = build(config.defaultLimit);
  const auth = build(config.authLimit);

  return (req: Request, res: Response, next: NextFunction) => {
    const parsers = matchesPathPrefix(req.path, config.authPathPrefixes) ? auth : defaults;

    const handleError = (err: unknown) => {
      if (isPayloadTooLargeError(err)) {
        // Stop reading the oversized upload and tell the client not to reuse the socket.
        res.setHeader('Connection', 'close');
        res
          .status(HttpStatus.PAYLOAD_TOO_LARGE)
          .json(buildPayloadTooLargeResponse(req.originalUrl || req.url, parsers.limit));
        return;
      }
      next(err);
    };

    parsers.json(req, res, (jsonErr?: unknown) => {
      if (jsonErr) {
        handleError(jsonErr);
        return;
      }
      parsers.urlencoded(req, res, (formErr?: unknown) => {
        if (formErr) {
          handleError(formErr);
          return;
        }
        next();
      });
    });
  };
}
