import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Logger } from 'pino';
import { DataSource, MoreThan, MoreThanOrEqual } from 'typeorm';
import type { DeprecationInfo } from '../../common/decorators/deprecated.decorator';
import { AppLogger } from '../logger/logger.service';
import { EmailNotificationService } from '../notifications/email-notification.service';
import { User } from '../users/user.entity';
import {
  DeprecatedEndpointUsage,
  SESSION_CREDENTIAL,
} from './deprecated-endpoint-usage.entity';

const NOTICE_INTERVAL_MS = 7 * 86_400_000;

export interface DeprecatedCall {
  merchantId: string;
  apiKeyId?: string;
  method: string;
  route: string;
  info: DeprecationInfo;
}

@Injectable()
export class DeprecationsService {
  private readonly logger: Logger;

  constructor(
    private readonly db: DataSource,
    private readonly emails: EmailNotificationService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: DeprecationsService.name });
  }

  async recordCall(call: DeprecatedCall, now = new Date()): Promise<void> {
    const { merchantId, apiKeyId, method, route, info } = call;
    this.logger.warn(
      {
        merchantId,
        apiKeyId: apiKeyId ?? null,
        method,
        route,
        sunset: info.sunset,
      },
      'Deprecated endpoint called',
    );
    await this.db.query(
      `INSERT INTO "deprecated_endpoint_usage"
         ("merchantId", "credential", "method", "route", "sunsetAt", "link", "callCount", "firstUsedAt", "lastUsedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $7)
       ON CONFLICT ("merchantId", "credential", "method", "route") DO UPDATE
         SET "callCount" = "deprecated_endpoint_usage"."callCount" + 1,
             "sunsetAt" = EXCLUDED."sunsetAt",
             "link" = EXCLUDED."link",
             "lastUsedAt" = EXCLUDED."lastUsedAt"`,
      [
        merchantId,
        apiKeyId ?? SESSION_CREDENTIAL,
        method,
        route.slice(0, 500),
        info.sunset,
        info.link,
        now,
      ],
    );
  }

  /** Emails merchants that used a deprecated endpoint in the last week. */
  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async sendNotices(now = new Date()): Promise<number> {
    const usage = await this.db.getRepository(DeprecatedEndpointUsage).find({
      where: {
        sunsetAt: MoreThan(now),
        lastUsedAt: MoreThanOrEqual(
          new Date(now.getTime() - NOTICE_INTERVAL_MS),
        ),
      },
      order: { sunsetAt: 'ASC', route: 'ASC' },
    });

    const byMerchant = new Map<string, DeprecatedEndpointUsage[]>();
    for (const row of usage) {
      const rows = byMerchant.get(row.merchantId);
      if (rows) rows.push(row);
      else byMerchant.set(row.merchantId, [row]);
    }

    let sent = 0;
    for (const [merchantId, rows] of byMerchant) {
      try {
        if (await this.notifyMerchant(merchantId, rows, now)) sent += 1;
      } catch (error) {
        this.logger.error(
          {
            merchantId,
            error: error instanceof Error ? error.message : String(error),
          },
          'Failed to send deprecated endpoint notice',
        );
      }
    }
    return sent;
  }

  private notifyMerchant(
    merchantId: string,
    rows: DeprecatedEndpointUsage[],
    now: Date,
  ): Promise<boolean> {
    // The claim enforces one email a week across replicas; a failed enqueue rolls it back.
    return this.db.transaction(async (manager) => {
      const claimed = await manager.query<unknown[]>(
        `INSERT INTO "deprecation_notices" ("merchantId", "lastSentAt") VALUES ($1, $2)
         ON CONFLICT ("merchantId") DO UPDATE SET "lastSentAt" = EXCLUDED."lastSentAt"
           WHERE "deprecation_notices"."lastSentAt" <= $3
         RETURNING "merchantId"`,
        [merchantId, now, new Date(now.getTime() - NOTICE_INTERVAL_MS)],
      );
      if (claimed.length === 0) return false;

      const merchant = await manager
        .getRepository(User)
        .findOneBy({ id: merchantId });
      if (!merchant?.email) return false;

      await this.emails.sendDeprecatedEndpointNotice(
        merchant.email,
        rows.map((row) => ({
          endpoint: `${row.method} ${row.route}`,
          apiKeyId:
            row.credential === SESSION_CREDENTIAL ? null : row.credential,
          callCount: row.callCount,
          lastUsedAt: row.lastUsedAt,
          sunsetAt: row.sunsetAt,
          link: row.link,
        })),
      );
      return true;
    });
  }
}
