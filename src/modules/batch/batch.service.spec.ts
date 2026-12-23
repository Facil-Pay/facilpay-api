import { resolveBatchPath } from './batch.service';

describe('resolveBatchPath', () => {
  it('keeps the path and query string', () => {
    expect(resolveBatchPath('/v1/payments?page=2&status=a%20b')).toBe(
      '/v1/payments?page=2&status=a%20b',
    );
    expect(resolveBatchPath('/v1/batches')).toBe('/v1/batches');
  });

  it.each([
    '/v1/batch',
    '/v1/batch/',
    '/V1/Batch',
    '/v1/batch?x=1',
    '/v1//batch',
    '/v1/%62atch',
    '/v1/payments/../batch',
    '/v1/payments/%2e%2e/batch',
    '/v1/batch/x',
    '/v1/batch#x',
    '/v1\\batch',
  ])('rejects the nested batch %s', (path) => {
    expect(() => resolveBatchPath(path)).toThrow('cannot call /v1/batch');
  });

  it.each([
    'v1/payments',
    'https://evil.example/v1/payments',
    '//evil.example/v1/payments',
    '/\\evil.example/v1/x',
    '/metrics',
    '/v1/../metrics',
    '/v1',
    '',
  ])('rejects %s', (path) => {
    expect(() => resolveBatchPath(path)).toThrow('must start with /v1/');
  });

  it('rejects malformed escapes', () => {
    expect(() => resolveBatchPath('/v1/%zz')).toThrow('not a valid');
  });
});
