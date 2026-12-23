import { BadRequestException } from '@nestjs/common';
import { WebhookDeliveryStatus } from './entities/webhook-delivery.entity';
import { WebhooksService } from './webhooks.service';

describe('WebhooksService filters', () => {
  const endpoint = {
    id: 'endpoint-1',
    merchantId: 'merchant-1',
    url: 'https://merchant.example.com/hook',
    events: ['payment.completed'],
    isActive: true,
    filter: 'amount > 1000',
  };
  const endpoints = {
    create: jest.fn(),
    save: jest.fn(),
    find: jest.fn(),
    findOneBy: jest.fn(),
  };
  const deliveries = {
    create: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const replays = { create: jest.fn(), save: jest.fn(), findOneBy: jest.fn() };
  const queue = { add: jest.fn() };
  let service: WebhooksService;

  beforeEach(() => {
    jest.clearAllMocks();
    for (const repo of [endpoints, deliveries, replays]) {
      repo.create.mockImplementation((value: object) => value);
      repo.save.mockImplementation((value: object) =>
        Promise.resolve({ id: 'saved', ...value }),
      );
    }
    endpoints.find.mockResolvedValue([endpoint]);
    endpoints.findOneBy.mockResolvedValue({ ...endpoint });
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    service = new WebhooksService(
      endpoints as any,
      deliveries as any,
      replays as any,
      queue as any,
      {} as any,
      { get: (_: string, fallback: unknown) => fallback } as any,
      {} as any,
      { child: () => logger } as any,
    );
  });

  it('delivers matching events and logs the rest as skipped', async () => {
    await service.dispatchEventToMerchant('merchant-1', 'payment.completed', {
      amount: 1001,
    });
    expect(queue.add).toHaveBeenCalledTimes(1);

    await service.dispatchEventToMerchant('merchant-1', 'payment.completed', {
      amount: 1000,
    });
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(deliveries.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: WebhookDeliveryStatus.SKIPPED,
        endpointId: 'endpoint-1',
      }),
    );
  });

  it('delivers rather than loses events when a stored filter no longer parses', async () => {
    endpoints.find.mockResolvedValue([
      { ...endpoint, filter: 'retiredField = 1' },
    ]);
    await service.dispatchEventToMerchant('merchant-1', 'payment.completed', {
      amount: 1,
    });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('applies the filter to replays', async () => {
    const query: any = {};
    for (const name of ['where', 'andWhere', 'orderBy', 'addOrderBy', 'take'])
      query[name] = () => query;
    query.getMany = () =>
      Promise.resolve([
        { payload: { event: 'payment.completed', data: { amount: 5000 } } },
        { payload: { event: 'payment.completed', data: { amount: 5 } } },
      ]);
    deliveries.createQueryBuilder.mockReturnValue(query);

    await service.replayEvents('endpoint-1', 'merchant-1', {
      from: '2026-01-01T00:00:00Z',
      to: '2026-01-02T00:00:00Z',
    });
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(deliveries.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: WebhookDeliveryStatus.SKIPPED,
        replayId: 'saved',
      }),
    );
  });

  it('counts skipped deliveries towards a finished replay', async () => {
    replays.findOneBy.mockResolvedValue({
      id: 'r',
      merchantId: 'merchant-1',
      totalEvents: 3,
      status: 'processing',
    });
    const query: any = {};
    for (const name of ['select', 'addSelect', 'where', 'groupBy'])
      query[name] = () => query;
    query.getRawMany = () =>
      Promise.resolve([
        { status: 'success', count: '1' },
        { status: 'skipped', count: '2' },
      ]);
    deliveries.createQueryBuilder.mockReturnValue(query);
    await expect(
      service.getReplayProgress('r', 'merchant-1'),
    ).resolves.toMatchObject({ status: 'completed', skipped: 2 });
  });

  it('validates filters on create and update, and clears them with null', async () => {
    const dto = {
      url: endpoint.url,
      events: ['payment.completed' as const],
      filter: 'secret = "x"',
    };
    await expect(service.create(dto, 'merchant-1')).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.update('endpoint-1', { filter: 'amount >' }, 'merchant-1'),
    ).rejects.toThrow(BadRequestException);
    expect(endpoints.save).not.toHaveBeenCalled();
    await expect(
      service.update('endpoint-1', { filter: null }, 'merchant-1'),
    ).resolves.toMatchObject({ filter: null });
  });
});
