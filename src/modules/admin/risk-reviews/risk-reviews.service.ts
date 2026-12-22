import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  In,
  Repository,
} from 'typeorm';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { PaymentStatus } from '../../payments/payment.entity';
import {
  ACTIVE_RISK_REVIEW_STATUSES,
  MerchantRiskReview,
  RiskReviewStatus,
} from './merchant-risk-review.entity';
import {
  evaluateRiskRules,
  loadRiskThresholds,
  MerchantRiskMetrics,
  RiskFlag,
  RiskFlagMetrics,
  RiskThresholds,
} from './risk-rules';
import { ListRiskReviewsDto } from './dto/list-risk-reviews.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const UNIQUE_VIOLATION = '23505';

const CAPTURED_STATUSES = [
  PaymentStatus.COMPLETED,
  PaymentStatus.PARTIALLY_REFUNDED,
  PaymentStatus.REFUNDED,
];

export interface RiskReviewActor {
  id: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface RiskReviewLinks {
  self: string;
  metrics: string;
  resolve: string;
  escalate: string;
}

export type RiskReviewView = MerchantRiskReview & { links: RiskReviewLinks };

export interface RiskEvaluationSummary {
  evaluatedAt: string;
  evaluatedMerchants: number;
  flagsRaised: number;
  reviewsCreated: number;
  reviewsUpdated: number;
  skippedRecentlyResolved: number;
  thresholds: RiskThresholds;
}

export interface RiskReviewMetricsView {
  reviewId: string;
  merchantId: string;
  rule: string;
  /** The metrics that raised (or last re-raised) the flag. */
  triggered: RiskFlagMetrics;
  /** The same rule evaluated now over the latest window; null when it no longer fires. */
  current: RiskFlagMetrics | null;
  /** The merchant's raw activity for the latest window. */
  currentActivity: {
    windowStart: string;
    windowEnd: string;
    capturedPayments: number;
    failedPayments: number;
    refundedPayments: number;
    disputedPayments: number;
    volumes: Array<{
      currency: string;
      windowVolume: string;
      baselineVolume: string;
    }>;
  };
  thresholds: RiskThresholds;
}

type Outcome = 'created' | 'updated' | 'skipped';

@Injectable()
export class RiskReviewsService {
  private readonly logger = new Logger(RiskReviewsService.name);
  private running = false;

  constructor(
    @InjectRepository(MerchantRiskReview)
    private readonly reviewRepo: Repository<MerchantRiskReview>,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  /** Current thresholds; read on each use so config reloads take effect. */
  getThresholds(): RiskThresholds {
    return loadRiskThresholds((name) => this.configService.get(name));
  }

  @Cron(CronExpression.EVERY_HOUR)
  async scheduledEvaluation(): Promise<void> {
    if (this.configService.get('RISK_REVIEW_SCHEDULE_ENABLED') === 'false')
      return;
    if (this.running) return;
    this.running = true;
    try {
      const summary = await this.evaluate();
      if (summary.flagsRaised > 0) {
        this.logger.log(
          `Risk evaluation raised ${summary.flagsRaised} flag(s) across ${summary.evaluatedMerchants} merchant(s)`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Scheduled risk evaluation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * Evaluates every rule for every merchant with recent activity (or one
   * merchant) and records flags in the review queue.
   */
  async evaluate(
    options: { merchantId?: string; now?: Date; actor?: RiskReviewActor } = {},
  ): Promise<RiskEvaluationSummary> {
    const now = options.now ?? new Date();
    const thresholds = this.getThresholds();
    const metrics = await this.collectMetrics(
      now,
      thresholds,
      options.merchantId,
    );

    const summary: RiskEvaluationSummary = {
      evaluatedAt: now.toISOString(),
      evaluatedMerchants: metrics.size,
      flagsRaised: 0,
      reviewsCreated: 0,
      reviewsUpdated: 0,
      skippedRecentlyResolved: 0,
      thresholds,
    };

    for (const merchantMetrics of metrics.values()) {
      for (const flag of evaluateRiskRules(merchantMetrics, thresholds)) {
        summary.flagsRaised += 1;
        const outcome = await this.recordFlag(flag, now, thresholds);
        if (outcome === 'created') summary.reviewsCreated += 1;
        else if (outcome === 'updated') summary.reviewsUpdated += 1;
        else summary.skippedRecentlyResolved += 1;
      }
    }

    if (options.actor) {
      await this.auditLogsService.record({
        actorId: options.actor.id,
        actorType: 'user',
        action: 'admin.risk_review.evaluation_run',
        resourceType: 'merchant_risk_review',
        resourceId: null,
        ipAddress: options.actor.ipAddress,
        userAgent: options.actor.userAgent,
        metadata: {
          merchantId: options.merchantId ?? null,
          evaluatedMerchants: summary.evaluatedMerchants,
          flagsRaised: summary.flagsRaised,
          reviewsCreated: summary.reviewsCreated,
          reviewsUpdated: summary.reviewsUpdated,
        },
      });
    }

    return summary;
  }

  async list(dto: ListRiskReviewsDto): Promise<{
    data: RiskReviewView[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 25;
    const where: FindOptionsWhere<MerchantRiskReview> = {
      status: dto.status ?? In(ACTIVE_RISK_REVIEW_STATUSES),
    };
    if (dto.rule) where.rule = dto.rule;
    if (dto.merchantId) where.merchantId = dto.merchantId;

    const [rows, total] = await this.reviewRepo.findAndCount({
      where,
      // Oldest first: a queue is worked from the front.
      order: { createdAt: 'ASC', id: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      data: rows.map((row) => toRiskReviewView(row)),
      total,
      page,
      limit,
    };
  }

  async get(id: string): Promise<RiskReviewView> {
    return toRiskReviewView(await this.findOrFail(id));
  }

  /** The metrics behind a flag, next to the same rule evaluated over the latest window. */
  async getMetrics(
    id: string,
    now: Date = new Date(),
  ): Promise<RiskReviewMetricsView> {
    const review = await this.findOrFail(id);
    const thresholds = this.getThresholds();
    const metrics =
      (await this.collectMetrics(now, thresholds, review.merchantId)).get(
        review.merchantId,
      ) ?? emptyMetrics(review.merchantId, now, thresholds);
    const current = evaluateRiskRules(metrics, thresholds).find(
      (flag) => flag.rule === review.rule,
    );

    return {
      reviewId: review.id,
      merchantId: review.merchantId,
      rule: review.rule,
      triggered: review.metrics,
      current: current?.metrics ?? null,
      currentActivity: {
        windowStart: metrics.windowStart.toISOString(),
        windowEnd: metrics.windowEnd.toISOString(),
        capturedPayments: metrics.capturedCount,
        failedPayments: metrics.failedCount,
        refundedPayments: metrics.refundedCount,
        disputedPayments: metrics.disputedCount,
        volumes: metrics.volumes.map((volume) => ({
          currency: volume.currency,
          windowVolume: volume.windowVolume.toFixed(2),
          baselineVolume: volume.baselineVolume.toFixed(2),
        })),
      },
      thresholds,
    };
  }

  resolve(
    id: string,
    note: string,
    actor: RiskReviewActor,
  ): Promise<RiskReviewView> {
    return this.transition(id, RiskReviewStatus.RESOLVED, note, actor);
  }

  escalate(
    id: string,
    note: string,
    actor: RiskReviewActor,
  ): Promise<RiskReviewView> {
    return this.transition(id, RiskReviewStatus.ESCALATED, note, actor);
  }

  private async transition(
    id: string,
    target: RiskReviewStatus.RESOLVED | RiskReviewStatus.ESCALATED,
    note: string,
    actor: RiskReviewActor,
  ): Promise<RiskReviewView> {
    const allowedFrom =
      target === RiskReviewStatus.RESOLVED
        ? ACTIVE_RISK_REVIEW_STATUSES
        : [RiskReviewStatus.OPEN];

    const saved = await this.reviewRepo.manager.transaction(
      async (manager: EntityManager) => {
        const repo = manager.getRepository(MerchantRiskReview);
        const review = await repo.findOne({
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!review) throw new NotFoundException('Risk review not found');
        if (!allowedFrom.includes(review.status)) {
          throw new ConflictException(
            `Cannot ${target === RiskReviewStatus.RESOLVED ? 'resolve' : 'escalate'} a review that is ${review.status}`,
          );
        }

        const previousStatus = review.status;
        const at = new Date();
        review.status = target;
        if (target === RiskReviewStatus.RESOLVED) {
          review.resolvedAt = at;
          review.resolvedBy = actor.id;
          review.resolutionNote = note;
        } else {
          review.escalatedAt = at;
          review.escalatedBy = actor.id;
          review.escalationNote = note;
        }
        const updated = await repo.save(review);

        // Written in the same transaction: no action without its audit record.
        await this.auditLogsService.record(
          {
            actorId: actor.id,
            actorType: 'user',
            action:
              target === RiskReviewStatus.RESOLVED
                ? 'admin.risk_review.resolved'
                : 'admin.risk_review.escalated',
            resourceType: 'merchant_risk_review',
            resourceId: review.id,
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
            metadata: {
              merchantId: review.merchantId,
              rule: review.rule,
              previousStatus,
              status: target,
              note,
            },
          },
          manager,
        );
        return updated;
      },
    );

    return toRiskReviewView(saved);
  }

  private async recordFlag(
    flag: RiskFlag,
    now: Date,
    thresholds: RiskThresholds,
  ): Promise<Outcome> {
    const active = await this.reviewRepo.findOne({
      where: {
        merchantId: flag.merchantId,
        rule: flag.rule,
        status: In(ACTIVE_RISK_REVIEW_STATUSES),
      },
    });
    if (active) {
      await this.refreshActive(active.id, flag, now);
      return 'updated';
    }

    // Don't re-flag the same evidence an admin just cleared: wait one window.
    const cooldownStart = new Date(
      now.getTime() - thresholds.windowDays * DAY_MS,
    );
    const recentlyResolved = await this.reviewRepo
      .createQueryBuilder('review')
      .where('review.merchantId = :merchantId', { merchantId: flag.merchantId })
      .andWhere('review.rule = :rule', { rule: flag.rule })
      .andWhere('review.status = :status', {
        status: RiskReviewStatus.RESOLVED,
      })
      .andWhere('review.resolvedAt > :cooldownStart', { cooldownStart })
      .getCount();
    if (recentlyResolved > 0) return 'skipped';

    try {
      const review = await this.reviewRepo.save(
        this.reviewRepo.create({
          merchantId: flag.merchantId,
          rule: flag.rule,
          status: RiskReviewStatus.OPEN,
          metrics: flag.metrics,
          triggerCount: 1,
          lastTriggeredAt: now,
        }),
      );
      await this.auditLogsService.record({
        actorId: null,
        actorType: 'system',
        action: 'risk_review.flagged',
        resourceType: 'merchant_risk_review',
        resourceId: review.id,
        metadata: {
          merchantId: flag.merchantId,
          rule: flag.rule,
          metrics: flag.metrics,
        },
      });
      return 'created';
    } catch (error) {
      // Another evaluation inserted the active review first: update that one instead.
      if ((error as { code?: string })?.code !== UNIQUE_VIOLATION) throw error;
      const winner = await this.reviewRepo.findOne({
        where: {
          merchantId: flag.merchantId,
          rule: flag.rule,
          status: In(ACTIVE_RISK_REVIEW_STATUSES),
        },
      });
      if (!winner) throw error;
      await this.refreshActive(winner.id, flag, now);
      return 'updated';
    }
  }

  private async refreshActive(
    id: string,
    flag: RiskFlag,
    now: Date,
  ): Promise<void> {
    await this.reviewRepo
      .createQueryBuilder()
      .update(MerchantRiskReview)
      .set({
        metrics: flag.metrics,
        lastTriggeredAt: now,
        triggerCount: () => '"triggerCount" + 1',
      })
      .where('id = :id', { id })
      .execute();
  }

  private async findOrFail(id: string): Promise<MerchantRiskReview> {
    const review = await this.reviewRepo.findOne({ where: { id } });
    if (!review) throw new NotFoundException('Risk review not found');
    return review;
  }

  /** Aggregates payment, refund and dispute activity per merchant. */
  async collectMetrics(
    now: Date,
    thresholds: RiskThresholds,
    merchantId?: string,
  ): Promise<Map<string, MerchantRiskMetrics>> {
    const windowEnd = now;
    const windowStart = new Date(
      now.getTime() - thresholds.windowDays * DAY_MS,
    );
    const baselineStart = new Date(
      windowStart.getTime() - thresholds.baselineDays * DAY_MS,
    );

    const paymentParams: unknown[] = [
      baselineStart,
      windowStart,
      windowEnd,
      CAPTURED_STATUSES,
      PaymentStatus.FAILED,
    ];
    if (merchantId) paymentParams.push(merchantId);
    const eventParams: unknown[] = [windowStart, windowEnd];
    if (merchantId) eventParams.push(merchantId);

    // "createdAt" columns are UTC timestamps without zone, as in analytics.
    const inWindow = `p."createdAt" >= ($2::timestamptz AT TIME ZONE 'UTC')`;
    const [paymentRows, refundRows, disputeRows] = await Promise.all([
      this.dataSource.query<Array<Record<string, string | number>>>(
        `SELECT p."merchantId"::text AS "merchantId",
                p."currency" AS currency,
                COUNT(*) FILTER (WHERE p."status" = ANY($4) AND ${inWindow})::int AS "capturedCount",
                COUNT(*) FILTER (WHERE p."status" = $5 AND ${inWindow})::int AS "failedCount",
                COALESCE(SUM(p."amount") FILTER (WHERE p."status" = ANY($4) AND ${inWindow}), 0)::text AS "windowVolume",
                COALESCE(SUM(p."amount") FILTER (WHERE p."status" = ANY($4) AND NOT (${inWindow})), 0)::text AS "baselineVolume"
           FROM "payments" p
          WHERE p."merchantId" IS NOT NULL
            AND p."createdAt" >= ($1::timestamptz AT TIME ZONE 'UTC')
            AND p."createdAt" < ($3::timestamptz AT TIME ZONE 'UTC')
            ${merchantId ? 'AND p."merchantId" = $6' : ''}
          GROUP BY 1, 2`,
        paymentParams,
      ),
      this.dataSource.query<Array<Record<string, string | number>>>(
        `SELECT p."merchantId"::text AS "merchantId", COUNT(DISTINCT r."paymentId")::int AS count
           FROM "refunds" r
           JOIN "payments" p ON p."id" = r."paymentId"
          WHERE p."merchantId" IS NOT NULL
            AND r."createdAt" >= ($1::timestamptz AT TIME ZONE 'UTC')
            AND r."createdAt" < ($2::timestamptz AT TIME ZONE 'UTC')
            ${merchantId ? 'AND p."merchantId" = $3' : ''}
          GROUP BY 1`,
        eventParams,
      ),
      this.dataSource.query<Array<Record<string, string | number>>>(
        `SELECT p."merchantId"::text AS "merchantId", COUNT(DISTINCT d."paymentId")::int AS count
           FROM "disputes" d
           JOIN "payments" p ON p."id" = d."paymentId"
          WHERE p."merchantId" IS NOT NULL
            AND d."createdAt" >= ($1::timestamptz AT TIME ZONE 'UTC')
            AND d."createdAt" < ($2::timestamptz AT TIME ZONE 'UTC')
            ${merchantId ? 'AND p."merchantId" = $3' : ''}
          GROUP BY 1`,
        eventParams,
      ),
    ]);

    const byMerchant = new Map<string, MerchantRiskMetrics>();
    const entry = (id: string): MerchantRiskMetrics => {
      let metrics = byMerchant.get(id);
      if (!metrics) {
        metrics = { ...emptyMetrics(id, now, thresholds) };
        byMerchant.set(id, metrics);
      }
      return metrics;
    };

    for (const row of paymentRows) {
      const metrics = entry(String(row.merchantId));
      metrics.capturedCount += Number(row.capturedCount) || 0;
      metrics.failedCount += Number(row.failedCount) || 0;
      metrics.volumes.push({
        currency: String(row.currency),
        windowVolume: Number(row.windowVolume) || 0,
        baselineVolume: Number(row.baselineVolume) || 0,
      });
    }
    for (const row of refundRows)
      entry(String(row.merchantId)).refundedCount += Number(row.count) || 0;
    for (const row of disputeRows)
      entry(String(row.merchantId)).disputedCount += Number(row.count) || 0;

    return byMerchant;
  }
}

function emptyMetrics(
  merchantId: string,
  now: Date,
  thresholds: RiskThresholds,
): MerchantRiskMetrics {
  const windowStart = new Date(now.getTime() - thresholds.windowDays * DAY_MS);
  return {
    merchantId,
    windowStart,
    windowEnd: now,
    baselineStart: new Date(
      windowStart.getTime() - thresholds.baselineDays * DAY_MS,
    ),
    capturedCount: 0,
    failedCount: 0,
    refundedCount: 0,
    disputedCount: 0,
    volumes: [],
  };
}

export function toRiskReviewView(review: MerchantRiskReview): RiskReviewView {
  const self = `/v1/admin/risk-reviews/${review.id}`;
  return {
    ...review,
    links: {
      self,
      metrics: `${self}/metrics`,
      resolve: `${self}/resolve`,
      escalate: `${self}/escalate`,
    },
  };
}
