import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { SPARSE_FIELDS_KEY } from '../decorators/sparse-fields.decorator';
import { SparseFieldsInterceptor } from './sparse-fields.interceptor';

describe('SparseFieldsInterceptor', () => {
  const run = async (
    fields: unknown,
    body: unknown,
    allowed?: string[],
    method = 'GET',
  ) => {
    const handler = () => undefined;
    if (allowed) Reflect.defineMetadata(SPARSE_FIELDS_KEY, allowed, handler);
    const request = {
      method,
      query: { fields, page: '1' } as Record<string, unknown>,
    };
    const context: any = {
      getType: () => 'http',
      getHandler: () => handler,
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ headersSent: false }),
      }),
    };
    const next = { handle: jest.fn(() => of(body)) };
    const intercept = async () =>
      lastValueFrom(
        new SparseFieldsInterceptor(new Reflector()).intercept(context, next),
      );
    return {
      result: (await intercept().catch((error: any) => error)) as any,
      next,
      request,
    };
  };
  const body = {
    id: '1',
    status: 'OK',
    customer: { email: 'a@b.c', phone: '1' },
    items: [{ a: 1, b: 2 }],
  };

  it('keeps only the requested top-level and nested fields', async () => {
    const { result, request } = await run('id,customer.email,items.a', body);
    expect(result).toEqual({
      id: '1',
      customer: { email: 'a@b.c' },
      items: [{ a: 1 }],
    });
    expect(request.query).toEqual({ page: '1' });
  });

  it('lets a parent win over its nested field', async () => {
    expect((await run('customer.email,customer', body)).result).toEqual({
      customer: body.customer,
    });
  });

  it('trims items of a pagination envelope and keeps its metadata', async () => {
    const { result } = await run('id', {
      data: [body],
      total: 1,
      page: 1,
      limit: 20,
    });
    expect(result).toEqual({
      data: [{ id: '1' }],
      total: 1,
      page: 1,
      limit: 20,
    });
  });

  it('rejects unknown declared fields before the handler runs', async () => {
    const { result, next } = await run('id,secret', body, ['id', 'status']);
    expect(result.getStatus()).toBe(400);
    expect(result.getResponse()).toMatchObject({
      unknownFields: ['secret'],
      allowedFields: ['id', 'status'],
    });
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('derives the allowed list from the response when none is declared', async () => {
    const { result } = await run('nope', { id: 1, name: 'x' });
    expect(result.getResponse()).toMatchObject({
      allowedFields: ['id', 'name'],
    });
  });

  it('cannot reveal a declared field that the handler left out', async () => {
    expect(
      (await run('id,secret', { id: 1 }, ['id', 'secret'])).result,
    ).toEqual({ id: 1 });
  });

  it('accepts free-form children and nullable parents', async () => {
    const { result } = await run('metadata.k', { metadata: { k: 1, j: 2 } }, [
      'metadata',
      'metadata.*',
    ]);
    expect(result).toEqual({ metadata: { k: 1 } });
    expect((await run('customer.email', { customer: null })).result).toEqual({
      customer: null,
    });
  });

  it.each(['', 'a..b', 'a.b.c.d.e.f'])(
    'rejects malformed list %p',
    async (fields) => {
      expect((await run(fields, body)).result.getStatus()).toBe(400);
    },
  );

  it('ignores other methods and non-JSON bodies', async () => {
    expect((await run('id', body, undefined, 'POST')).result).toBe(body);
    expect((await run('id', 'a,b\n')).result).toBe('a,b\n');
  });
});
