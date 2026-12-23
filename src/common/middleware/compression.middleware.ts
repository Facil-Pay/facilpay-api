import { constants, createBrotliCompress, createGzip, Transform } from 'zlib';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Response compression (gzip / brotli) built on Node's zlib, without requiring
 * the `compression` dependency.
 *
 * - Only responses at or above `threshold` bytes are compressed. When the body
 *   is streamed (write() before end()), a known Content-Length is used for the
 *   threshold check; otherwise the stream is compressed.
 * - Server-Sent Events (`text/event-stream`) are never compressed so events
 *   are flushed to the client immediately.
 * - Request bodies are untouched, so webhook signature verification keeps
 *   using the raw bytes captured by the body parser.
 */
export interface CompressionOptions {
  /** Minimum response size in bytes before compression is applied. */
  threshold: number;
}

export type CompressionEncoding = 'br' | 'gzip';

export const DEFAULT_COMPRESSION_THRESHOLD = 1024;

const COMPRESSIBLE_TYPE =
  /^(text\/[\w.+-]+|application\/(?:[\w.+-]+\+)?(?:json|xml|javascript)|application\/(?:x-ndjson|csv|x-www-form-urlencoded)|image\/svg\+xml)\s*(?:;|$)/i;

export function parseCompressionThreshold(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_COMPRESSION_THRESHOLD;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_COMPRESSION_THRESHOLD;
}

/**
 * Pick the best supported encoding from an Accept-Encoding header.
 * Brotli wins ties; `*` matches any encoding; `q=0` disables an encoding.
 */
export function negotiateEncoding(
  header: string | string[] | undefined,
): CompressionEncoding | null {
  if (!header) return null;
  const value = Array.isArray(header) ? header.join(',') : header;
  const qualities: Record<string, number> = {};

  for (const part of value.split(',')) {
    const [rawName, ...params] = part.trim().split(';');
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    let quality = 1;
    for (const param of params) {
      const match = param.trim().match(/^q=([0-9.]+)$/i);
      if (match) quality = Number(match[1]);
    }
    if (!Number.isNaN(quality)) qualities[name] = quality;
  }

  const wildcard = qualities['*'];
  const br = qualities.br ?? wildcard ?? 0;
  const gzip = qualities.gzip ?? wildcard ?? 0;
  if (br > 0 && br >= gzip) return 'br';
  if (gzip > 0) return 'gzip';
  return null;
}

export function isEventStream(contentType: unknown): boolean {
  return typeof contentType === 'string' && /^text\/event-stream\b/i.test(contentType);
}

export function isCompressibleType(contentType: unknown): boolean {
  if (typeof contentType !== 'string' || isEventStream(contentType)) return false;
  return COMPRESSIBLE_TYPE.test(contentType);
}

/**
 * Decide whether a response can be compressed, given its headers and (when
 * known) the size of its body.
 */
export function shouldCompressResponse(
  res: Response,
  bodyLength: number | undefined,
  threshold: number,
): boolean {
  if (res.headersSent) return false;
  if (res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 304) return false;

  const existingEncoding = res.getHeader('Content-Encoding');
  if (existingEncoding && String(existingEncoding).toLowerCase() !== 'identity') return false;

  const cacheControl = res.getHeader('Cache-Control');
  if (cacheControl && /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(String(cacheControl))) return false;

  if (!isCompressibleType(res.getHeader('Content-Type'))) return false;

  const length = bodyLength ?? Number(res.getHeader('Content-Length'));
  if (Number.isFinite(length) && length < threshold) return false;

  return true;
}

function byteLength(chunk: unknown, encoding?: BufferEncoding): number {
  if (chunk === undefined || chunk === null) return 0;
  if (typeof chunk === 'string') return Buffer.byteLength(chunk, encoding ?? 'utf8');
  if (chunk instanceof Uint8Array) return chunk.byteLength;
  return 0;
}

function appendVary(res: Response, field: string): void {
  const current = res.getHeader('Vary');
  const values = (Array.isArray(current) ? current.join(',') : String(current ?? ''))
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (values.includes('*') || values.some((value) => value.toLowerCase() === field.toLowerCase())) {
    return;
  }
  values.push(field);
  res.setHeader('Vary', values.join(', '));
}

export function createCompressionMiddleware(options: CompressionOptions): RequestHandler {
  const { threshold } = options;

  return (req: Request, res: Response, next: NextFunction) => {
    // HEAD has no body, and SSE must never be buffered by a compressor.
    if (req.method === 'HEAD' || isEventStream(req.headers.accept)) {
      next();
      return;
    }

    const encoding = negotiateEncoding(req.headers['accept-encoding']);
    const originalWrite = res.write.bind(res) as (...args: any[]) => boolean;
    const originalEnd = res.end.bind(res) as (...args: any[]) => Response;
    let decided = false;
    let stream: Transform | null = null;

    const start = (chunk: unknown, chunkEncoding: BufferEncoding | undefined, ending: boolean) => {
      decided = true;
      if (res.headersSent) return;
      if (isCompressibleType(res.getHeader('Content-Type'))) appendVary(res, 'Accept-Encoding');
      if (!encoding) return;

      const length = ending ? byteLength(chunk, chunkEncoding) : undefined;
      if (!shouldCompressResponse(res, length, threshold)) return;

      res.setHeader('Content-Encoding', encoding);
      res.removeHeader('Content-Length');

      const compressor =
        encoding === 'br'
          ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
          : createGzip();
      compressor.on('data', (data: Buffer) => {
        if (originalWrite(data) === false) compressor.pause();
      });
      compressor.on('end', () => originalEnd());
      compressor.on('error', (err) => res.destroy(err));
      res.on('drain', () => compressor.resume());
      res.on('close', () => {
        if (!res.writableFinished) compressor.destroy();
      });
      stream = compressor;
    };

    res.write = function (chunk: any, encodingOrCb?: any, cb?: any): boolean {
      const chunkEncoding = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : undefined;
      const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      if (!decided) start(chunk, chunkEncoding, false);
      if (!stream) return originalWrite(chunk, encodingOrCb, cb);
      return stream.write(chunk, chunkEncoding as BufferEncoding, callback);
    } as Response['write'];

    res.end = function (chunk?: any, encodingOrCb?: any, cb?: any): Response {
      if (typeof chunk === 'function') {
        cb = chunk;
        chunk = undefined;
        encodingOrCb = undefined;
      } else if (typeof encodingOrCb === 'function') {
        cb = encodingOrCb;
        encodingOrCb = undefined;
      }
      const chunkEncoding = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : undefined;
      if (!decided) start(chunk, chunkEncoding, true);
      if (!stream) return originalEnd(chunk, encodingOrCb, cb);

      if (cb) res.once('finish', cb);
      if (chunk !== undefined && chunk !== null) {
        stream.end(chunk, chunkEncoding as BufferEncoding);
      } else {
        stream.end();
      }
      return res;
    } as Response['end'];

    next();
  };
}
