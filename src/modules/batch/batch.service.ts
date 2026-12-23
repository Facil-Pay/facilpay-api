import {
  BadRequestException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type RequestListener,
} from 'node:http';
import { duplexPair } from 'node:stream';
import type { Request } from 'express';
import { setBatchContext } from '../../common/batch/batch-context';
import type { ApiKey } from '../api-keys/api-key.entity';
import { BatchSubRequestDto, BatchSubResponseDto } from './dto/batch.dto';

export const SUB_REQUEST_TIMEOUT_MS = 15_000;
export const BATCH_TIMEOUT_MS = 60_000;

const FORWARDED_REQUEST_HEADERS = [
  'authorization',
  'x-api-key',
  'host',
  'user-agent',
  'accept-language',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
];

const RETURNED_RESPONSE_HEADERS = [
  'content-type',
  'content-disposition',
  'location',
  'etag',
  'retry-after',
  'deprecation',
  'sunset',
  'link',
  'x-request-id',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
];

type ParentRequest = Request & { apiKey?: ApiKey };

/** Resolves a sub-request path, rejecting anything outside /v1/ and nested batches. */
export function resolveBatchPath(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new BadRequestException('Sub-request paths must start with /v1/');
  }
  let url: URL;
  let pathname: string;
  try {
    url = new URL(path, 'http://batch.invalid');
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new BadRequestException('Sub-request path is not a valid URL path');
  }
  // Match the router: case-insensitive, trailing slashes ignored.
  const normalized = pathname.replace(/\/+/g, '/').toLowerCase();
  if (url.host !== 'batch.invalid' || !normalized.startsWith('/v1/')) {
    throw new BadRequestException('Sub-request paths must start with /v1/');
  }
  if (/^\/v1\/batch(\/|$)/.test(normalized)) {
    throw new BadRequestException('Sub-requests cannot call /v1/batch');
  }
  return url.pathname + url.search;
}

@Injectable()
export class BatchService {
  private readonly logger = new Logger(BatchService.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  async execute(
    requests: BatchSubRequestDto[],
    parent: ParentRequest,
  ): Promise<BatchSubResponseDto[]> {
    // Validate everything first so a malformed batch has no side effects.
    const paths = requests.map((request) => resolveBatchPath(request.path));
    const keys = requests.flatMap((request) => request.idempotencyKey ?? []);
    if (new Set(keys).size !== keys.length) {
      throw new UnprocessableEntityException(
        'Idempotency keys must be unique within a batch',
      );
    }

    const deadline = Date.now() + BATCH_TIMEOUT_MS;
    const responses: BatchSubResponseDto[] = [];
    for (const [index, request] of requests.entries()) {
      const remaining = deadline - Date.now();
      const response =
        remaining > 0
          ? await this.dispatch(
              request,
              paths[index],
              parent,
              Math.min(remaining, SUB_REQUEST_TIMEOUT_MS),
            )
          : failure(503, 'Batch time limit reached; sub-request was not run');
      responses.push({
        ...(request.id !== undefined ? { id: request.id } : {}),
        ...response,
      });
    }
    return responses;
  }

  /** Runs a sub-request through the whole HTTP stack without opening a socket. */
  private async dispatch(
    request: BatchSubRequestDto,
    path: string,
    parent: ParentRequest,
    timeoutMs: number,
  ): Promise<BatchSubResponseDto> {
    const handler = this.adapterHost.httpAdapter.getInstance<RequestListener>();
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const result = await sendInMemory(
        (req, res) => {
          setBatchContext(req, {
            signatureVerified: parent.apiKey?.requireSignedRequests === true,
          });
          handler(req, res);
        },
        {
          method: request.method,
          path,
          headers: this.buildHeaders(request, parent),
          // The same peer address keeps IP allowlists and rate limits accurate.
          remoteAddress: parent.socket.remoteAddress,
          body:
            request.body !== undefined
              ? JSON.stringify(request.body)
              : undefined,
          signal,
        },
      );
      return {
        status: result.status,
        headers: pickHeaders(result.headers),
        ...parseBody(result.headers['content-type'], result.payload),
      };
    } catch (error) {
      if (signal.aborted) {
        return failure(504, 'Sub-request timed out; its outcome is unknown');
      }
      this.logger.error(
        `Batch sub-request ${request.method} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return failure(500, 'Internal server error');
    }
  }

  private buildHeaders(
    request: BatchSubRequestDto,
    parent: ParentRequest,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = parent.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    const correlationId = parent.res?.getHeader('x-correlation-id');
    if (typeof correlationId === 'string') {
      headers['x-correlation-id'] = correlationId;
    }
    if (request.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (request.idempotencyKey) {
      headers['idempotency-key'] = request.idempotencyKey;
    }
    return headers;
  }
}

interface InMemoryRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  remoteAddress?: string;
  body?: string;
  signal: AbortSignal;
}

/** Serves one HTTP exchange over an in-memory stream pair; nothing touches the network. */
async function sendInMemory(
  handler: RequestListener,
  { method, path, headers, remoteAddress, body, signal }: InMemoryRequest,
): Promise<{ status: number; headers: IncomingHttpHeaders; payload: Buffer }> {
  const [client, peer] = duplexPair();
  Object.defineProperty(peer, 'remoteAddress', { value: remoteAddress });
  try {
    createServer(handler).emit('connection', peer);
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      httpRequest({
        method,
        path,
        headers: {
          ...headers,
          ...(body !== undefined
            ? { 'content-length': Buffer.byteLength(body) }
            : {}),
        },
        createConnection: () => client,
        signal,
      })
        .on('response', resolve)
        .on('error', reject)
        .end(body);
    });
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    return {
      status: response.statusCode!,
      headers: response.headers,
      payload: Buffer.concat(chunks),
    };
  } finally {
    client.destroy();
    peer.destroy();
  }
}

function failure(status: number, message: string): BatchSubResponseDto {
  return { status, headers: {}, body: { statusCode: status, message } };
}

function pickHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of RETURNED_RESPONSE_HEADERS) {
    const value = headers[name];
    if (value !== undefined) {
      picked[name] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  return picked;
}

function parseBody(
  contentType: unknown,
  payload: Buffer,
): Pick<BatchSubResponseDto, 'body' | 'encoding'> {
  if (payload.length === 0) return { body: null };
  const type = typeof contentType === 'string' ? contentType : '';
  if (/[/+]json\b/i.test(type)) {
    try {
      return { body: JSON.parse(payload.toString('utf8')) as unknown };
    } catch {
      return { body: payload.toString('utf8') };
    }
  }
  if (/^text\//i.test(type)) return { body: payload.toString('utf8') };
  return { body: payload.toString('base64'), encoding: 'base64' };
}
