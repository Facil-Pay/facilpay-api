import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, QueryRunner } from 'typeorm';
import { Logger } from 'pino';
import { AppLogger } from '../logger/logger.service';

@Injectable()
export class ReplicaService {
  private readonly logger: Logger;

  constructor(
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: ReplicaService.name });
  }

  /** True when DATABASE_REPLICA_URL is configured. */
  get hasReplica(): boolean {
    return !!this.configService.get<string>('DATABASE_REPLICA_URL');
  }

  /**
   * Returns replica replication lag in seconds by querying
   * pg_last_xact_replay_timestamp() on the slave connection.
   * Returns null when no replica is configured or the query fails.
   */
  async getReplicaLagSeconds(): Promise<number | null> {
    if (!this.hasReplica) return null;
    let runner: QueryRunner | null = null;
    try {
      runner = this.dataSource.createQueryRunner('slave');
      const [row] = await runner.query(
        `SELECT EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))::float AS lag`,
      );
      return row?.lag != null ? Number(row.lag) : null;
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err : new Error(String(err)) },
        'Failed to query replica lag',
      );
      return null;
    } finally {
      await runner?.release();
    }
  }

  /**
   * Returns true when the replica is configured and its lag is below the
   * configured threshold (DATABASE_REPLICA_LAG_THRESHOLD_S, default 30 s).
   */
  async isReplicaHealthy(): Promise<boolean> {
    if (!this.hasReplica) return false;
    const lag = await this.getReplicaLagSeconds();
    if (lag === null) return false;
    const threshold = this.configService.get<number>(
      'DATABASE_REPLICA_LAG_THRESHOLD_S',
      30,
    );
    return lag <= threshold;
  }

  /**
   * Returns a QueryRunner pointed at the slave when the replica is configured
   * and healthy. Falls back to a master runner when the replica is lagging or
   * unavailable, or when no replica is configured.
   *
   * The caller is responsible for calling runner.release() after use.
   */
  async createReplicaQueryRunner(): Promise<QueryRunner> {
    if (!this.hasReplica) {
      return this.dataSource.createQueryRunner('master');
    }
    const lagThreshold = this.configService.get<number>(
      'DATABASE_REPLICA_LAG_THRESHOLD_S',
      30,
    );
    const lag = await this.getReplicaLagSeconds();
    if (lag !== null && lag > lagThreshold) {
      this.logger.warn(
        { lagSeconds: lag, threshold: lagThreshold },
        'Replica lag exceeds threshold, falling back to primary',
      );
      return this.dataSource.createQueryRunner('master');
    }
    return this.dataSource.createQueryRunner('slave');
  }
}
