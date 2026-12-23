import { buildDeprecationInfo } from '../../common/decorators/deprecated.decorator';
import { DeprecationsService } from './deprecations.service';

describe('DeprecationsService', () => {
  const now = new Date('2026-12-22T09:00:00Z');
  const info = buildDeprecationInfo({
    sunset: '2027-06-30',
    link: 'https://docs.example.com/x',
  });
  const row = (merchantId: string, credential: string) => ({
    merchantId,
    credential,
    method: 'GET',
    route: '/v1/old',
    sunsetAt: info.sunset,
    link: info.link,
    callCount: 3,
    lastUsedAt: now,
  });
  const find = jest.fn();
  const claim = jest.fn();
  const query = jest.fn();
  const findOneBy = jest.fn();
  const send = jest.fn();
  const logger = { warn: jest.fn(), error: jest.fn() };
  const db = {
    query,
    getRepository: () => ({ find }),
    transaction: (work: (manager: unknown) => unknown) =>
      work({ query: claim, getRepository: () => ({ findOneBy }) }),
  };
  const service = new DeprecationsService(
    db as any,
    { sendDeprecatedEndpointNotice: send } as any,
    { child: () => logger } as any,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    claim.mockResolvedValue([{ merchantId: 'm' }]);
    findOneBy.mockImplementation(({ id }: { id: string }) =>
      Promise.resolve({ email: `${id}@example.com` }),
    );
  });

  it('logs and stores usage per API key', async () => {
    await service.recordCall(
      {
        merchantId: 'm1',
        apiKeyId: 'key-1',
        method: 'GET',
        route: '/v1/old/:id',
        info,
      },
      now,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ apiKeyId: 'key-1' }),
      expect.any(String),
    );
    expect(query.mock.calls[0][1]).toEqual([
      'm1',
      'key-1',
      'GET',
      '/v1/old/:id',
      info.sunset,
      info.link,
      now,
    ]);
  });

  it('sends one email per merchant covering every key', async () => {
    find.mockResolvedValue([
      row('m1', 'key-1'),
      row('m1', 'session'),
      row('m2', 'key-2'),
    ]);
    await expect(service.sendNotices(now)).resolves.toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBe('m1@example.com');
    expect(send.mock.calls[0][1]).toEqual([
      expect.objectContaining({ endpoint: 'GET /v1/old', apiKeyId: 'key-1' }),
      expect.objectContaining({ apiKeyId: null }),
    ]);
  });

  it('skips merchants emailed within the last week', async () => {
    find.mockResolvedValue([row('m1', 'key-1')]);
    claim.mockResolvedValue([]);
    await expect(service.sendNotices(now)).resolves.toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(claim.mock.calls[0][1][2]).toEqual(new Date('2026-12-15T09:00:00Z'));
  });

  it('continues with other merchants when one email fails', async () => {
    find.mockResolvedValue([row('m1', 'key-1'), row('m2', 'key-2')]);
    send.mockRejectedValueOnce(new Error('queue down'));
    await expect(service.sendNotices(now)).resolves.toBe(1);
    expect(logger.error).toHaveBeenCalled();
  });
});
