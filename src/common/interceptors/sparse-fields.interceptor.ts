import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { isObservable, Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { SPARSE_FIELDS_KEY } from '../decorators/sparse-fields.decorator';

const MAX_FIELDS = 100;
const MAX_FIELD_LENGTH = 200;
const MAX_FIELD_DEPTH = 5;
/** Keys that identify a `{ data: [...] }` body as a pagination envelope. */
const ENVELOPE_KEYS = ['total', 'page', 'limit', 'nextCursor', 'hasMore'];

type JsonObject = Record<string, unknown>;
/** Selected paths as a tree; an empty map selects the whole value. */
type Selection = Map<string, Selection>;

/**
 * Global interceptor implementing `?fields=id,status,customer.email` on GET
 * endpoints.
 *
 * It only ever removes keys from the body the handler already produced, so it
 * cannot reveal a field the endpoint does not normally return. Register it
 * after ETagInterceptor so ETags are computed from the trimmed body.
 */
@Injectable()
export class SparseFieldsInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<Request>();
    if (request.method !== 'GET' || request.query?.fields === undefined) {
      return next.handle();
    }

    const { fields: raw, ...query } = request.query;
    const paths = parseFields(raw);
    // Query DTOs reject unknown parameters, so hide `fields` from the pipes.
    // Express 5 exposes `query` as a getter, which plain assignment cannot replace.
    Object.defineProperty(request, 'query', {
      value: query,
      configurable: true,
      enumerable: true,
      writable: true,
    });

    const allowed = this.reflector.get<string[] | undefined>(
      SPARSE_FIELDS_KEY,
      context.getHandler(),
    );
    if (allowed) assertAllowed(paths, allowed);
    const selection = buildSelection(paths);
    const response = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      map((body: unknown) => {
        // Files, streams, CSV text and server-sent events are not JSON objects,
        // and handlers using @Res() may have answered already.
        if (
          response.headersSent ||
          body === null ||
          typeof body !== 'object' ||
          Buffer.isBuffer(body) ||
          body instanceof StreamableFile ||
          isObservable(body)
        ) {
          return body;
        }

        const json = toJson(body);
        const envelope = isEnvelope(json);
        const resource = envelope ? json.data : json;
        if (!allowed) assertPresent(paths, resource);
        const trimmed = project(resource, selection);
        return envelope ? { ...json, data: trimmed } : trimmed;
      }),
    );
  }
}

function parseFields(raw: unknown): string[] {
  const values: unknown[] = Array.isArray(raw) ? raw : [raw];
  if (!values.every((value): value is string => typeof value === 'string')) {
    throw new BadRequestException('fields must be a comma-separated list');
  }
  const paths = [
    ...new Set(
      values.flatMap((value) => value.split(',')).map((path) => path.trim()),
    ),
  ].filter(Boolean);
  if (paths.length === 0) {
    throw new BadRequestException('fields must name at least one field');
  }
  if (paths.length > MAX_FIELDS) {
    throw new BadRequestException(
      `fields accepts at most ${MAX_FIELDS} entries`,
    );
  }
  for (const path of paths) {
    const segments = path.split('.');
    if (
      path.length > MAX_FIELD_LENGTH ||
      segments.length > MAX_FIELD_DEPTH ||
      segments.some((segment) => segment === '')
    ) {
      throw new BadRequestException(
        `Invalid field path: ${path.slice(0, MAX_FIELD_LENGTH)}`,
      );
    }
  }
  return paths;
}

function assertAllowed(paths: string[], allowed: string[]): void {
  const names = new Set(allowed);
  const accepts = (path: string) => {
    if (names.has(path)) return true;
    // `metadata.*` accepts any path below metadata.
    const segments = path.split('.');
    return segments.some(
      (_, index) =>
        index > 0 && names.has(`${segments.slice(0, index).join('.')}.*`),
    );
  };
  rejectUnknown(
    paths.filter((path) => !accepts(path)),
    allowed,
  );
}

/** Checks paths against the keys visible in the response itself. */
function assertPresent(paths: string[], resource: unknown): void {
  const unknown = paths.filter((path) => !mayExist(resource, path.split('.')));
  if (unknown.length > 0)
    rejectUnknown(unknown, [...collectPaths(resource)].sort());
}

function rejectUnknown(unknown: string[], allowed: string[]): void {
  if (unknown.length === 0) return;
  throw new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    message: `Unknown fields: ${unknown.join(', ')}. Allowed fields: ${allowed.join(', ')}`,
    unknownFields: unknown,
    allowedFields: allowed,
  });
}

/** True unless the value proves the path wrong; null and empty lists cannot. */
function mayExist(value: unknown, segments: string[]): boolean {
  if (segments.length === 0 || value === null || value === undefined)
    return true;
  if (Array.isArray(value)) {
    return value.length === 0 || value.some((item) => mayExist(item, segments));
  }
  if (!isObject(value)) return false;
  const [head, ...rest] = segments;
  return Object.hasOwn(value, head) && mayExist(value[head], rest);
}

function collectPaths(
  value: unknown,
  prefix = '',
  depth = 1,
  found = new Set<string>(),
) {
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, prefix, depth, found);
  } else if (isObject(value) && depth <= MAX_FIELD_DEPTH) {
    for (const [key, child] of Object.entries(value)) {
      found.add(`${prefix}${key}`);
      collectPaths(child, `${prefix}${key}.`, depth + 1, found);
    }
  }
  return found;
}

function buildSelection(paths: string[]): Selection {
  const root: Selection = new Map();
  // Shortest first, so `customer` wins over `customer.email`.
  for (const path of [...paths].sort((a, b) => a.length - b.length)) {
    let node = root;
    for (const segment of path.split('.')) {
      const existing = node.get(segment);
      if (existing && existing.size === 0) break;
      const child: Selection = existing ?? new Map();
      node.set(segment, child);
      node = child;
    }
  }
  return root;
}

function project(value: unknown, selection: Selection): unknown {
  if (selection.size === 0) return value;
  if (Array.isArray(value))
    return value.map((item) => project(item, selection));
  if (!isObject(value)) return value;
  // Keep the order of the original body.
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => selection.has(key))
      .map(([key, child]) => [key, project(child, selection.get(key)!)]),
  );
}

function isEnvelope(body: unknown): body is JsonObject & { data: unknown[] } {
  return (
    isObject(body) &&
    Array.isArray(body.data) &&
    ENVELOPE_KEYS.some((key) => Object.hasOwn(body, key))
  );
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Resolves toJSON (dates, class instances) exactly as the response would be sent. */
function toJson(body: object): unknown {
  return JSON.parse(JSON.stringify(body)) as unknown;
}
