import { Agent } from 'https';
import { of } from 'rxjs';
import { WebhooksProcessor } from './webhooks.processor';
import {
  WebhookDelivery,
  WebhookDeliveryStatus,
} from './entities/webhook-delivery.entity';

describe('WebhooksProcessor mTLS client certificates', () => {
  const payload = { event: 'payment.completed', data: { id: 'p1' } };
  const job = {
    data: { deliveryId: 'd1', endpointId: 'e1', payload },
    attemptsMade: 0,
    opts: { attempts: 6 },
  } as any;
  const logger = {
    child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  };

  function build(
    certs: { getHttpsAgent: jest.Mock } | undefined,
    endpoint: Record<string, unknown> = {},
  ) {
    const http = {
      post: jest.fn().mockReturnValue(of({ status: 200, data: 'ok' })),
    };
    const deliveries = {
      findOne: jest.fn().mockResolvedValue(new WebhookDelivery()),
      save: jest.fn(),
    };
    const webhooksService = {
      recordDeliverySuccess: jest.fn(),
      recordDeliveryFailure: jest.fn(),
    };
    const processor = new WebhooksProcessor(
      deliveries as any,
      {
        findOne: jest.fn().mockResolvedValue({
          id: 'e1',
          url: 'https://bank.example/hook',
          secret: 'whsec',
          ...endpoint,
        }),
        update: jest.fn(),
      } as any,
      http as any,
      webhooksService as any,
      logger as any,
      {
        deliver: jest.fn().mockResolvedValue({ status: 200, data: 'ok' }),
      },
      undefined,
      certs as any,
    );
    return { processor, http, deliveries, webhooksService };
  }

  it('presents the endpoint client certificate through an https agent', async () => {
    const agent = new Agent();
    const certs = { getHttpsAgent: jest.fn().mockResolvedValue(agent) };
    const { processor, http } = build(certs);

    await processor.process(job);

    expect(certs.getHttpsAgent).toHaveBeenCalledWith('e1');
    expect(http.post.mock.calls[0][2].httpsAgent).toBe(agent);
    agent.destroy();
  });

  it('sends without an agent when no certificate is configured', async () => {
    const { processor, http } = build({
      getHttpsAgent: jest.fn().mockResolvedValue(undefined),
    });
    await processor.process(job);
    expect(http.post.mock.calls[0][2]).not.toHaveProperty('httpsAgent');
  });

  it('does not look up certificates for AWS destinations', async () => {
    const certs = { getHttpsAgent: jest.fn() };
    const { processor } = build(certs, { destinationType: 'sqs' });
    await processor.process(job);
    expect(certs.getHttpsAgent).not.toHaveBeenCalled();
  });

  it('fails the delivery (for retry) instead of sending without the certificate', async () => {
    const certs = {
      getHttpsAgent: jest
        .fn()
        .mockRejectedValue(
          new Error('Unsupported state or unable to authenticate data'),
        ),
    };
    const { processor, http, deliveries, webhooksService } = build(certs);

    await expect(processor.process(job)).rejects.toThrow(
      'unable to authenticate',
    );

    expect(http.post).not.toHaveBeenCalled();
    expect(webhooksService.recordDeliveryFailure).toHaveBeenCalled();
    expect(deliveries.save.mock.calls.at(-1)[0].status).toBe(
      WebhookDeliveryStatus.FAILED,
    );
  });
});
