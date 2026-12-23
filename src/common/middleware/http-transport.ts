import { INestApplication } from '@nestjs/common';
import {
  createCompressionMiddleware,
  parseCompressionThreshold,
} from './compression.middleware';
import { createBodyParserMiddleware, resolveBodyLimitConfig } from './body-limit.middleware';

/**
 * Registers response compression and size-limited body parsing.
 *
 * The application must be created with `bodyParser: false` so these parsers
 * replace Nest's defaults (they also populate `req.rawBody`).
 */
export function configureHttpTransport(
  app: INestApplication,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.COMPRESSION_ENABLED !== 'false') {
    app.use(
      createCompressionMiddleware({
        threshold: parseCompressionThreshold(env.COMPRESSION_THRESHOLD),
      }),
    );
  }
  app.use(createBodyParserMiddleware(resolveBodyLimitConfig(env)));
}
