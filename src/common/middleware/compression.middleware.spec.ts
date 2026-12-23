import express from 'express';
import { AddressInfo } from 'net';
import { request as httpRequest, Server } from 'http';
import { brotliDecompressSync, gunzipSync } from 'zlib';
import {
  createCompressionMiddleware,
  DEFAULT_COMPRESSION_THRESHOLD,
  isCompressibleType,
  negotiateEncoding,
  parseCompressionThreshold,
} from './compression.middleware';

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function get(server: Server, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<RawResponse> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('negotiateEncoding', () => {
  it('prefers brotli when both are accepted', () => {
    expect(negotiateEncoding('gzip, deflate, br')).toBe('br');
  });

  it('honours q-values', () => {
    expect(negotiateEncoding('br;q=0.2, gzip;q=0.8')).toBe('gzip');
    expect(negotiateEncoding('br;q=0, gzip')).toBe('gzip');
    expect(negotiateEncoding('gzip;q=0')).toBeNull();
  });

  it('treats * as any encoding', () => {
    expect(negotiateEncoding('*')).toBe('br');
  });

  it('returns null when nothing supported is accepted', () => {
    expect(negotiateEncoding(undefined)).toBeNull();
    expect(negotiateEncoding('identity')).toBeNull();
    expect(negotiateEncoding('deflate')).toBeNull();
  });
});

describe('isCompressibleType', () => {
  it.each(['application/json; charset=utf-8', 'text/csv', 'text/html', 'application/problem+json', 'image/svg+xml'])(
    'compresses %s',
    (type) => expect(isCompressibleType(type)).toBe(true),
  );

  it.each(['text/event-stream', 'image/png', 'application/pdf', 'application/octet-stream', undefined])(
    'does not compress %s',
    (type) => expect(isCompressibleType(type)).toBe(false),
  );
});

describe('parseCompressionThreshold', () => {
  it('falls back to the default for missing or invalid values', () => {
    expect(parseCompressionThreshold(undefined)).toBe(DEFAULT_COMPRESSION_THRESHOLD);
    expect(parseCompressionThreshold('abc')).toBe(DEFAULT_COMPRESSION_THRESHOLD);
    expect(parseCompressionThreshold('-5')).toBe(DEFAULT_COMPRESSION_THRESHOLD);
  });

  it('parses numeric values', () => {
    expect(parseCompressionThreshold('2048')).toBe(2048);
    expect(parseCompressionThreshold('0')).toBe(0);
  });
});

describe('createCompressionMiddleware', () => {
  const largeList = { data: Array.from({ length: 200 }, (_, i) => ({ id: i, status: 'completed', currency: 'USDC' })) };
  let server: Server;

  beforeAll((done) => {
    const app = express();
    app.use(createCompressionMiddleware({ threshold: 1024 }));
    app.get('/large', (_req, res) => {
      res.json(largeList);
    });
    app.get('/small', (_req, res) => {
      res.json({ ok: true });
    });
    app.get('/binary', (_req, res) => {
      res.type('application/pdf').send(Buffer.alloc(4096, 1));
    });
    app.get('/no-transform', (_req, res) => {
      res.set('Cache-Control', 'no-transform').json(largeList);
    });
    app.get('/stream', (_req, res) => {
      res.type('text/csv');
      for (let i = 0; i < 100; i++) res.write(`row-${i},${'x'.repeat(50)}\n`);
      res.end();
    });
    app.get('/events', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`data: ${'x'.repeat(2048)}\n\n`);
      res.end();
    });
    app.get('/events-header', (_req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${'y'.repeat(2048)}\n\n`);
      res.end();
    });
    server = app.listen(0, '127.0.0.1', done);
  });

  afterAll((done) => {
    server.close(done);
  });

  it('gzip-compresses responses above the threshold', async () => {
    const res = await get(server, '/large', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers['content-length']).toBeUndefined();
    expect(res.headers.vary).toContain('Accept-Encoding');
    expect(JSON.parse(gunzipSync(res.body).toString())).toEqual(largeList);
  });

  it('brotli-compresses when the client prefers br', async () => {
    const res = await get(server, '/large', { 'Accept-Encoding': 'gzip, br' });
    expect(res.headers['content-encoding']).toBe('br');
    expect(JSON.parse(brotliDecompressSync(res.body).toString())).toEqual(largeList);
  });

  it('leaves responses below the threshold uncompressed', async () => {
    const res = await get(server, '/small', { 'Accept-Encoding': 'gzip, br' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(res.body.toString())).toEqual({ ok: true });
  });

  it('does not compress when the client does not accept compression', async () => {
    const res = await get(server, '/large');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers.vary).toContain('Accept-Encoding');
    expect(JSON.parse(res.body.toString())).toEqual(largeList);
  });

  it('does not compress non-compressible content types', async () => {
    const res = await get(server, '/binary', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.length).toBe(4096);
  });

  it('respects Cache-Control: no-transform', async () => {
    const res = await get(server, '/no-transform', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('compresses streamed responses', async () => {
    const res = await get(server, '/stream', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBe('gzip');
    const text = gunzipSync(res.body).toString();
    expect(text.split('\n').filter(Boolean)).toHaveLength(100);
  });

  it('never compresses SSE responses (writeHead)', async () => {
    const res = await get(server, '/events', { 'Accept-Encoding': 'gzip, br' });
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toContain('data: ');
  });

  it('never compresses SSE responses (setHeader)', async () => {
    const res = await get(server, '/events-header', { 'Accept-Encoding': 'gzip, br' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toContain('data: ');
  });

  it('skips requests that accept text/event-stream', async () => {
    const res = await get(server, '/large', { 'Accept-Encoding': 'gzip', Accept: 'text/event-stream' });
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('does not compress HEAD responses', async () => {
    const res = await get(server, '/large', { 'Accept-Encoding': 'gzip' }, 'HEAD');
    expect(res.headers['content-encoding']).toBeUndefined();
  });
});
