import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DatabaseLoggerService } from './database-logger.service';
import { ReplicaService } from './replica.service';
import { AppLogger } from '../logger/logger.service';
import { TypeOrmSlowQueryLogger } from './typeorm-slow-query.logger';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService, AppLogger],
      useFactory: (configService: ConfigService, appLogger: AppLogger) => {
        const slowQueryThresholdMs = configService.get<number>(
          'DATABASE_SLOW_QUERY_THRESHOLD_MS',
          500,
        );
        const isDevelopment =
          configService.get<string>('NODE_ENV') === 'development';

        const replicaUrl = configService.get<string>('DATABASE_REPLICA_URL');

        const baseOptions = {
          entities: [__dirname + '/../../**/*.entity{.ts,.js}'],
          synchronize:
            configService.get<string>('DATABASE_SYNCHRONIZE', 'false') ===
            'true',
          extra: {
            min: configService.get<number>('DATABASE_POOL_MIN', 2),
            max: configService.get<number>('DATABASE_POOL_MAX', 10),
            idleTimeoutMillis: configService.get<number>(
              'DATABASE_POOL_IDLE_TIMEOUT_MS',
              30000,
            ),
            connectionTimeoutMillis: configService.get<number>(
              'DATABASE_POOL_CONNECTION_TIMEOUT_MS',
              5000,
            ),
          },
          maxQueryExecutionTime: slowQueryThresholdMs,
          logger: new TypeOrmSlowQueryLogger(
            appLogger.child({ module: 'TypeORM' }),
            slowQueryThresholdMs,
          ),
          logging: isDevelopment
            ? (['query', 'error', 'warn', 'schema'] as const)
            : (['error', 'warn'] as const),
        };

        if (replicaUrl) {
          // Parse primary connection params from individual env vars.
          const master = {
            host: configService.get<string>('DATABASE_HOST', 'localhost'),
            port: configService.get<number>('DATABASE_PORT', 5432),
            username: configService.get<string>(
              'DATABASE_USERNAME',
              'postgres',
            ),
            password: configService.get<string>(
              'DATABASE_PASSWORD',
              'password',
            ),
            database: configService.get<string>('DATABASE_NAME', 'facilpay'),
          };

          // Parse replica URL: postgresql://user:password@host:port/database
          let slave: {
            host: string;
            port: number;
            username: string;
            password: string;
            database: string;
          };
          try {
            const parsed = new URL(replicaUrl);
            slave = {
              host: parsed.hostname,
              port: parsed.port ? Number(parsed.port) : 5432,
              username: parsed.username
                ? decodeURIComponent(parsed.username)
                : master.username,
              password: parsed.password
                ? decodeURIComponent(parsed.password)
                : master.password,
              database: parsed.pathname.replace(/^\//, '') || master.database,
            };
          } catch {
            throw new Error(
              `Invalid DATABASE_REPLICA_URL: must be a valid postgresql:// connection string`,
            );
          }

          return {
            type: 'postgres' as const,
            replication: {
              master,
              slaves: [slave],
            },
            ...baseOptions,
          };
        }

        // No replica — single connection, same behaviour as before.
        return {
          type: 'postgres' as const,
          host: configService.get<string>('DATABASE_HOST', 'localhost'),
          port: configService.get<number>('DATABASE_PORT', 5432),
          username: configService.get<string>('DATABASE_USERNAME', 'postgres'),
          password: configService.get<string>('DATABASE_PASSWORD', 'password'),
          database: configService.get<string>('DATABASE_NAME', 'facilpay'),
          ...baseOptions,
        };
      },
    }),
  ],
  providers: [DatabaseLoggerService, ReplicaService],
  exports: [TypeOrmModule, ReplicaService],
})
export class DatabaseModule {}
