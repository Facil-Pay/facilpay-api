import { Body, Controller, Get, INestApplication, MessageEvent, Post, Req, Sse } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import { AddressInfo } from 'net';
import { request as httpRequest } from 'http';
import { gunzipSync } from 'zlib';
import { Observable, of } from 'rxjs';
import request from 'supertest';
import { configureHttpTransport } from '../src/common/middleware/http-transport';

const LIST = { data: Array.from({ length: 300 }, (_, i) => ({ id: `pay_${i}`, amount: '10.00', status: 'completed' })) };
const WEBHOOK_SECRET = 'e2e-webhook-secret';

@Controller('v1')
class TransportTestController {
  @Get('payments')
  list() {
    return LIST;
  }

  @Post('payments')
  create(@Body() body: Record<string, unknown>) {
    return { received: body };
  }

  @Post('auth/login')
  login(@Body() body: Record<string, unknown>) {
    return { ok: true, email: body.email };
  }

  @Post('hooks/test')
  hook(@Req() req: any) {
    const expected = createHmac('sha256', WEBHOOK_SECRET).update(req.rawBody).digest('hex');
    return { valid: expected === req.headers['x-signature'] };
  }

  @Sse('payments/events')
  events(): Observable<MessageEvent> {
    return of({ data: { payload: 'x'.repeat(4096) } });
  }
}

function rawGet(app: INestApplication, path: string, headers: Record<string, string>) {
  const { port } = app.getHttpServer().address() as AddressInfo;
  return new Promise<{ headers: Record<string, any>; body: Buffer }>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        // The SSE stream may stay open: stop once the first event has arrived.
        if (
          String(res.headers['content-type']).includes('text/event-stream') &&
          Buffer.concat(chunks).toString().includes('data:')
        ) {
          resolve({ headers: res.headers, body: Buffer.concat(chunks) });
          req.destroy();
        }
      });
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', (err) => (req.destroyed ? undefined : reject(err)));
    req.end();
  });
}

describe('HTTP transport: compression and body limits (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [TransportTestController],
    }).compile();

    app = moduleFixture.createNestApplication({ bodyParser: false });
    configureHttpTransport(app, {
      REQUEST_BODY_LIMIT: '8kb',
      AUTH_REQUEST_BODY_LIMIT: '1kb',
      COMPRESSION_THRESHOLD: '1024',
    });
    await app.init();
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('compresses large list responses', async () => {
    const res = await rawGet(app, '/v1/payments', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(res.body).toString())).toEqual(LIST);
  });

  it('does not compress SSE endpoints', async () => {
    const res = await rawGet(app, '/v1/payments/events', {
      'Accept-Encoding': 'gzip, br',
      Accept: 'text/event-stream',
    });
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toContain('data:');
  });

  it('accepts bodies within the limit', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/payments')
      .send({ amount: '10.00' })
      .expect(201);
    expect(res.body).toEqual({ received: { amount: '10.00' } });
  });

  it('returns 413 in the standard error format for oversized bodies', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/payments')
      .send({ memo: 'x'.repeat(16 * 1024) })
      .expect(413);
    expect(res.body).toMatchObject({
      statusCode: 413,
      path: '/v1/payments',
      error: 'Payload Too Large',
      message: 'Request body exceeds the 8kb limit',
    });
    expect(res.body.timestamp).toEqual(expect.any(String));
  });

  it('applies the stricter limit to auth routes', async () => {
    const body = { email: 'merchant@example.com', password: 'x'.repeat(2048) };
    await request(app.getHttpServer()).post('/v1/payments').send(body).expect(201);
    const res = await request(app.getHttpServer()).post('/v1/auth/login').send(body).expect(413);
    expect(res.body.message).toBe('Request body exceeds the 1kb limit');
  });

  it('verifies webhook signatures against the raw request bytes', async () => {
    const raw = '{ "type": "bounce",   "email": "a@example.com" }';
    const signature = createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex');
    const res = await request(app.getHttpServer())
      .post('/v1/hooks/test')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signature)
      .send(raw)
      .expect(201);
    expect(res.body).toEqual({ valid: true });
  });
});
