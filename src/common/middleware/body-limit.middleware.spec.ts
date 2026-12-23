import express from 'express';
import request from 'supertest';
import {
  createBodyParserMiddleware,
  DEFAULT_AUTH_REQUEST_BODY_LIMIT,
  DEFAULT_REQUEST_BODY_LIMIT,
  isPayloadTooLargeError,
  matchesPathPrefix,
  parseBodyLimit,
  resolveBodyLimitConfig,
} from './body-limit.middleware';

describe('parseBodyLimit', () => {
  it('accepts byte sizes with units', () => {
    expect(parseBodyLimit('512kb', 'x')).toBe('512kb');
    expect(parseBodyLimit(' 2MB ', 'x')).toBe('2mb');
    expect(parseBodyLimit('1024', 'x')).toBe('1024');
  });

  it('falls back on missing or invalid values', () => {
    expect(parseBodyLimit(undefined, '100kb')).toBe('100kb');
    expect(parseBodyLimit('lots', '100kb')).toBe('100kb');
    expect(parseBodyLimit('-1mb', '100kb')).toBe('100kb');
  });
});

describe('resolveBodyLimitConfig', () => {
  it('uses defaults when the env is empty', () => {
    const config = resolveBodyLimitConfig({});
    expect(config.defaultLimit).toBe(DEFAULT_REQUEST_BODY_LIMIT);
    expect(config.authLimit).toBe(DEFAULT_AUTH_REQUEST_BODY_LIMIT);
    expect(config.authPathPrefixes).toEqual(['/v1/auth', '/v1/oauth']);
  });

  it('reads REQUEST_BODY_LIMIT and AUTH_REQUEST_BODY_LIMIT', () => {
    const config = resolveBodyLimitConfig({ REQUEST_BODY_LIMIT: '1mb', AUTH_REQUEST_BODY_LIMIT: '8kb' });
    expect(config.defaultLimit).toBe('1mb');
    expect(config.authLimit).toBe('8kb');
  });
});

describe('matchesPathPrefix', () => {
  it('matches the prefix and its sub-paths only', () => {
    expect(matchesPathPrefix('/v1/auth', ['/v1/auth'])).toBe(true);
    expect(matchesPathPrefix('/v1/auth/login', ['/v1/auth'])).toBe(true);
    expect(matchesPathPrefix('/v1/authorizations', ['/v1/auth'])).toBe(false);
    expect(matchesPathPrefix('/v1/payments', ['/v1/auth'])).toBe(false);
  });
});

describe('isPayloadTooLargeError', () => {
  it('detects body-parser size errors', () => {
    expect(isPayloadTooLargeError({ type: 'entity.too.large', status: 413 })).toBe(true);
    expect(isPayloadTooLargeError({ statusCode: 413 })).toBe(true);
    expect(isPayloadTooLargeError({ type: 'entity.parse.failed', status: 400 })).toBe(false);
    expect(isPayloadTooLargeError(undefined)).toBe(false);
  });
});

describe('createBodyParserMiddleware', () => {
  const app = express();
  app.use(
    createBodyParserMiddleware({
      defaultLimit: '2kb',
      authLimit: '256b',
      authPathPrefixes: ['/v1/auth'],
    }),
  );
  const echo = (req: express.Request, res: express.Response) => {
    const rawBody = (req as any).rawBody as Buffer | undefined;
    res.json({ body: req.body, rawBody: rawBody?.toString('utf8') ?? null });
  };
  app.post('/v1/payments', echo);
  app.post('/v1/auth/login', echo);
  app.post('/v1/hooks/email', echo);

  it('parses JSON within the limit', async () => {
    const res = await request(app).post('/v1/payments').send({ amount: '10.00' }).expect(200);
    expect(res.body.body).toEqual({ amount: '10.00' });
  });

  it('parses urlencoded bodies', async () => {
    const res = await request(app).post('/v1/payments').type('form').send('amount=10&meta[a]=b').expect(200);
    expect(res.body.body).toEqual({ amount: '10', meta: { a: 'b' } });
  });

  it('keeps the exact raw bytes for signature verification', async () => {
    const raw = '{"event":"delivered",  "email":"a@example.com"}';
    const res = await request(app)
      .post('/v1/hooks/email')
      .set('Content-Type', 'application/json')
      .send(raw)
      .expect(200);
    expect(res.body.rawBody).toBe(raw);
  });

  it('returns 413 in the standard error format for oversized bodies', async () => {
    const res = await request(app)
      .post('/v1/payments')
      .send({ data: 'x'.repeat(4096) })
      .expect(413);
    expect(res.body).toEqual(
      expect.objectContaining({
        statusCode: 413,
        path: '/v1/payments',
        error: 'Payload Too Large',
        message: 'Request body exceeds the 2kb limit',
        code: 'payload_too_large',
      }),
    );
    expect(typeof res.body.timestamp).toBe('string');
  });

  it('applies the stricter limit to auth routes', async () => {
    const body = { email: 'a@example.com', password: 'x'.repeat(512) };
    await request(app).post('/v1/payments').send(body).expect(200);
    const res = await request(app).post('/v1/auth/login').send(body).expect(413);
    expect(res.body.message).toBe('Request body exceeds the 256b limit');
  });

  it('returns 413 for oversized urlencoded bodies', async () => {
    await request(app)
      .post('/v1/payments')
      .type('form')
      .send(`data=${'x'.repeat(4096)}`)
      .expect(413);
  });
});
