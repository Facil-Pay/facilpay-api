import { createHmac } from 'crypto';
import { of } from 'rxjs';
import { WebhookDelivery } from './entities/webhook-delivery.entity';
import {
  getSerializer,
  resolveObjectReference,
  SUPPORTED_API_VERSIONS,
} from './payload-serializers';
import { WebhooksProcessor } from './webhooks.processor';
import { WebhooksService } from './webhooks.service';

describe('thin webhook payloads', () => {
  it.each(SUPPORTED_API_VERSIONS)(
    'contain only id, type, object and created in %s',
    (version) => {
      const payload = getSerializer(version).serializeThin(
        'payment.completed',
        { paymentId: 'p1', amount: 5 },
        'e1',
      );
      expect(payload).toEqual({
        id: 'e1',
        type: 'payment.completed',
        object: { type: 'payment', id: 'p1' },
        created: expect.any(String),
      });
    },
  );

  it.each([
    [
      'refund.issued',
      { payment: { id: 'p1' }, refund: { id: 'r1' } },
      { type: 'refund', id: 'r1' },
    ],
    ['refund.failed', { payment: { id: 'p1' } }, { type: 'payment', id: 'p1' }],
    [
      'checkout.session.expired',
      { sessionId: 's1' },
      { type: 'checkout_session', id: 's1' },
    ],
    [
      'recurring.paused',
      { planId: 'r1' },
      { type: 'recurring_payment', id: 'r1' },
    ],
    ['payout.completed', { payoutId: 'o1' }, { type: 'payout', id: 'o1' }],
  ])('references the object of %s', (event, data, expected) => {
    expect(resolveObjectReference(event, data)).toEqual(expected);
  });

  it('dispatches each style and shares one id between thin endpoints', async () => {
    const endpoints = [undefined, 'snapshot', 'thin', 'thin'].map(
      (payloadStyle) => ({
        events: ['payment.completed'],
        apiVersion: '2026-10-01',
        payloadStyle,
      }),
    );
    const service: any = Object.assign(
      Object.create(WebhooksService.prototype),
      {
        repo: { find: jest.fn().mockResolvedValue(endpoints) },
        dispatchEventToEndpoint: jest.fn(),
      },
    );
    await service.dispatchEventToMerchant('m1', 'payment.completed', {
      paymentId: 'p1',
    });
    const sent = service.dispatchEventToEndpoint.mock.calls.map(
      (call: any[]) => call[1],
    );
    expect(sent[0]).toMatchObject({
      event: 'payment.completed',
      data: { paymentId: 'p1' },
    });
    expect(sent[1]).toMatchObject({
      event: 'payment.completed',
      version: '2026-10-01',
    });
    expect(Object.keys(sent[2])).toEqual(['id', 'type', 'object', 'created']);
    expect(sent[3].id).toBe(sent[2].id);
  });

  it('are signed with the unchanged HMAC scheme', async () => {
    const payload = {
      id: 'e1',
      type: 'payment.completed',
      object: { type: 'payment', id: 'p1' },
      created: 'now',
    };
    const http = {
      post: jest.fn().mockReturnValue(of({ status: 200, data: 'ok' })),
    };
    const processor = new WebhooksProcessor(
      {
        findOne: jest.fn().mockResolvedValue(new WebhookDelivery()),
        save: jest.fn(),
      } as any,
      {
        findOne: jest
          .fn()
          .mockResolvedValue({
            id: 'w1',
            url: 'https://m.example',
            secret: 'whsec_t',
          }),
      } as any,
      http as any,
      { recordDeliverySuccess: jest.fn() } as any,
      {
        child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
      } as any,
    );
    await processor.process({
      data: { deliveryId: 'd', endpointId: 'w1', payload },
      attemptsMade: 0,
      opts: {},
    } as any);
    expect(http.post.mock.calls[0][2].headers).toMatchObject({
      'X-FacilPay-Event': 'payment.completed',
      'X-FacilPay-Signature': createHmac('sha256', 'whsec_t')
        .update(JSON.stringify(payload))
        .digest('hex'),
    });
  });
});
