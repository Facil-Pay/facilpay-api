import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  MerchantRiskReview,
  RiskReviewStatus,
} from './merchant-risk-review.entity';
import { RiskRule } from './risk-rules';
import { RiskReviewsService, toRiskReviewView } from './risk-reviews.service';

const merchantId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const reviewId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const now = new Date('2026-12-21T00:00:00Z');
const admin = { id: 'admin-1', ipAddress: '10.0.0.1', userAgent: 'jest' };

function review(
  overrides: Partial<MerchantRiskReview> = {},
): MerchantRiskReview {
  return Object.assign(new MerchantRiskReview(), {
    id: reviewId,
    merchantId,
    rule: RiskRule.HIGH_REFUND_RATE,
    status: RiskReviewStatus.OPEN,
    metrics: {
      rule: RiskRule.HIGH_REFUND_RATE,
      windowStart: 'a',
      windowEnd: 'b',
      observed: 0.2,
      threshold: 0.1,
    },
    triggerCount: 1,
    lastTriggeredAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

function setup(
  options: {
    env?: Record<string, string>;
    existing?: MerchantRiskReview | null;
    recentlyResolved?: number;
  } = {},
) {
  const updateExecute = jest.fn().mockResolvedValue({ affected: 1 });
  const updateBuilder: any = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: updateExecute,
  };
  const countBuilder: any = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(options.recentlyResolved ?? 0),
  };
  const txRepo = {
    findOne: jest.fn(),
    save: jest.fn(async (value: MerchantRiskReview) => value),
  };
  const manager = { getRepository: jest.fn(() => txRepo) };
  const reviewRepo: any = {
    findOne: jest.fn().mockResolvedValue(options.existing ?? null),
    findAndCount: jest.fn().mockResolvedValue([[review()], 1]),
    create: jest.fn((value) => Object.assign(new MerchantRiskReview(), value)),
    save: jest.fn(async (value) => ({
      ...value,
      id: reviewId,
      createdAt: now,
      updatedAt: now,
    })),
    createQueryBuilder: jest.fn((alias?: string) =>
      alias ? countBuilder : updateBuilder,
    ),
    manager: {
      transaction: jest.fn(async (cb: (m: unknown) => unknown) => cb(manager)),
    },
  };
  const dataSource = { query: jest.fn().mockResolvedValue([]) };
  const env = options.env ?? {};
  const configService = { get: jest.fn((name: string) => env[name]) };
  const auditLogsService = { record: jest.fn().mockResolvedValue({}) };
  const service = new RiskReviewsService(
    reviewRepo,
    dataSource as any,
    configService as any,
    auditLogsService as any,
  );
  return {
    service,
    reviewRepo,
    dataSource,
    auditLogsService,
    txRepo,
    manager,
    updateBuilder,
    countBuilder,
  };
}

/** Rows as returned by the three aggregate queries, in order. */
function mockActivity(
  dataSource: { query: jest.Mock },
  payments: object[],
  refunds: object[] = [],
  disputes: object[] = [],
) {
  dataSource.query
    .mockResolvedValueOnce(payments)
    .mockResolvedValueOnce(refunds)
    .mockResolvedValueOnce(disputes);
}

describe('RiskReviewsService.evaluate', () => {
  it('creates an OPEN review with the triggering metrics and audit-logs the flag', async () => {
    const { service, dataSource, reviewRepo, auditLogsService } = setup();
    mockActivity(
      dataSource,
      [
        {
          merchantId,
          currency: 'USDC',
          capturedCount: 50,
          failedCount: 0,
          windowVolume: '500',
          baselineVolume: '2000',
        },
      ],
      [{ merchantId, count: 9 }],
    );

    const summary = await service.evaluate({ now });

    expect(summary).toMatchObject({
      evaluatedMerchants: 1,
      flagsRaised: 1,
      reviewsCreated: 1,
      reviewsUpdated: 0,
    });
    const created = reviewRepo.save.mock.calls[0][0];
    expect(created).toMatchObject({
      merchantId,
      rule: RiskRule.HIGH_REFUND_RATE,
      status: RiskReviewStatus.OPEN,
      triggerCount: 1,
      lastTriggeredAt: now,
      metrics: {
        rule: RiskRule.HIGH_REFUND_RATE,
        observed: 0.18,
        threshold: 0.1,
        refundedPayments: 9,
        capturedPayments: 50,
        windowStart: '2026-12-14T00:00:00.000Z',
        windowEnd: '2026-12-21T00:00:00.000Z',
      },
    });
    expect(auditLogsService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorType: 'system',
        action: 'risk_review.flagged',
        resourceId: reviewId,
      }),
    );
  });

  it('passes the configured window to the metrics queries', async () => {
    const { service, dataSource } = setup({
      env: { RISK_REVIEW_WINDOW_DAYS: '1', RISK_REVIEW_BASELINE_DAYS: '7' },
    });
    await service.evaluate({ now, merchantId });

    const [paymentSql, paymentParams] = dataSource.query.mock.calls[0];
    expect(paymentParams.slice(0, 3)).toEqual([
      new Date('2026-12-13T00:00:00Z'),
      new Date('2026-12-20T00:00:00Z'),
      now,
    ]);
    expect(paymentSql).toContain('AND p."merchantId" = $6');
    expect(paymentParams[5]).toBe(merchantId);
    expect(dataSource.query.mock.calls[1][1]).toEqual([
      new Date('2026-12-20T00:00:00Z'),
      now,
      merchantId,
    ]);
  });

  it('updates the existing active review instead of creating a duplicate', async () => {
    const { service, dataSource, reviewRepo, updateBuilder } = setup({
      existing: review(),
    });
    mockActivity(
      dataSource,
      [
        {
          merchantId,
          currency: 'USDC',
          capturedCount: 50,
          failedCount: 0,
          windowVolume: '500',
          baselineVolume: '2000',
        },
      ],
      [{ merchantId, count: 9 }],
    );

    const summary = await service.evaluate({ now });

    expect(summary).toMatchObject({ reviewsCreated: 0, reviewsUpdated: 1 });
    expect(reviewRepo.save).not.toHaveBeenCalled();
    expect(updateBuilder.set).toHaveBeenCalledWith(
      expect.objectContaining({
        lastTriggeredAt: now,
        metrics: expect.objectContaining({ observed: 0.18 }),
      }),
    );
    expect(updateBuilder.where).toHaveBeenCalledWith('id = :id', {
      id: reviewId,
    });
  });

  it('does not re-flag a rule an admin resolved within the last window', async () => {
    const { service, dataSource, reviewRepo } = setup({ recentlyResolved: 1 });
    mockActivity(
      dataSource,
      [
        {
          merchantId,
          currency: 'USDC',
          capturedCount: 50,
          failedCount: 0,
          windowVolume: '500',
          baselineVolume: '2000',
        },
      ],
      [{ merchantId, count: 9 }],
    );

    const summary = await service.evaluate({ now });

    expect(summary).toMatchObject({
      flagsRaised: 1,
      reviewsCreated: 0,
      skippedRecentlyResolved: 1,
    });
    expect(reviewRepo.save).not.toHaveBeenCalled();
  });

  it('falls back to updating when a concurrent run inserted the review first', async () => {
    const { service, dataSource, reviewRepo, updateBuilder } = setup();
    reviewRepo.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(review());
    reviewRepo.save.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key'), { code: '23505' }),
    );
    mockActivity(
      dataSource,
      [
        {
          merchantId,
          currency: 'USDC',
          capturedCount: 50,
          failedCount: 0,
          windowVolume: '500',
          baselineVolume: '2000',
        },
      ],
      [{ merchantId, count: 9 }],
    );

    const summary = await service.evaluate({ now });

    expect(summary).toMatchObject({ reviewsCreated: 0, reviewsUpdated: 1 });
    expect(updateBuilder.execute).toHaveBeenCalled();
  });

  it('audit-logs manual evaluation runs', async () => {
    const { service, auditLogsService } = setup();
    await service.evaluate({ now, actor: admin });
    expect(auditLogsService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin-1',
        actorType: 'user',
        action: 'admin.risk_review.evaluation_run',
      }),
    );
  });

  it('skips the hourly run when disabled by config', async () => {
    const { service, dataSource } = setup({
      env: { RISK_REVIEW_SCHEDULE_ENABLED: 'false' },
    });
    await service.scheduledEvaluation();
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});

describe('RiskReviewsService queue and actions', () => {
  it('lists the active queue oldest first with links to metrics and actions', async () => {
    const { service, reviewRepo } = setup();
    const result = await service.list({ page: 2, limit: 10 });

    const options = reviewRepo.findAndCount.mock.calls[0][0];
    expect(options.where.status.value).toEqual([
      RiskReviewStatus.OPEN,
      RiskReviewStatus.ESCALATED,
    ]);
    expect(options).toMatchObject({
      order: { createdAt: 'ASC', id: 'ASC' },
      skip: 10,
      take: 10,
    });
    expect(result.total).toBe(1);
    expect(result.data[0].links).toEqual({
      self: `/v1/admin/risk-reviews/${reviewId}`,
      metrics: `/v1/admin/risk-reviews/${reviewId}/metrics`,
      resolve: `/v1/admin/risk-reviews/${reviewId}/resolve`,
      escalate: `/v1/admin/risk-reviews/${reviewId}/escalate`,
    });
  });

  it('filters by status, rule and merchant', async () => {
    const { service, reviewRepo } = setup();
    await service.list({
      status: RiskReviewStatus.RESOLVED,
      rule: RiskRule.VOLUME_SPIKE,
      merchantId,
    });
    expect(reviewRepo.findAndCount.mock.calls[0][0].where).toEqual({
      status: RiskReviewStatus.RESOLVED,
      rule: RiskRule.VOLUME_SPIKE,
      merchantId,
    });
  });

  it('resolves a review and writes the audit log in the same transaction', async () => {
    const { service, txRepo, auditLogsService, manager } = setup();
    txRepo.findOne.mockResolvedValue(
      review({ status: RiskReviewStatus.ESCALATED }),
    );

    const result = await service.resolve(
      reviewId,
      'Verified with merchant',
      admin,
    );

    expect(txRepo.findOne).toHaveBeenCalledWith({
      where: { id: reviewId },
      lock: { mode: 'pessimistic_write' },
    });
    expect(result).toMatchObject({
      status: RiskReviewStatus.RESOLVED,
      resolvedBy: 'admin-1',
      resolutionNote: 'Verified with merchant',
    });
    expect(result.resolvedAt).toBeInstanceOf(Date);
    expect(auditLogsService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin-1',
        action: 'admin.risk_review.resolved',
        resourceType: 'merchant_risk_review',
        resourceId: reviewId,
        ipAddress: '10.0.0.1',
        metadata: expect.objectContaining({
          previousStatus: 'ESCALATED',
          status: 'RESOLVED',
          note: 'Verified with merchant',
        }),
      }),
      manager,
    );
  });

  it('escalates only OPEN reviews', async () => {
    const { service, txRepo, auditLogsService } = setup();
    txRepo.findOne.mockResolvedValueOnce(review());
    const escalated = await service.escalate(
      reviewId,
      'Needs compliance',
      admin,
    );
    expect(escalated).toMatchObject({
      status: RiskReviewStatus.ESCALATED,
      escalatedBy: 'admin-1',
      escalationNote: 'Needs compliance',
    });
    expect(auditLogsService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.risk_review.escalated' }),
      expect.anything(),
    );

    txRepo.findOne.mockResolvedValueOnce(
      review({ status: RiskReviewStatus.ESCALATED }),
    );
    await expect(
      service.escalate(reviewId, 'again', admin),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to resolve twice and does not audit-log a failed action', async () => {
    const { service, txRepo, auditLogsService } = setup();
    txRepo.findOne.mockResolvedValue(
      review({ status: RiskReviewStatus.RESOLVED }),
    );
    await expect(
      service.resolve(reviewId, 'dup', admin),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(auditLogsService.record).not.toHaveBeenCalled();
  });

  it('returns 404 for unknown reviews', async () => {
    const { service, txRepo, reviewRepo } = setup();
    txRepo.findOne.mockResolvedValue(null);
    await expect(service.resolve(reviewId, 'x', admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    reviewRepo.findOne.mockResolvedValue(null);
    await expect(service.get(reviewId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('shows the triggered metrics next to the current evaluation', async () => {
    const { service, reviewRepo, dataSource } = setup();
    reviewRepo.findOne.mockResolvedValue(review());
    mockActivity(
      dataSource,
      [
        {
          merchantId,
          currency: 'USDC',
          capturedCount: 40,
          failedCount: 2,
          windowVolume: '400',
          baselineVolume: '1600',
        },
      ],
      [{ merchantId, count: 2 }],
    );

    const view = await service.getMetrics(reviewId, now);

    expect(view.triggered).toEqual(review().metrics);
    // 2/40 = 0.05 is now below the 0.1 threshold.
    expect(view.current).toBeNull();
    expect(view.currentActivity).toEqual({
      windowStart: '2026-12-14T00:00:00.000Z',
      windowEnd: '2026-12-21T00:00:00.000Z',
      capturedPayments: 40,
      failedPayments: 2,
      refundedPayments: 2,
      disputedPayments: 0,
      volumes: [
        { currency: 'USDC', windowVolume: '400.00', baselineVolume: '1600.00' },
      ],
    });
  });
});

describe('toRiskReviewView', () => {
  it('keeps the stored fields and adds links', () => {
    const view = toRiskReviewView(review());
    expect(view.id).toBe(reviewId);
    expect(view.metrics.observed).toBe(0.2);
    expect(view.links.metrics).toBe(
      `/v1/admin/risk-reviews/${reviewId}/metrics`,
    );
  });
});
