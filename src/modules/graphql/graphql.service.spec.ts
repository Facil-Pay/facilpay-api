import { GraphqlService } from './graphql.service';

describe('GraphqlService', () => {
  const data = {
    createLoaders: () => ({
      customer: {
        load: jest.fn().mockResolvedValue({ id: 'c1', email: 'a@b.c' }),
      },
    }),
    findPage: jest.fn(),
  };
  const build = (env: Record<string, string> = {}) =>
    new GraphqlService(data as any, { get: (key: string) => env[key] } as any);
  const run = (
    query: string,
    env = {},
    scopes: string[] | null = null,
    variables = {},
  ) => build(env).run({ merchantId: 'm1', scopes }, { query, variables });
  const code = (response: any) => response.body.errors?.[0].extensions?.code;

  beforeEach(() => {
    data.findPage.mockReset().mockResolvedValue({
      data: [{ id: 'p1', amount: '1.00', customerId: 'c1' }],
      total: 1,
      page: 1,
      limit: 20,
    });
  });

  it('rejects queries that are too deep, even through fragments', async () => {
    const query =
      'query { payments { ...P } } fragment P on PaymentPage { data { customer { id } } }';
    expect(await run(query, { GRAPHQL_MAX_DEPTH: '3' })).toMatchObject({
      statusCode: 400,
    });
    expect(code(await run(query, { GRAPHQL_MAX_DEPTH: '3' }))).toBe(
      'QUERY_TOO_DEEP',
    );
    expect((await run(query, { GRAPHQL_MAX_DEPTH: '4' })).statusCode).toBe(200);
  });

  it('counts list sizes, variables and aliases towards complexity', async () => {
    const query =
      'query($n: Int!) { a: payments(limit: $n) { data { id } } b: payments(limit: $n) { data { id } } }';
    const env = { GRAPHQL_MAX_COMPLEXITY: '100' };
    expect((await run(query, env, null, { n: 10 })).statusCode).toBe(200);
    expect(code(await run(query, env, null, { n: 50 }))).toBe(
      'QUERY_TOO_COMPLEX',
    );
  });

  it('measures fragments that double at every level quickly', async () => {
    const fragments = Array.from(
      { length: 60 },
      (_, i) =>
        `fragment F${i} on Query { ${i === 59 ? 'payments { total }' : `...F${i + 1} ... { ...F${i + 1} }`} }`,
    );
    expect(code(await run(`{ ...F0 } ${fragments.join(' ')}`))).toBe(
      'QUERY_TOO_COMPLEX',
    );
  }, 5000);

  it('disables introspection in production unless enabled', async () => {
    const query = '{ __schema { queryType { name } } }';
    expect((await run(query)).statusCode).toBe(200);
    expect((await run(query, { NODE_ENV: 'production' })).statusCode).toBe(400);
    expect(
      (
        await run(query, {
          NODE_ENV: 'production',
          GRAPHQL_INTROSPECTION: 'true',
        })
      ).statusCode,
    ).toBe(200);
    const typo = await run('{ paymentz { total } }', {
      NODE_ENV: 'production',
    });
    expect(typo.body.errors![0].message).not.toContain('Did you mean');
  });

  it('checks the scope of each nested resource', async () => {
    const response = await run(
      '{ payments { data { id customer { id } } } }',
      {},
      ['payments:read'],
    );
    expect(code(response)).toBe('FORBIDDEN');
    expect(response.body.data).toMatchObject({
      payments: { data: [{ id: 'p1', customer: null }] },
    });
  });

  it('has no mutations and hides unexpected error messages', async () => {
    const mutation = await run('mutation { createPayment { id } }');
    expect(mutation.body.errors![0].message).toContain(
      'not configured to execute mutation',
    );
    expect(mutation.body.data ?? null).toBeNull();
    data.findPage.mockRejectedValue(new Error('SELECT secret'));
    const { body } = await run('{ payments { total } }');
    expect(body.errors![0].message).toBe('Internal server error');
  });

  it('rejects out-of-range limits', async () => {
    expect(code(await run('{ payments(limit: 101) { total } }'))).toBe(
      'BAD_USER_INPUT',
    );
  });
});
