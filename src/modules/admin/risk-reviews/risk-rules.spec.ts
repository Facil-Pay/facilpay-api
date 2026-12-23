import {
  DEFAULT_RISK_THRESHOLDS,
  evaluateRiskRules,
  loadRiskThresholds,
  MerchantRiskMetrics,
  RiskRule,
  RiskThresholds,
} from './risk-rules';

const now = new Date('2026-12-21T00:00:00Z');
const windowStart = new Date('2026-12-14T00:00:00Z');
const baselineStart = new Date('2026-11-16T00:00:00Z');

function metrics(
  overrides: Partial<MerchantRiskMetrics> = {},
): MerchantRiskMetrics {
  return {
    merchantId: 'm1',
    windowStart,
    windowEnd: now,
    baselineStart,
    capturedCount: 100,
    failedCount: 0,
    refundedCount: 0,
    disputedCount: 0,
    volumes: [],
    ...overrides,
  };
}

const thresholds: RiskThresholds = { ...DEFAULT_RISK_THRESHOLDS };

describe('loadRiskThresholds', () => {
  it('uses defaults when nothing is configured', () => {
    expect(loadRiskThresholds(() => undefined)).toEqual(
      DEFAULT_RISK_THRESHOLDS,
    );
  });

  it('reads every threshold from its environment variable', () => {
    const env: Record<string, string> = {
      RISK_REVIEW_WINDOW_DAYS: '3',
      RISK_REVIEW_BASELINE_DAYS: '30',
      RISK_REVIEW_MIN_PAYMENTS: '5',
      RISK_REVIEW_VOLUME_SPIKE_MULTIPLIER: '2.5',
      RISK_REVIEW_VOLUME_SPIKE_MIN_VOLUME: '500',
      RISK_REVIEW_REFUND_RATE_THRESHOLD: '0.2',
      RISK_REVIEW_DISPUTE_RATE_THRESHOLD: '0.05',
      RISK_REVIEW_FAILED_PAYMENT_RATE_THRESHOLD: '0.4',
    };
    expect(loadRiskThresholds((name) => env[name])).toEqual({
      windowDays: 3,
      baselineDays: 30,
      minPayments: 5,
      volumeSpikeMultiplier: 2.5,
      volumeSpikeMinVolume: 500,
      refundRate: 0.2,
      disputeRate: 0.05,
      failedPaymentRate: 0.4,
    });
  });

  it('ignores invalid values instead of disabling a rule', () => {
    const env: Record<string, string> = {
      RISK_REVIEW_WINDOW_DAYS: '1.5',
      RISK_REVIEW_MIN_PAYMENTS: '-1',
      RISK_REVIEW_REFUND_RATE_THRESHOLD: '1.5',
      RISK_REVIEW_DISPUTE_RATE_THRESHOLD: 'abc',
      RISK_REVIEW_FAILED_PAYMENT_RATE_THRESHOLD: '0',
    };
    expect(loadRiskThresholds((name) => env[name])).toEqual(
      DEFAULT_RISK_THRESHOLDS,
    );
  });
});

describe('evaluateRiskRules', () => {
  it('raises nothing for a healthy merchant', () => {
    expect(
      evaluateRiskRules(
        metrics({
          refundedCount: 2,
          disputedCount: 0,
          failedCount: 5,
          volumes: [
            { currency: 'USDC', windowVolume: 2000, baselineVolume: 8000 },
          ],
        }),
        thresholds,
      ),
    ).toEqual([]);
  });

  it('flags a volume spike against the baseline average and records the metrics', () => {
    // Baseline 4000 over 28 days = 1000 per 7-day window; 3500 is 3.5x.
    const [flag] = evaluateRiskRules(
      metrics({
        volumes: [
          { currency: 'USDC', windowVolume: 3500, baselineVolume: 4000 },
        ],
      }),
      thresholds,
    );
    expect(flag).toEqual({
      rule: RiskRule.VOLUME_SPIKE,
      merchantId: 'm1',
      metrics: {
        rule: RiskRule.VOLUME_SPIKE,
        windowStart: windowStart.toISOString(),
        windowEnd: now.toISOString(),
        observed: 3.5,
        threshold: 3,
        currency: 'USDC',
        windowVolume: '3500.00',
        baselineAverageVolume: '1000.00',
        baselineStart: baselineStart.toISOString(),
        minVolume: 1000,
      },
    });
  });

  it('compares volume per currency and reports the worst spike', () => {
    const flags = evaluateRiskRules(
      metrics({
        volumes: [
          { currency: 'USDC', windowVolume: 3200, baselineVolume: 4000 },
          { currency: 'XLM', windowVolume: 5000, baselineVolume: 4000 },
        ],
      }),
      thresholds,
    );
    expect(flags).toHaveLength(1);
    expect(flags[0].metrics).toMatchObject({ currency: 'XLM', observed: 5 });
  });

  it('treats large volume with no history as a spike, but ignores small volume', () => {
    const [flag] = evaluateRiskRules(
      metrics({
        volumes: [{ currency: 'USDC', windowVolume: 1500, baselineVolume: 0 }],
      }),
      thresholds,
    );
    expect(flag.rule).toBe(RiskRule.VOLUME_SPIKE);
    expect(flag.metrics.observed).toBeNull();

    expect(
      evaluateRiskRules(
        metrics({
          volumes: [{ currency: 'USDC', windowVolume: 900, baselineVolume: 0 }],
        }),
        thresholds,
      ),
    ).toEqual([]);
  });

  it('flags high refund and dispute rates at the threshold', () => {
    const flags = evaluateRiskRules(
      metrics({ refundedCount: 10, disputedCount: 1 }),
      thresholds,
    );
    expect(flags.map((f) => f.rule)).toEqual([
      RiskRule.HIGH_REFUND_RATE,
      RiskRule.HIGH_DISPUTE_RATE,
    ]);
    expect(flags[0].metrics).toMatchObject({
      observed: 0.1,
      threshold: 0.1,
      refundedPayments: 10,
      capturedPayments: 100,
    });
    expect(flags[1].metrics).toMatchObject({
      observed: 0.01,
      threshold: 0.01,
      disputedPayments: 1,
    });
  });

  it('needs the minimum number of payments before rate rules fire', () => {
    expect(
      evaluateRiskRules(
        metrics({
          capturedCount: 10,
          refundedCount: 10,
          disputedCount: 10,
          failedCount: 5,
        }),
        thresholds,
      ),
    ).toEqual([]);
  });

  it('flags a high failed-payment rate over attempted payments', () => {
    const [flag] = evaluateRiskRules(
      metrics({ capturedCount: 30, failedCount: 10 }),
      thresholds,
    );
    expect(flag.rule).toBe(RiskRule.HIGH_FAILED_PAYMENT_RATE);
    expect(flag.metrics).toMatchObject({
      observed: 0.25,
      failedPayments: 10,
      attemptedPayments: 40,
    });
  });

  it('honours custom thresholds', () => {
    const strict = { ...thresholds, refundRate: 0.02 };
    expect(
      evaluateRiskRules(metrics({ refundedCount: 2 }), strict).map(
        (f) => f.rule,
      ),
    ).toEqual([RiskRule.HIGH_REFUND_RATE]);
  });
});
