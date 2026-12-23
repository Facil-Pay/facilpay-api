export enum RiskRule {
  VOLUME_SPIKE = 'VOLUME_SPIKE',
  HIGH_REFUND_RATE = 'HIGH_REFUND_RATE',
  HIGH_DISPUTE_RATE = 'HIGH_DISPUTE_RATE',
  HIGH_FAILED_PAYMENT_RATE = 'HIGH_FAILED_PAYMENT_RATE',
}

export interface RiskThresholds {
  /** Length of the evaluation window, in days. */
  windowDays: number;
  /** Length of the history before the window used as the volume baseline, in days. */
  baselineDays: number;
  /** Minimum captured (or attempted, for failures) payments before a rate rule can fire. */
  minPayments: number;
  /** Window volume must be at least this multiple of the baseline average for one window. */
  volumeSpikeMultiplier: number;
  /** Ignore volume spikes below this window volume (per currency). */
  volumeSpikeMinVolume: number;
  /** Refunded payments / captured payments in the window (0-1). */
  refundRate: number;
  /** Disputed payments / captured payments in the window (0-1). */
  disputeRate: number;
  /** Failed payments / (failed + captured) payments in the window (0-1). */
  failedPaymentRate: number;
}

export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
  windowDays: 7,
  baselineDays: 28,
  minPayments: 20,
  volumeSpikeMultiplier: 3,
  volumeSpikeMinVolume: 1000,
  refundRate: 0.1,
  disputeRate: 0.01,
  failedPaymentRate: 0.25,
};

/** Environment variable for each threshold. */
export const RISK_THRESHOLD_ENV: Record<keyof RiskThresholds, string> = {
  windowDays: 'RISK_REVIEW_WINDOW_DAYS',
  baselineDays: 'RISK_REVIEW_BASELINE_DAYS',
  minPayments: 'RISK_REVIEW_MIN_PAYMENTS',
  volumeSpikeMultiplier: 'RISK_REVIEW_VOLUME_SPIKE_MULTIPLIER',
  volumeSpikeMinVolume: 'RISK_REVIEW_VOLUME_SPIKE_MIN_VOLUME',
  refundRate: 'RISK_REVIEW_REFUND_RATE_THRESHOLD',
  disputeRate: 'RISK_REVIEW_DISPUTE_RATE_THRESHOLD',
  failedPaymentRate: 'RISK_REVIEW_FAILED_PAYMENT_RATE_THRESHOLD',
};

const RATE_KEYS: Array<keyof RiskThresholds> = [
  'refundRate',
  'disputeRate',
  'failedPaymentRate',
];
const INTEGER_KEYS: Array<keyof RiskThresholds> = [
  'windowDays',
  'baselineDays',
  'minPayments',
];

/**
 * Reads thresholds from configuration. Missing or invalid values fall back to
 * the defaults so a typo can never disable a rule silently.
 */
export function loadRiskThresholds(
  read: (name: string) => unknown,
): RiskThresholds {
  const thresholds = { ...DEFAULT_RISK_THRESHOLDS };
  for (const key of Object.keys(RISK_THRESHOLD_ENV) as Array<
    keyof RiskThresholds
  >) {
    const raw = read(RISK_THRESHOLD_ENV[key]);
    if (raw === undefined || raw === null || raw === '') continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) continue;
    if (RATE_KEYS.includes(key) && value > 1) continue;
    if (INTEGER_KEYS.includes(key) && !Number.isInteger(value)) continue;
    thresholds[key] = value;
  }
  return thresholds;
}

export interface CurrencyVolume {
  currency: string;
  windowVolume: number;
  baselineVolume: number;
}

/** Activity for one merchant over the evaluation window (and the baseline before it). */
export interface MerchantRiskMetrics {
  merchantId: string;
  windowStart: Date;
  windowEnd: Date;
  baselineStart: Date;
  capturedCount: number;
  failedCount: number;
  refundedCount: number;
  disputedCount: number;
  volumes: CurrencyVolume[];
}

/** Rule-specific values that made a rule fire. */
export interface RiskFlagDetails {
  /**
   * The value compared against the threshold. Null for a volume spike with no
   * baseline history (any volume above the minimum counts as a spike).
   */
  observed: number | null;
  threshold: number;
  [detail: string]: string | number | null;
}

/** The metric values that made a rule fire; stored on the review. */
export interface RiskFlagMetrics extends RiskFlagDetails {
  rule: RiskRule;
  windowStart: string;
  windowEnd: string;
}

export interface RiskFlag {
  rule: RiskRule;
  merchantId: string;
  metrics: RiskFlagMetrics;
}

function ratio(numerator: number, denominator: number): number {
  return denominator > 0 ? Number((numerator / denominator).toFixed(4)) : 0;
}

/** Evaluates every rule for one merchant. Pure: no I/O. */
export function evaluateRiskRules(
  metrics: MerchantRiskMetrics,
  thresholds: RiskThresholds,
): RiskFlag[] {
  const flags: RiskFlag[] = [];
  const base = {
    windowStart: metrics.windowStart.toISOString(),
    windowEnd: metrics.windowEnd.toISOString(),
  };
  const flag = (rule: RiskRule, details: RiskFlagDetails) =>
    flags.push({
      rule,
      merchantId: metrics.merchantId,
      metrics: { rule, ...base, ...details },
    });

  // Volume spike: compared per currency, never across currencies.
  const windowsInBaseline = thresholds.baselineDays / thresholds.windowDays;
  let worstSpike: {
    currency: string;
    windowVolume: number;
    baselineAverage: number;
    observed: number;
  } | null = null;
  for (const volume of metrics.volumes) {
    if (volume.windowVolume < thresholds.volumeSpikeMinVolume) continue;
    const baselineAverage =
      windowsInBaseline > 0 ? volume.baselineVolume / windowsInBaseline : 0;
    // A merchant with no history and a large window volume is itself a spike.
    const observed =
      baselineAverage > 0
        ? Number((volume.windowVolume / baselineAverage).toFixed(4))
        : Number.POSITIVE_INFINITY;
    if (observed < thresholds.volumeSpikeMultiplier) continue;
    if (!worstSpike || observed > worstSpike.observed) {
      worstSpike = {
        currency: volume.currency,
        windowVolume: volume.windowVolume,
        baselineAverage,
        observed,
      };
    }
  }
  if (worstSpike) {
    flag(RiskRule.VOLUME_SPIKE, {
      observed: Number.isFinite(worstSpike.observed)
        ? worstSpike.observed
        : null,
      threshold: thresholds.volumeSpikeMultiplier,
      currency: worstSpike.currency,
      windowVolume: worstSpike.windowVolume.toFixed(2),
      baselineAverageVolume: worstSpike.baselineAverage.toFixed(2),
      baselineStart: metrics.baselineStart.toISOString(),
      minVolume: thresholds.volumeSpikeMinVolume,
    });
  }

  if (metrics.capturedCount >= thresholds.minPayments) {
    const refundRate = ratio(metrics.refundedCount, metrics.capturedCount);
    if (refundRate >= thresholds.refundRate) {
      flag(RiskRule.HIGH_REFUND_RATE, {
        observed: refundRate,
        threshold: thresholds.refundRate,
        refundedPayments: metrics.refundedCount,
        capturedPayments: metrics.capturedCount,
      });
    }
    const disputeRate = ratio(metrics.disputedCount, metrics.capturedCount);
    if (disputeRate >= thresholds.disputeRate) {
      flag(RiskRule.HIGH_DISPUTE_RATE, {
        observed: disputeRate,
        threshold: thresholds.disputeRate,
        disputedPayments: metrics.disputedCount,
        capturedPayments: metrics.capturedCount,
      });
    }
  }

  const attempted = metrics.failedCount + metrics.capturedCount;
  if (attempted >= thresholds.minPayments) {
    const failedRate = ratio(metrics.failedCount, attempted);
    if (failedRate >= thresholds.failedPaymentRate) {
      flag(RiskRule.HIGH_FAILED_PAYMENT_RATE, {
        observed: failedRate,
        threshold: thresholds.failedPaymentRate,
        failedPayments: metrics.failedCount,
        attemptedPayments: attempted,
      });
    }
  }

  return flags;
}
